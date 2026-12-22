import type { Converter, Options, OutFile } from '../types';
import { ConvertError } from '../types';
import { baseName } from '../formats';
import { renderImageEdit } from '../editor/imageOps';

const INPUTS = ['png', 'jpg', 'webp', 'avif', 'gif', 'bmp', 'ico', 'tiff', 'svg', 'heic'];
const OUTPUTS = ['png', 'jpg', 'webp', 'avif', 'gif', 'bmp', 'ico', 'tiff', 'pdf'];

type Drawable = CanvasImageSource & { width: number; height: number };

/* ---------------------------------------------------------------- decode */

async function loadViaImgElement(blob: Blob, fallbackSize = 0): Promise<Drawable> {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const w = img.naturalWidth || fallbackSize;
    const h = img.naturalHeight || fallbackSize;
    if (!w || !h) throw new ConvertError('Image has no dimensions');
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d')!.drawImage(img, 0, 0, w, h);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function svgSource(file: File): Promise<Drawable> {
  // Give SVGs without explicit width/height a sensible raster size based on the viewBox.
  let text = await file.text();
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  const svg = doc.documentElement;
  if (svg.nodeName.toLowerCase() === 'svg') {
    const vb = (svg.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
    const hasW = /^\d/.test(svg.getAttribute('width') ?? '') && !/%$/.test(svg.getAttribute('width')!);
    const hasH = /^\d/.test(svg.getAttribute('height') ?? '') && !/%$/.test(svg.getAttribute('height')!);
    if ((!hasW || !hasH) && vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
      const scale = Math.max(1, 1024 / Math.max(vb[2], vb[3]));
      svg.setAttribute('width', String(Math.round(vb[2] * scale)));
      svg.setAttribute('height', String(Math.round(vb[3] * scale)));
      text = new XMLSerializer().serializeToString(doc);
    }
  }
  return loadViaImgElement(new Blob([text], { type: 'image/svg+xml' }), 1024);
}

async function tiffSource(file: File): Promise<Drawable> {
  const UTIF = (await import('utif')).default;
  const buf = await file.arrayBuffer();
  const ifds = UTIF.decode(buf);
  if (!ifds.length) throw new ConvertError('No image in TIFF');
  const page = ifds[0];
  UTIF.decodeImage(buf, page);
  const rgba = UTIF.toRGBA8(page);
  const w = page.width as number;
  const h = page.height as number;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer as ArrayBuffer, rgba.byteOffset, w * h * 4), w, h), 0, 0);
  return c;
}

async function heicSource(file: File): Promise<Drawable> {
  const heic2any = (await import('heic2any')).default;
  const out = await heic2any({ blob: file, toType: 'image/png' });
  const blob = Array.isArray(out) ? out[0] : out;
  return createImageBitmap(blob);
}

export async function decodeImage(file: File, from: string): Promise<Drawable> {
  if (from === 'svg') return svgSource(file);
  if (from === 'tiff') return tiffSource(file);
  if (from === 'heic') return heicSource(file);
  try {
    return await createImageBitmap(file);
  } catch {
    return loadViaImgElement(file);
  }
}

/* ---------------------------------------------------------------- resize */

export function targetSize(w: number, h: number, o: Options): [number, number] {
  if (o.resizeMode === 'percent' && o.percent > 0) {
    return [Math.max(1, Math.round((w * o.percent) / 100)), Math.max(1, Math.round((h * o.percent) / 100))];
  }
  if (o.resizeMode === 'dims') {
    const W = o.width && o.width > 0 ? o.width : null;
    const H = o.height && o.height > 0 ? o.height : null;
    if (W && H) return [W, H];
    if (W) return [W, Math.max(1, Math.round((h * W) / w))];
    if (H) return [Math.max(1, Math.round((w * H) / h)), H];
  }
  return [w, h];
}

function toCanvas(src: Drawable, w: number, h: number, background?: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(src, 0, 0, w, h);
  return c;
}

/* ---------------------------------------------------------------- encode */

function canvasBlob(c: HTMLCanvasElement, mime: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) =>
    c.toBlob(
      (b) => {
        if (!b) return reject(new ConvertError(`Browser cannot encode ${mime}`));
        if (b.type !== mime) return reject(new ConvertError(`This browser cannot encode ${mime}`));
        resolve(b);
      },
      mime,
      quality,
    ),
  );
}

function encodeBmp(c: HTMLCanvasElement): Blob {
  const { width: w, height: h } = c;
  const px = c.getContext('2d')!.getImageData(0, 0, w, h).data;
  const rowSize = Math.ceil((w * 3) / 4) * 4;
  const size = 54 + rowSize * h;
  const buf = new ArrayBuffer(size);
  const v = new DataView(buf);
  v.setUint16(0, 0x4d42, true);
  v.setUint32(2, size, true);
  v.setUint32(10, 54, true);
  v.setUint32(14, 40, true);
  v.setInt32(18, w, true);
  v.setInt32(22, h, true);
  v.setUint16(26, 1, true);
  v.setUint16(28, 24, true);
  v.setUint32(34, rowSize * h, true);
  v.setInt32(38, 2835, true);
  v.setInt32(42, 2835, true);
  const out = new Uint8Array(buf);
  for (let y = 0; y < h; y++) {
    let o = 54 + (h - 1 - y) * rowSize;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      out[o++] = px[i + 2];
      out[o++] = px[i + 1];
      out[o++] = px[i];
    }
  }
  return new Blob([buf], { type: 'image/bmp' });
}

async function encodeIco(src: Drawable, w: number, h: number): Promise<Blob> {
  const maxSide = Math.min(256, Math.max(w, h));
  const sizes = [16, 24, 32, 48, 64, 128, 256].filter((s) => s <= maxSide);
  if (!sizes.length) sizes.push(maxSide);
  const pngs: Uint8Array[] = [];
  for (const s of sizes) {
    const c = document.createElement('canvas');
    c.width = c.height = s;
    const ctx = c.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    const scale = s / Math.max(w, h);
    const dw = w * scale;
    const dh = h * scale;
    ctx.drawImage(src, (s - dw) / 2, (s - dh) / 2, dw, dh);
    pngs.push(new Uint8Array(await (await canvasBlob(c, 'image/png')).arrayBuffer()));
  }
  const header = 6 + 16 * sizes.length;
  const total = header + pngs.reduce((a, p) => a + p.length, 0);
  const out = new Uint8Array(total);
  const v = new DataView(out.buffer);
  v.setUint16(2, 1, true);
  v.setUint16(4, sizes.length, true);
  let offset = header;
  sizes.forEach((s, i) => {
    const e = 6 + i * 16;
    out[e] = s >= 256 ? 0 : s;
    out[e + 1] = s >= 256 ? 0 : s;
    v.setUint16(e + 4, 1, true);
    v.setUint16(e + 6, 32, true);
    v.setUint32(e + 8, pngs[i].length, true);
    v.setUint32(e + 12, offset, true);
    out.set(pngs[i], offset);
    offset += pngs[i].length;
  });
  return new Blob([out as BlobPart], { type: 'image/x-icon' });
}

async function encodeGif(c: HTMLCanvasElement): Promise<Blob> {
  const { GIFEncoder, quantize, applyPalette } = await import('gifenc');
  const { width: w, height: h } = c;
  const data = c.getContext('2d')!.getImageData(0, 0, w, h).data;
  const hasAlpha = data.some((_, i) => i % 4 === 3 && data[i] < 128);
  const palette = quantize(data, 256, { format: hasAlpha ? 'rgba4444' : 'rgb565', oneBitAlpha: hasAlpha });
  const index = applyPalette(data, palette, hasAlpha ? 'rgba4444' : 'rgb565');
  const gif = GIFEncoder();
  const transparentIndex = hasAlpha ? palette.findIndex((p) => p[3] === 0) : -1;
  gif.writeFrame(index, w, h, {
    palette,
    transparent: transparentIndex >= 0,
    transparentIndex: Math.max(0, transparentIndex),
  });
  gif.finish();
  return new Blob([gif.bytes() as BlobPart], { type: 'image/gif' });
}

async function encodeTiff(c: HTMLCanvasElement): Promise<Blob> {
  const UTIF = (await import('utif')).default;
  const { width: w, height: h } = c;
  const data = c.getContext('2d')!.getImageData(0, 0, w, h).data;
  return new Blob([UTIF.encodeImage(data.buffer, w, h)], { type: 'image/tiff' });
}

async function encodeAvif(c: HTMLCanvasElement, quality: number): Promise<Blob> {
  // Prefer native encoding when the browser supports it, otherwise use the WASM encoder.
  try {
    return await canvasBlob(c, 'image/avif', quality / 100);
  } catch {
    const { encode } = await import('@jsquash/avif');
    const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
    const buf = await encode(data, { quality: Math.round(quality * 0.8), speed: 8 });
    return new Blob([buf], { type: 'image/avif' });
  }
}

/** Minimal single-page PDF that embeds a JPEG at its pixel size (72 dpi → 1px = 0.75pt at 96 dpi). */
export function jpegsToPdf(pages: { jpeg: Uint8Array; width: number; height: number }[]): Blob {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let pos = 0;
  const push = (d: Uint8Array | string) => {
    const u = typeof d === 'string' ? enc.encode(d) : d;
    chunks.push(u);
    pos += u.length;
  };
  const obj = (n: number, body: () => void) => {
    offsets[n] = pos;
    push(`${n} 0 obj\n`);
    body();
    push('\nendobj\n');
  };
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const n = pages.length;
  const kids = pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`));
  pages.forEach((p, i) => {
    const pageId = 3 + i * 3;
    const imgId = pageId + 1;
    const contentId = pageId + 2;
    const pw = +(p.width * 0.75).toFixed(2);
    const ph = +(p.height * 0.75).toFixed(2);
    obj(pageId, () =>
      push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${imgId} 0 R >> >> /Contents ${contentId} 0 R >>`,
      ),
    );
    obj(imgId, () => {
      push(
        `<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>\nstream\n`,
      );
      push(p.jpeg);
      push('\nendstream');
    });
    const content = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
    obj(contentId, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
  });
  const xref = pos;
  const count = 3 + n * 3;
  let table = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let i = 1; i < count; i++) table += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  push(table);
  push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(chunks as BlobPart[], { type: 'application/pdf' });
}

export async function encodeCanvas(c: HTMLCanvasElement, to: string, o: Options, src?: Drawable): Promise<Blob> {
  const q = o.quality / 100;
  switch (to) {
    case 'png':
      return canvasBlob(c, 'image/png');
    case 'jpg':
      return canvasBlob(flatten(c), 'image/jpeg', q);
    case 'webp':
      return canvasBlob(c, 'image/webp', q);
    case 'avif':
      return encodeAvif(c, o.quality);
    case 'gif':
      return encodeGif(c);
    case 'bmp':
      return encodeBmp(flatten(c));
    case 'tiff':
      return encodeTiff(c);
    case 'ico':
      return encodeIco(src ?? c, c.width, c.height);
    case 'pdf': {
      const jpeg = new Uint8Array(await (await canvasBlob(flatten(c), 'image/jpeg', q)).arrayBuffer());
      return jpegsToPdf([{ jpeg, width: c.width, height: c.height }]);
    }
  }
  throw new ConvertError(`Unsupported target ${to}`);
}

/** Composite onto white so formats without alpha don't turn transparent pixels black. */
function flatten(c: HTMLCanvasElement): HTMLCanvasElement {
  return toCanvas(c, c.width, c.height, '#ffffff');
}

export const imageConverter: Converter = {
  targets(from) {
    return INPUTS.includes(from) ? OUTPUTS : [];
  },
  async convert(file, from, to, o, progress, edit) {
    if (edit && edit.kind !== 'image') throw new ConvertError('These edits do not apply to images.');
    progress(0.1);
    let src: Drawable = await decodeImage(file, from);
    if (edit) {
      progress(0.25);
      const decoded = src;
      src = renderImageEdit(decoded, edit);
      if ('close' in decoded && typeof decoded.close === 'function') decoded.close();
    }
    progress(0.4);
    const [w, h] = targetSize(src.width, src.height, o);
    const c = toCanvas(src, w, h);
    progress(0.6);
    const blob = await encodeCanvas(c, to, o, w === src.width && h === src.height ? src : c);
    if ('close' in src && typeof src.close === 'function') src.close();
    const out: OutFile = { name: `${baseName(file.name)}.${to}`, blob };
    return [out];
  },
};
