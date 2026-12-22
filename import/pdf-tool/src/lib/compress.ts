import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFRef,
  PDFStream,
  PDFString,
  decodePDFRawStream,
  type PDFObject,
} from 'pdf-lib';
import { parsePdf } from './pdfdoc.ts';
import { findPlacements } from './placements.ts';

export interface CompressPreset {
  /** Images drawn at a higher resolution than this are scaled down. */
  dpi: number;
  /** JPEG quality, 0..1. */
  quality: number;
}

export const PRESETS = {
  light: { dpi: 200, quality: 0.85 },
  medium: { dpi: 150, quality: 0.75 },
  strong: { dpi: 100, quality: 0.6 },
} satisfies Record<string, CompressPreset>;

export type PresetName = keyof typeof PRESETS;

/** Pixels handed to the encoder: either a JPEG file or decoded RGBA pixels. */
export type ImageSource =
  | { kind: 'jpeg'; bytes: Uint8Array; width: number; height: number }
  | { kind: 'rgba'; data: Uint8ClampedArray; width: number; height: number };

/** Scales the image to `width` × `height` and returns a baseline JPEG, or undefined if it cannot. */
export type JpegEncoder = (
  source: ImageSource,
  width: number,
  height: number,
  opts: { quality: number; grayscale: boolean },
) => Promise<Uint8Array | undefined>;

export interface CompressOptions extends CompressPreset {
  /** Turn colour images grey. */
  grayscale: boolean;
  onProgress?: (done: number, total: number) => void;
  /** Defaults to the browser's canvas. Tests pass their own. */
  encode?: JpegEncoder;
}

export interface CompressResult {
  bytes: Uint8Array;
  /** Images that were looked at. */
  images: number;
  /** Images that were replaced by a smaller version. */
  compressed: number;
  /** Images in a form this cannot decode (e.g. JBIG2, CCITT fax, CMYK), left as they are. */
  unsupported: number;
}

/**
 * Makes the images inside a PDF smaller: each image that is stored with
 * more detail than needed for the chosen resolution is scaled down, and
 * every image is saved again as JPEG. Everything else (text, fonts,
 * vector graphics, links, bookmarks, form fields, metadata) is kept as
 * it is, so a scan with a recognised text layer stays searchable.
 * An image is only replaced if the new version is smaller.
 */
export async function compressPdf(bytes: Uint8Array, opts: CompressOptions): Promise<CompressResult> {
  const encode = opts.encode ?? browserEncode;
  const doc = await parsePdf(bytes);
  const ctx = doc.context;
  const placements = findPlacements(doc);

  // Masks of other images must stay greyscale masks; leave them alone.
  const masks = new Set<PDFRef>();
  const images: [PDFRef, PDFRawStream][] = [];
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFStream) || obj.dict.get(PDFName.of('Subtype')) !== PDFName.of('Image')) continue;
    for (const key of ['SMask', 'Mask']) {
      const m = obj.dict.get(PDFName.of(key));
      if (m instanceof PDFRef) masks.add(m);
    }
    if (obj instanceof PDFRawStream) images.push([ref, obj]);
  }
  const todo = images.filter(([ref]) => !masks.has(ref));

  let compressed = 0;
  let unsupported = 0;
  for (let i = 0; i < todo.length; i++) {
    opts.onProgress?.(i, todo.length);
    const [ref, stream] = todo[i];
    let plan: ImagePlan | undefined;
    try {
      plan = planImage(stream, (obj) => ctx.lookup(obj));
    } catch (err) {
      console.warn('image could not be read', err);
    }
    if (!plan) {
      unsupported++;
      continue;
    }
    if (stream.contents.length < 2048) continue;
    const { width, height } = plan;
    const place = placements.get(ref);
    const targetW = place ? scaledSize(width, place.width, opts.dpi) : width;
    const targetH = place ? scaledSize(height, place.height, opts.dpi) : height;

    let source: ImageSource | undefined;
    try {
      source = plan.source();
    } catch {
      source = undefined;
    }
    if (!source) {
      unsupported++;
      continue;
    }
    let jpeg: Uint8Array | undefined;
    try {
      jpeg = await encode(source, targetW, targetH, { quality: opts.quality, grayscale: opts.grayscale });
    } catch (err) {
      console.warn('image could not be compressed', err);
    }
    if (!jpeg) {
      unsupported++;
      continue;
    }
    if (jpeg.length >= stream.contents.length) continue;

    const dict = stream.dict.clone(ctx);
    for (const key of ['Filter', 'DecodeParms', 'Decode', 'Length', 'DL', 'F', 'FFilter', 'FDecodeParms', 'SMaskInData']) {
      dict.delete(PDFName.of(key));
    }
    dict.set(PDFName.of('Width'), PDFNumber.of(targetW));
    dict.set(PDFName.of('Height'), PDFNumber.of(targetH));
    dict.set(PDFName.of('BitsPerComponent'), PDFNumber.of(8));
    dict.set(PDFName.of('ColorSpace'), opts.grayscale || !plan.rgbSpace ? PDFName.of('DeviceRGB') : plan.rgbSpace);
    dict.set(PDFName.of('Filter'), PDFName.of('DCTDecode'));
    ctx.assign(ref, PDFRawStream.of(dict, jpeg));
    compressed++;
  }
  opts.onProgress?.(todo.length, todo.length);

  const out = await doc.save({ useObjectStreams: true, updateFieldAppearances: false });
  return { bytes: out, images: todo.length, compressed, unsupported };
}

/**
 * New pixel count along one side: images drawn at more than about 10 %
 * above the target resolution are scaled down to it.
 */
export function scaledSize(pixels: number, points: number, dpi: number): number {
  if (!(points > 0)) return pixels;
  const wanted = (points / 72) * dpi;
  if (pixels <= wanted * 1.1) return pixels;
  return Math.max(1, Math.round(wanted));
}

type Lookup = (obj: PDFObject | undefined) => PDFObject | undefined;

interface ImagePlan {
  width: number;
  height: number;
  /** The colour space to keep for a colour JPEG, or undefined to write DeviceRGB. */
  rgbSpace?: PDFObject;
  source: () => ImageSource | undefined;
}

type Space =
  | { kind: 'gray' }
  | { kind: 'rgb'; keep: PDFObject }
  | { kind: 'indexed'; base: 'gray' | 'rgb'; baseKeep?: PDFObject; hival: number; table: Uint8Array };

/**
 * Checks whether an image can be compressed and how to read its pixels.
 * Returns undefined for anything this does not handle safely: masks,
 * 1-bit images, CMYK and other colour spaces, custom decode ranges,
 * colour-key masking and filters a browser cannot decode.
 */
export function planImage(stream: PDFRawStream, lookup: Lookup): ImagePlan | undefined {
  const dict = stream.dict;
  const get = (key: string) => lookup(dict.get(PDFName.of(key)));
  if (get('ImageMask') === PDFBool.True) return undefined;
  if (get('Decode')) return undefined;
  if (get('Mask') instanceof PDFArray) return undefined;
  const width = num(get('Width'));
  const height = num(get('Height'));
  const bpc = num(get('BitsPerComponent'));
  if (!width || !height || width * height > 80_000_000) return undefined;

  const filterObj = get('Filter');
  const filters = filterObj instanceof PDFName ? [filterObj] : filterObj instanceof PDFArray ? filterObj.asArray().map((f) => lookup(f)) : [];
  if (filterObj && filters.length === 0) return undefined;
  const names = filters.map((f) => (f instanceof PDFName ? f.decodeText() : ''));

  const space = readSpace(get('ColorSpace'), lookup);
  if (!space) return undefined;
  const rgbSpace = space.kind === 'rgb' ? space.keep : space.kind === 'indexed' && space.base === 'rgb' ? space.baseKeep : undefined;

  if (names.includes('DCTDecode')) {
    if (names.length !== 1 || space.kind === 'indexed') return undefined;
    return { width, height, rgbSpace, source: () => ({ kind: 'jpeg', bytes: stream.contents, width, height }) };
  }
  const supported = ['FlateDecode', 'LZWDecode', 'ASCII85Decode', 'ASCIIHexDecode', 'RunLengthDecode'];
  if (!names.every((n) => supported.includes(n))) return undefined;
  // 1-bit pictures (black and white scans) are already small and JPEG would only make them blurry.
  if (!(space.kind === 'indexed' ? [2, 4, 8] : [2, 4, 8, 16]).includes(bpc)) return undefined;

  const comps = space.kind === 'rgb' ? 3 : 1;
  return {
    width,
    height,
    rgbSpace,
    source: () => {
      let data = decodePDFRawStream(stream).decode();
      const parms = lastParms(get('DecodeParms'), filters.length, lookup);
      if (parms) {
        const predicted = unpredict(data, parms, lookup);
        if (!predicted) return undefined;
        data = predicted;
      }
      const rgba = toRgba(data, width, height, comps, bpc, space);
      return rgba ? { kind: 'rgba', data: rgba, width, height } : undefined;
    },
  };
}

function num(obj: PDFObject | undefined): number {
  return obj instanceof PDFNumber ? obj.asNumber() : 0;
}

function readSpace(obj: PDFObject | undefined, lookup: Lookup): Space | undefined {
  const base = readBaseSpace(obj, lookup);
  if (base) return base;
  if (obj instanceof PDFArray && lookup(obj.get(0)) === PDFName.of('Indexed') && obj.size() === 4) {
    const inner = readBaseSpace(lookup(obj.get(1)), lookup);
    const hival = num(lookup(obj.get(2)));
    const tableObj = lookup(obj.get(3));
    let table: Uint8Array | undefined;
    if (tableObj instanceof PDFHexString || tableObj instanceof PDFString) table = tableObj.asBytes();
    else if (tableObj instanceof PDFRawStream) table = decodePDFRawStream(tableObj).decode();
    if (!inner || !table || hival < 0 || hival > 255) return undefined;
    const n = inner.kind === 'rgb' ? 3 : 1;
    if (table.length < (hival + 1) * n) return undefined;
    return { kind: 'indexed', base: inner.kind, baseKeep: inner.kind === 'rgb' ? inner.keep : undefined, hival, table };
  }
  return undefined;
}

function readBaseSpace(obj: PDFObject | undefined, lookup: Lookup): { kind: 'gray' } | { kind: 'rgb'; keep: PDFObject } | undefined {
  if (obj === PDFName.of('DeviceGray')) return { kind: 'gray' };
  if (obj === PDFName.of('DeviceRGB')) return { kind: 'rgb', keep: obj };
  if (obj instanceof PDFArray && obj.size() >= 2) {
    const family = lookup(obj.get(0));
    if (family === PDFName.of('CalGray')) return { kind: 'gray' };
    if (family === PDFName.of('CalRGB')) return { kind: 'rgb', keep: obj };
    if (family === PDFName.of('ICCBased')) {
      const profile = lookup(obj.get(1));
      const n = profile instanceof PDFStream ? num(lookup(profile.dict.get(PDFName.of('N')))) : 0;
      if (n === 1) return { kind: 'gray' };
      if (n === 3) return { kind: 'rgb', keep: obj };
    }
  }
  return undefined;
}

function lastParms(obj: PDFObject | undefined, filterCount: number, lookup: Lookup): PDFDict | undefined {
  if (obj instanceof PDFDict) return obj;
  if (obj instanceof PDFArray && obj.size() === filterCount && filterCount > 0) {
    const last = lookup(obj.get(filterCount - 1));
    return last instanceof PDFDict ? last : undefined;
  }
  return undefined;
}

/** Undoes the PNG and TIFF predictors of Flate and LZW data. */
export function unpredict(data: Uint8Array, parms: PDFDict, lookup: Lookup): Uint8Array | undefined {
  const get = (key: string, fallback: number) => {
    const v = lookup(parms.get(PDFName.of(key)));
    return v instanceof PDFNumber ? v.asNumber() : fallback;
  };
  const predictor = get('Predictor', 1);
  if (predictor === 1) return data;
  const colors = get('Colors', 1);
  const bpc = get('BitsPerComponent', 8);
  const columns = get('Columns', 1);
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowBytes = Math.ceil((colors * bpc * columns) / 8);

  if (predictor === 2) {
    if (bpc !== 8) return undefined;
    const out = data.slice();
    for (let row = 0; row + rowBytes <= out.length; row += rowBytes) {
      for (let i = bpp; i < rowBytes; i++) out[row + i] = (out[row + i] + out[row + i - bpp]) & 0xff;
    }
    return out;
  }
  if (predictor < 10) return undefined;

  const rows = Math.floor(data.length / (rowBytes + 1));
  const out = new Uint8Array(rows * rowBytes);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (rowBytes + 1)];
    const src = r * (rowBytes + 1) + 1;
    const dst = r * rowBytes;
    const up = dst - rowBytes;
    for (let i = 0; i < rowBytes; i++) {
      const raw = data[src + i];
      const left = i >= bpp ? out[dst + i - bpp] : 0;
      const above = r > 0 ? out[up + i] : 0;
      const corner = r > 0 && i >= bpp ? out[up + i - bpp] : 0;
      let v: number;
      switch (type) {
        case 0: v = raw; break;
        case 1: v = raw + left; break;
        case 2: v = raw + above; break;
        case 3: v = raw + ((left + above) >> 1); break;
        case 4: {
          const p = left + above - corner;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - above);
          const pc = Math.abs(p - corner);
          v = raw + (pa <= pb && pa <= pc ? left : pb <= pc ? above : corner);
          break;
        }
        default: return undefined;
      }
      out[dst + i] = v & 0xff;
    }
  }
  return out;
}

/** Turns decoded image samples into RGBA pixels. Rows start on a byte boundary. */
export function toRgba(data: Uint8Array, width: number, height: number, comps: number, bpc: number, space: Space): Uint8ClampedArray | undefined {
  const rowBytes = Math.ceil((width * comps * bpc) / 8);
  if (data.length < rowBytes * height) return undefined;
  const out = new Uint8ClampedArray(width * height * 4);
  const max = (1 << Math.min(bpc, 8)) - 1;
  const sample = (row: number, index: number): number => {
    if (bpc === 8) return data[row + index];
    if (bpc === 16) return data[row + index * 2];
    const bit = index * bpc;
    const byte = data[row + (bit >> 3)];
    return (byte >> (8 - bpc - (bit & 7))) & max;
  };
  const scale = bpc >= 8 ? 1 : 255 / max;
  for (let y = 0; y < height; y++) {
    const row = y * rowBytes;
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (space.kind === 'indexed') {
        const idx = Math.min(sample(row, x), space.hival);
        if (space.base === 'rgb') {
          out[o] = space.table[idx * 3];
          out[o + 1] = space.table[idx * 3 + 1];
          out[o + 2] = space.table[idx * 3 + 2];
        } else {
          out[o] = out[o + 1] = out[o + 2] = space.table[idx];
        }
      } else if (comps === 3) {
        out[o] = sample(row, x * 3) * scale;
        out[o + 1] = sample(row, x * 3 + 1) * scale;
        out[o + 2] = sample(row, x * 3 + 2) * scale;
      } else {
        out[o] = out[o + 1] = out[o + 2] = sample(row, x) * scale;
      }
      out[o + 3] = 255;
    }
  }
  return out;
}

/** Scales and encodes with the browser's canvas. */
const browserEncode: JpegEncoder = async (source, width, height, { quality, grayscale }) => {
  const bitmap =
    source.kind === 'jpeg'
      ? await createImageBitmap(new Blob([source.bytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }), {
          imageOrientation: 'none',
          colorSpaceConversion: 'none',
        })
      : await createImageBitmap(new ImageData(source.data as Uint8ClampedArray<ArrayBuffer>, source.width, source.height));
  try {
    // A JPEG whose real size differs from what the PDF says is left alone.
    if (bitmap.width !== source.width || bitmap.height !== source.height) return undefined;
    const canvas = new OffscreenCanvas(width, height);
    const g = canvas.getContext('2d');
    if (!g) return undefined;
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(bitmap, 0, 0, width, height);
    if (grayscale) {
      const img = g.getImageData(0, 0, width, height);
      const px = img.data;
      for (let i = 0; i < px.length; i += 4) {
        px[i] = px[i + 1] = px[i + 2] = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
      }
      g.putImageData(img, 0, 0);
    }
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    bitmap.close();
  }
};
