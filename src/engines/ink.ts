// Gets the pen strokes out of a photo of a signature on paper.

export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * Returns only the strokes, in one colour on a transparent background and
 * cut to their size, or null if there are none. `strength` (0 to 1) is how
 * much is taken for ink: more catches faint strokes, but also shadows.
 */
export function extractInk(src: Pixels, color: [number, number, number], strength = 0.5): Pixels | null {
  const { data, width: w, height: h } = src;
  const gray = new Float32Array(w * h);
  for (let i = 0; i < gray.length; i++) gray[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];

  // Compare each point with the brightness around it, so shadows and uneven light do not matter.
  const around = localMean(gray, w, h, Math.max(8, Math.round(Math.max(w, h) / 16)));
  const needed = 0.34 - 0.28 * strength;
  const alpha = new Float32Array(w * h);
  for (let i = 0; i < alpha.length; i++) {
    const darker = 1 - gray[i] / Math.max(around[i], 1);
    alpha[i] = Math.min(1, Math.max(0, (darker - needed) / 0.12));
  }
  dropSpecks(alpha, w, h);

  let [x0, y0, x1, y1] = [w, h, -1, -1];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (alpha[y * w + x] < 0.3) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = y;
    }
  }
  if (x1 < 0) return null;
  const pad = 2;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  const width = Math.min(w, x1 + pad + 1) - x0;
  const height = Math.min(h, y1 + pad + 1) - y0;
  const out = new Uint8ClampedArray(width * height * 4);
  const [r, g, b] = color.map((c) => c * 255);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) out.set([r, g, b, alpha[(y + y0) * w + x + x0] * 255], (y * width + x) * 4);
  }
  return { data: out, width, height };
}

/** Average of the square with the given radius around every point. */
function localMean(v: Float32Array, w: number, h: number, radius: number): Float32Array {
  const sums = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += v[y * w + x];
      sums[(y + 1) * (w + 1) + x + 1] = sums[y * (w + 1) + x + 1] + row;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const [top, bottom] = [Math.max(0, y - radius), Math.min(h, y + radius + 1)];
    for (let x = 0; x < w; x++) {
      const [left, right] = [Math.max(0, x - radius), Math.min(w, x + radius + 1)];
      const sum = sums[bottom * (w + 1) + right] - sums[top * (w + 1) + right] - sums[bottom * (w + 1) + left] + sums[top * (w + 1) + left];
      out[y * w + x] = sum / ((bottom - top) * (right - left));
    }
  }
  return out;
}

/** Removes paper grain, and things that run out of the picture such as the edge of the paper. */
function dropSpecks(alpha: Float32Array, w: number, h: number): void {
  const seen = new Uint8Array(w * h);
  const small = Math.max(6, (w * h) / 60_000);
  const parts: { points: number[]; edge: boolean }[] = [];
  for (let start = 0; start < alpha.length; start++) {
    if (seen[start] || alpha[start] === 0) continue;
    const points = [start];
    let edge = false;
    seen[start] = 1;
    for (let k = 0; k < points.length; k++) {
      const x = points[k] % w;
      const y = (points[k] - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) edge = true;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(h - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(w - 1, x + 1); nx++) {
          const n = ny * w + nx;
          if (seen[n] || alpha[n] === 0) continue;
          seen[n] = 1;
          points.push(n);
        }
      }
    }
    parts.push({ points, edge });
  }
  const real = parts.filter((p) => p.points.length >= small);
  // A tightly cropped signature may touch the edge itself; then keep it.
  const inside = real.filter((p) => !p.edge);
  const keep = new Set(inside.length ? inside : real);
  for (const part of parts) if (!keep.has(part)) for (const i of part.points) alpha[i] = 0;
}
