// Cuts the page out of the photo and straightens it.
import type { Pixels } from '../ink';
import { pageSize, perspective, type Point, type Quad } from './geometry.ts';

/** `quad` holds fractions of the photo's size. */
export function cutOut(photo: Pixels, quad: Quad, maxPixels: number): Pixels {
  const { data: src, width: sw, height: sh } = photo;
  const corners = quad.map(([x, y]): Point => [x * sw, y * sh]) as Quad;
  const [w, h] = pageSize(corners, sw, sh, maxPixels);
  const [a, b, c, d, e, f, g, i] = perspective(corners);
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0, o = 0; y < h; y++) {
    const v = (y + 0.5) / h;
    for (let x = 0; x < w; x++, o += 4) {
      const u = (x + 0.5) / w;
      const z = g * u + i * v + 1;
      const px = Math.min(sw - 1, Math.max(0, (a * u + b * v + c) / z - 0.5));
      const py = Math.min(sh - 1, Math.max(0, (d * u + e * v + f) / z - 0.5));
      const [x0, y0] = [Math.floor(px), Math.floor(py)];
      const [fx, fy] = [px - x0, py - y0];
      const p = (y0 * sw + x0) * 4;
      const right = x0 < sw - 1 ? 4 : 0;
      const down = y0 < sh - 1 ? sw * 4 : 0;
      for (let k = 0; k < 3; k++) {
        const top = src[p + k] * (1 - fx) + src[p + right + k] * fx;
        const bottom = src[p + down + k] * (1 - fx) + src[p + down + right + k] * fx;
        data[o + k] = top * (1 - fy) + bottom * fy;
      }
      data[o + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}
