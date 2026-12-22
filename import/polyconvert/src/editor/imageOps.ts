import type { ImageEdit, Rect, Shape } from './recipe';
import { colorIsNeutral } from './recipe';
import { applyColor } from './color';

export type Drawable = CanvasImageSource & { width: number; height: number };

export function canvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export const ctx2d = (c: HTMLCanvasElement) => c.getContext('2d', { willReadFrequently: true })!;

/** Size after rotating by 90° steps (straighten keeps the size). */
export function orientedSize(w: number, h: number, rotate: number): [number, number] {
  return rotate % 180 ? [h, w] : [w, h];
}

/** Zoom needed so a w×h image rotated by `deg` still covers the w×h frame. */
export function coverZoom(w: number, h: number, deg: number): number {
  const a = Math.abs((deg * Math.PI) / 180);
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return Math.max((w * cos + h * sin) / w, (w * sin + h * cos) / h);
}

/** Rotate / flip / straighten. `scale` < 1 renders a smaller preview. */
export function orient(src: Drawable, e: Pick<ImageEdit, 'rotate' | 'flipH' | 'flipV' | 'straighten'>, scale = 1): HTMLCanvasElement {
  const [ow, oh] = orientedSize(src.width, src.height, e.rotate);
  const c = canvas(ow * scale, oh * scale);
  const x = c.getContext('2d')!;
  x.imageSmoothingQuality = 'high';
  x.translate(c.width / 2, c.height / 2);
  if (e.straighten) {
    const z = coverZoom(c.width, c.height, e.straighten);
    x.rotate((e.straighten * Math.PI) / 180);
    x.scale(z, z);
  }
  x.scale(e.flipH ? -1 : 1, e.flipV ? -1 : 1);
  x.rotate((e.rotate * Math.PI) / 180);
  const dw = src.width * scale;
  const dh = src.height * scale;
  x.drawImage(src, -dw / 2, -dh / 2, dw, dh);
  // Later steps draw on this canvas in image coordinates.
  x.setTransform(1, 0, 0, 1, 0, 0);
  return c;
}

/** Size a canvas element to fit inside its container, keeping the aspect ratio. */
export function fitCanvas(view: HTMLCanvasElement, box: HTMLElement) {
  const bw = box.clientWidth;
  const bh = box.clientHeight;
  if (!bw || !bh || !view.width || !view.height) return;
  const k = Math.min(bw / view.width, bh / view.height);
  view.style.width = `${Math.floor(view.width * k)}px`;
  view.style.height = `${Math.floor(view.height * k)}px`;
}

/* ------------------------------------------------------------ blur / sharpen */

/** Three-pass box blur on RGBA (approximates a gaussian). */
export function boxBlur(px: Uint8ClampedArray, w: number, h: number, radius: number): void {
  const r = Math.round(radius);
  if (r < 1) return;
  const tmp = new Uint8ClampedArray(px.length);
  for (let pass = 0; pass < 3; pass++) {
    blurLine(px, tmp, w, h, r, true);
    blurLine(tmp, px, w, h, r, false);
  }
}

function blurLine(src: Uint8ClampedArray, dst: Uint8ClampedArray, w: number, h: number, r: number, horizontal: boolean) {
  const len = horizontal ? w : h;
  const lines = horizontal ? h : w;
  const step = horizontal ? 4 : w * 4;
  const norm = 1 / (r * 2 + 1);
  for (let l = 0; l < lines; l++) {
    const base = horizontal ? l * w * 4 : l * 4;
    for (let ch = 0; ch < 4; ch++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) acc += src[base + Math.min(len - 1, Math.max(0, i)) * step + ch];
      for (let i = 0; i < len; i++) {
        dst[base + i * step + ch] = acc * norm;
        const add = Math.min(len - 1, i + r + 1);
        const sub = Math.max(0, i - r);
        acc += src[base + add * step + ch] - src[base + sub * step + ch];
      }
    }
  }
}

function sharpen(px: Uint8ClampedArray, w: number, h: number, amount: number, radius: number) {
  const blurred = new Uint8ClampedArray(px);
  boxBlur(blurred, w, h, radius);
  for (let i = 0; i < px.length; i += 4) {
    px[i] = px[i] + (px[i] - blurred[i]) * amount;
    px[i + 1] = px[i + 1] + (px[i + 1] - blurred[i + 1]) * amount;
    px[i + 2] = px[i + 2] + (px[i + 2] - blurred[i + 2]) * amount;
  }
}

function vignette(px: Uint8ClampedArray, w: number, h: number, amount: number) {
  const cx = w / 2;
  const cy = h / 2;
  const maxD = Math.hypot(cx, cy);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = Math.hypot(x - cx, y - cy) / maxD;
      const f = 1 - amount * Math.max(0, (d - 0.35) / 0.65) ** 2;
      const i = (y * w + x) * 4;
      px[i] *= f;
      px[i + 1] *= f;
      px[i + 2] *= f;
    }
  }
}

/** Blur radius relative to image size so previews and full renders look alike. */
export const relRadius = (w: number, h: number, amount: number) => (amount / 100) * Math.hypot(w, h) * 0.012;

/* ------------------------------------------------------------ shapes */

export function normRect(a: [number, number], b: [number, number]): Rect {
  return { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]) };
}

export function drawShape(x: CanvasRenderingContext2D, s: Shape, scale: number) {
  const pts = s.points.map(([px, py]) => [px * scale, py * scale] as [number, number]);
  const size = Math.max(1, s.size * scale);
  x.save();
  x.lineCap = 'round';
  x.lineJoin = 'round';
  x.strokeStyle = s.color;
  x.fillStyle = s.color;
  x.lineWidth = size;
  switch (s.type) {
    case 'pen':
    case 'highlighter': {
      if (s.type === 'highlighter') {
        x.globalAlpha = 0.38;
        x.globalCompositeOperation = 'multiply';
        x.lineWidth = size * 3;
        x.lineCap = 'square';
      }
      x.beginPath();
      pts.forEach(([px, py], i) => (i ? x.lineTo(px, py) : x.moveTo(px, py)));
      if (pts.length === 1) x.lineTo(pts[0][0] + 0.01, pts[0][1]);
      x.stroke();
      break;
    }
    case 'line':
    case 'arrow': {
      if (pts.length < 2) break;
      const [[x1, y1], [x2, y2]] = pts;
      x.beginPath();
      x.moveTo(x1, y1);
      x.lineTo(x2, y2);
      x.stroke();
      if (s.type === 'arrow') {
        const ang = Math.atan2(y2 - y1, x2 - x1);
        const head = Math.max(size * 3.2, 10 * scale);
        x.beginPath();
        x.moveTo(x2, y2);
        x.lineTo(x2 - head * Math.cos(ang - 0.45), y2 - head * Math.sin(ang - 0.45));
        x.lineTo(x2 - head * Math.cos(ang + 0.45), y2 - head * Math.sin(ang + 0.45));
        x.closePath();
        x.fill();
      }
      break;
    }
    case 'rect':
    case 'ellipse': {
      if (pts.length < 2) break;
      const r = normRect(pts[0], pts[1]);
      x.beginPath();
      if (s.type === 'rect') x.rect(r.x, r.y, r.w, r.h);
      else x.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2);
      if (s.fill) x.fill();
      else x.stroke();
      break;
    }
    case 'text': {
      if (!s.text) break;
      const fontSize = Math.max(6, size * 5);
      x.font = `600 ${fontSize}px system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`;
      x.textBaseline = 'top';
      const lines = s.text.split('\n');
      lines.forEach((line, i) => {
        const ly = pts[0][1] + i * fontSize * 1.2;
        if (s.fill) {
          const m = x.measureText(line);
          x.save();
          x.fillStyle = contrastColor(s.color);
          x.fillRect(pts[0][0] - fontSize * 0.2, ly - fontSize * 0.1, m.width + fontSize * 0.4, fontSize * 1.2);
          x.restore();
        }
        x.fillText(line, pts[0][0], ly);
      });
      break;
    }
    case 'pixelate':
    case 'blur': {
      if (pts.length < 2) break;
      const r = normRect(pts[0], pts[1]);
      const rx = Math.max(0, Math.floor(r.x));
      const ry = Math.max(0, Math.floor(r.y));
      const rw = Math.min(x.canvas.width - rx, Math.ceil(r.w));
      const rh = Math.min(x.canvas.height - ry, Math.ceil(r.h));
      if (rw < 1 || rh < 1) break;
      const strength = Math.max(2, size * 2);
      if (s.type === 'pixelate') {
        const bw = Math.max(1, Math.round(rw / strength));
        const bh = Math.max(1, Math.round(rh / strength));
        const small = canvas(bw, bh);
        small.getContext('2d')!.drawImage(x.canvas, rx, ry, rw, rh, 0, 0, bw, bh);
        x.imageSmoothingEnabled = false;
        x.drawImage(small, 0, 0, bw, bh, rx, ry, rw, rh);
      } else {
        const data = x.getImageData(rx, ry, rw, rh);
        boxBlur(data.data, rw, rh, strength);
        x.putImageData(data, rx, ry);
      }
      break;
    }
  }
  x.restore();
}

function contrastColor(hex: string): string {
  const m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(hex);
  if (!m) return '#ffffff';
  const [r, g, b] = m.slice(1).map((v) => parseInt(v, 16));
  return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? '#111111' : '#ffffff';
}

/* ------------------------------------------------------------ full pipeline */

export interface RenderParts {
  /** Oriented image with colour/blur/vignette and shapes, before cropping. */
  full: HTMLCanvasElement;
}

/** Colour, blur, sharpen, vignette: in place on an oriented canvas. */
export function applyPixelEffects(c: HTMLCanvasElement, e: ImageEdit) {
  if (colorIsNeutral(e.color) && !e.blur && !e.sharpen && !e.vignette) return;
  const x = ctx2d(c);
  const data = x.getImageData(0, 0, c.width, c.height);
  const px = data.data;
  if (!colorIsNeutral(e.color)) applyColor(px, e.color);
  if (e.blur) boxBlur(px, c.width, c.height, relRadius(c.width, c.height, e.blur));
  if (e.sharpen) sharpen(px, c.width, c.height, (e.sharpen / 100) * 1.6, Math.max(1, relRadius(c.width, c.height, 6)));
  if (e.vignette) vignette(px, c.width, c.height, (e.vignette / 100) * 0.85);
  x.putImageData(data, 0, 0);
}

export function drawShapes(c: HTMLCanvasElement, shapes: Shape[], scale: number) {
  const x = ctx2d(c);
  for (const s of shapes) drawShape(x, s, scale);
}

export function cropCanvas(c: HTMLCanvasElement, crop: Rect | null, scale: number): HTMLCanvasElement {
  if (!crop) return c;
  const sx = Math.round(crop.x * scale);
  const sy = Math.round(crop.y * scale);
  const out = canvas(crop.w * scale, crop.h * scale);
  out.getContext('2d')!.drawImage(c, sx, sy, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

/** Render an image edit at full resolution (or scaled down for previews). */
export function renderImageEdit(src: Drawable, e: ImageEdit, scale = 1): HTMLCanvasElement {
  const c = orient(src, e, scale);
  applyPixelEffects(c, e);
  drawShapes(c, e.shapes, scale);
  return cropCanvas(c, e.crop, scale);
}
