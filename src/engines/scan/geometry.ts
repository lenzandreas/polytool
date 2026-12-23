// Corners, lines and the perspective of a photographed page.

export type Point = [number, number];
/** Corners of a page, clockwise from the top left one of the finished page. */
export type Quad = [Point, Point, Point, Point];

export const WHOLE: Quad = [[0, 0], [1, 0], [1, 1], [0, 1]];

/** Intersection of two lines given as `x nx + y ny = r`. */
export function meet(p: { nx: number; ny: number; r: number }, q: { nx: number; ny: number; r: number }): Point {
  const det = p.nx * q.ny - p.ny * q.nx;
  return [(p.r * q.ny - q.r * p.ny) / det, (q.r * p.nx - p.r * q.nx) / det];
}

export function quadArea(quad: Quad): number {
  let sum = 0;
  quad.forEach(([x, y], i) => {
    const [u, v] = quad[(i + 1) % 4];
    sum += x * v - u * y;
  });
  return Math.abs(sum) / 2;
}

/** False if a corner lies inside the triangle of the others, or sides cross. */
export function isConvex(quad: Quad): boolean {
  const turns = quad.map(([x, y], i) => {
    const [u, v] = quad[(i + 1) % 4];
    const [s, t] = quad[(i + 2) % 4];
    return Math.sign((u - x) * (t - v) - (v - y) * (s - u));
  });
  return turns[0] !== 0 && turns.every((s) => s === turns[0]);
}

/** Puts the corners in order: clockwise, starting where the page's top left corner most likely is. */
export function upright(quad: Quad): Quad {
  const [a, b, c] = quad;
  const clockwise = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) > 0;
  const q = clockwise ? quad : ([...quad].reverse() as Quad);
  const level = (k: number) => {
    const [tl, tr, br, bl] = turned(q, k);
    return tr[0] - tl[0] + br[0] - bl[0] - Math.abs(tr[1] - tl[1] + br[1] - bl[1]);
  };
  return turned(q, [0, 1, 2, 3].reduce((best, k) => (level(k) > level(best) ? k : best)));
}

/** The same page, turned clockwise by `quarters` × 90 degrees. */
export function turned(quad: Quad, quarters: number): Quad {
  return quad.map((_, i) => quad[(i - quarters + 8) % 4]) as Quad;
}

const A4 = Math.SQRT2;

/**
 * Width divided by height of the real page. The perspective tells how much a
 * page lying at an angle was squeezed (Zhang & He, "Whiteboard scanning and
 * image enhancement"). `quad` is in pixels.
 */
export function pageRatio(quad: Quad, photoWidth: number, photoHeight: number): number {
  const [m1, m2, m4, m3] = quad.map(([x, y]) => [x - photoWidth / 2, y - photoHeight / 2, 1]);
  const k2 = dot(cross(m1, m4), m3) / dot(cross(m2, m4), m3);
  const k3 = dot(cross(m1, m4), m2) / dot(cross(m3, m4), m2);
  const n2 = m2.map((v, i) => k2 * v - m1[i]);
  const n3 = m3.map((v, i) => k3 * v - m1[i]);
  // Focal length. It only shows if both pairs of sides clearly run towards each
  // other; otherwise that of a usual phone camera will do.
  const long = Math.max(photoWidth, photoHeight);
  const clear = [n2, n3].every((n) => Math.abs(n[2]) * long > 0.2 * Math.hypot(n[0], n[1]));
  let f2 = -(n2[0] * n3[0] + n2[1] * n3[1]) / (n2[2] * n3[2]);
  if (!clear || !(f2 > (0.5 * long) ** 2 && f2 < (2.5 * long) ** 2)) f2 = (0.75 * long) ** 2;
  const size = (n: number[]) => Math.sqrt((n[0] ** 2 + n[1] ** 2) / f2 + n[2] ** 2);
  // A camera held at an angle squeezes a page only so much. More than that means
  // the outline is not a whole page, e.g. because part of it is outside the photo.
  const side = (i: number) => Math.hypot(quad[(i + 1) % 4][0] - quad[i][0], quad[(i + 1) % 4][1] - quad[i][1]);
  const seen = (side(0) + side(2)) / (side(1) + side(3));
  const measured = size(n2) / size(n3);
  const ratio = measured > seen / 1.8 && measured < seen * 1.8 ? measured : seen;
  // Most pages are A4; measuring is not exact enough to say otherwise if it is that close.
  for (const exact of [A4, 1 / A4]) if (Math.abs(ratio / exact - 1) < 0.045) return exact;
  return ratio;
}

const cross = (a: number[], b: number[]) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Size in pixels that keeps the detail of the photo, up to `maxPixels`. */
export function pageSize(quad: Quad, photoWidth: number, photoHeight: number, maxPixels: number): [number, number] {
  const side = (i: number) => Math.hypot(quad[(i + 1) % 4][0] - quad[i][0], quad[(i + 1) % 4][1] - quad[i][1]);
  const ratio = pageRatio(quad, photoWidth, photoHeight);
  let w = Math.max(side(0), side(2), Math.max(side(1), side(3)) * ratio);
  w = Math.min(w, Math.sqrt(maxPixels * ratio));
  return [Math.max(1, Math.round(w)), Math.max(1, Math.round(w / ratio))];
}

/** Coefficients that take a point of the unit square to the photo. */
export function perspective([p0, p1, p2, p3]: Quad): number[] {
  const [sx, sy] = [p0[0] - p1[0] + p2[0] - p3[0], p0[1] - p1[1] + p2[1] - p3[1]];
  const [dx1, dy1, dx2, dy2] = [p1[0] - p2[0], p1[1] - p2[1], p3[0] - p2[0], p3[1] - p2[1]];
  const det = dx1 * dy2 - dx2 * dy1;
  const g = (sx * dy2 - dx2 * sy) / det;
  const h = (dx1 * sy - sx * dy1) / det;
  return [p1[0] - p0[0] + g * p1[0], p3[0] - p0[0] + h * p3[0], p0[0], p1[1] - p0[1] + g * p1[1], p3[1] - p0[1] + h * p3[1], p0[1], g, h];
}
