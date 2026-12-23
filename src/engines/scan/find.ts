// Finds the sheet of paper in a photo: straight edges first, then the four of
// them that together look most like the outline of a page.
import type { Pixels } from '../ink';
import { isConvex, meet, quadArea, upright, type Point, type Quad } from './geometry.ts';

/** Longest side of the copy in which edges are searched. */
const SMALL = 360;
/** Directions a line can have; its normal points to the brighter side, so all 360 degrees count. */
const ANGLES = 360;
const MAX_LINES = 70;
/** Smallest part of the photo a page has to fill. */
const MIN_AREA = 0.08;
/** How much of a side has to be visible as an edge. */
const MIN_SIDE = 0.4;
const MIN_MEAN = 0.62;
/** Distance from an edge at which the colours of its two sides are compared. */
const SIDE = 4;
/** What a side counts that lies on the border of the photo, where nothing can be seen. */
const BORDER = 0.55;

interface Edges {
  w: number;
  h: number;
  /** Strength of thinned edges, 0 elsewhere. */
  mag: Float32Array;
  /** Direction to the brighter side, in radians. */
  dir: Float32Array;
  /** The smoothed colour channels. */
  colours: Float32Array[];
}

/** A line as `x cos a + y sin a = r`. */
interface Line {
  a: number;
  nx: number;
  ny: number;
  r: number;
  border: boolean;
  /** Point on the line where `seen` starts. */
  start: number;
  /** Running count of the places at which an edge is visible. */
  seen: Float32Array;
}

/** The corners of the page as fractions of the photo's size, or null if there is no clear page. */
export function findPage(photo: Pixels): Quad | null {
  const small = shrink(photo, SMALL);
  const edges = findEdges(small);
  const found = bestQuad(edges, findLines(edges));
  if (!found) return null;
  const { w, h } = edges;
  const [sx, sy] = [photo.width / w, photo.height / h];
  const scaled = found.corners.map(([x, y]): Point => [(x + 0.5) * sx - 0.5, (y + 0.5) * sy - 0.5]) as Quad;
  const sharp = refine(photo, scaled, found.border, found.inward, Math.max(sx, sy));
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  // A hair further in, so that nothing of the table is left along the edges.
  const middle = [0, 1].map((k) => sharp.reduce((sum, p) => sum + p[k], 0) / 4);
  for (const p of sharp) for (const k of [0, 1]) p[k] += (middle[k] - p[k]) * 0.005;
  return upright(sharp.map(([x, y]): Point => [clamp((x + 0.5) / photo.width), clamp((y + 0.5) / photo.height)]) as Quad);
}

/** Averages the picture down so that no side is longer than `max`. */
export function shrink(src: Pixels, max: number): Pixels {
  const scale = Math.max(1, Math.max(src.width, src.height) / max);
  const [w, h] = [Math.max(1, Math.round(src.width / scale)), Math.max(1, Math.round(src.height / scale))];
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const [y0, y1] = span(y, h, src.height);
    for (let x = 0; x < w; x++) {
      const [x0, x1] = span(x, w, src.width);
      let [r, g, b] = [0, 0, 0];
      for (let j = y0; j < y1; j++) {
        for (let i = (j * src.width + x0) * 4; i < (j * src.width + x1) * 4; i += 4) {
          r += src.data[i];
          g += src.data[i + 1];
          b += src.data[i + 2];
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      data.set([r / n, g / n, b / n, 255], (y * w + x) * 4);
    }
  }
  return { data, width: w, height: h };
}

function span(i: number, parts: number, size: number): [number, number] {
  const from = Math.floor((i * size) / parts);
  return [from, Math.max(from + 1, Math.floor(((i + 1) * size) / parts))];
}

function findEdges(src: Pixels): Edges {
  const { width: w, height: h } = src;
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const all = new Float32Array(w * h);
  const colours: Float32Array[] = [];
  // White paper on a coloured table can be equally bright, so every colour channel is looked at.
  for (let c = 0; c < 3; c++) {
    let v = new Float32Array(w * h);
    for (let i = 0; i < v.length; i++) v[i] = src.data[i * 4 + c];
    v = blur(blur(v, w, h), w, h);
    colours.push(v);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        const dx = (v[i + 1] - v[i - 1]) / 2;
        const dy = (v[i + w] - v[i - w]) / 2;
        const m = Math.hypot(dx, dy);
        if (m > all[i]) [all[i], gx[i], gy[i]] = [m, dx, dy];
      }
    }
  }
  // Keep only the ridge of each edge.
  const mag = new Float32Array(w * h);
  const dir = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (all[i] < 1.5) continue;
      const step = Math.abs(gx[i]) > Math.abs(gy[i]) * 2.4 ? 1 : Math.abs(gy[i]) > Math.abs(gx[i]) * 2.4 ? w : gx[i] * gy[i] > 0 ? w + 1 : w - 1;
      if (all[i] < all[i - step] || all[i] < all[i + step]) continue;
      mag[i] = all[i];
      dir[i] = Math.atan2(gy[i], gx[i]);
    }
  }
  return { w, h, mag, dir, colours };
}

function blur(v: Float32Array, w: number, h: number): Float32Array<ArrayBuffer> {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      tmp[i] = (v[x ? i - 1 : i] + 2 * v[i] + v[x < w - 1 ? i + 1 : i]) / 4;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      out[i] = (tmp[y ? i - w : i] + 2 * tmp[i] + tmp[y < h - 1 ? i + w : i]) / 4;
    }
  }
  return out;
}

const RAD = (2 * Math.PI) / ANGLES;
const COS = Float64Array.from({ length: ANGLES }, (_, a) => Math.cos(a * RAD));
const SIN = Float64Array.from({ length: ANGLES }, (_, a) => Math.sin(a * RAD));

/** The strongest straight lines (Hough transform), and the four borders of the photo. */
function findLines(edges: Edges): Line[] {
  const { w, h, mag, dir } = edges;
  const half = Math.ceil(Math.hypot(w, h));
  const rows = 2 * half + 1;
  const votes = new Float32Array(ANGLES * rows);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const m = mag[y * w + x];
      if (!m) continue;
      const weight = Math.min(m, 10);
      const at = Math.round(dir[y * w + x] / RAD);
      for (let d = -4; d <= 4; d++) {
        const a = (at + d + ANGLES) % ANGLES;
        votes[a * rows + Math.round(x * COS[a] + y * SIN[a]) + half] += weight;
      }
    }
  }
  const lines: Line[] = [];
  const floor = Math.min(w, h) * 0.3;
  const order = [...votes.keys()].filter((i) => votes[i] > floor).sort((a, b) => votes[b] - votes[a]);
  for (const i of order) {
    const a = Math.floor(i / rows);
    const r = (i % rows) - half;
    // One line per edge. Lines are compared where they cross the middle of the photo.
    const at = middle(a * RAD, r, w, h);
    const same = lines.some((l) => turn(l.a, a * RAD) < 0.09 && Math.abs(middle(l.a, l.r, w, h) - at) < 5);
    if (same) continue;
    lines.push(trace(edges, a * RAD, r));
    if (lines.length === MAX_LINES) break;
  }
  const none = new Float32Array(0);
  const border = (a: number, r: number): Line => ({ a, nx: Math.round(Math.cos(a)), ny: Math.round(Math.sin(a)), r, border: true, start: 0, seen: none });
  return [...lines, border(0, 0), border(Math.PI, 1 - w), border(Math.PI / 2, 0), border(-Math.PI / 2, 1 - h)];
}

/** Distance of a line from the middle of the photo. */
const middle = (a: number, r: number, w: number, h: number) => r - (w / 2) * Math.cos(a) - (h / 2) * Math.sin(a);

/** Angle between two directions, 0 to pi. */
const turn = (a: number, b: number) => Math.abs(((((a - b) % (2 * Math.PI)) + 3 * Math.PI) % (2 * Math.PI)) - Math.PI);

/**
 * Notes along the whole line where there is an edge that runs its way and has
 * different colours on its two sides. A printed line, such as the frame of a
 * table, has the same paper on both.
 */
function trace({ w, h, mag, dir, colours }: Edges, a: number, r: number): Line {
  const [nx, ny] = [Math.cos(a), Math.sin(a)];
  const reach = Math.ceil(Math.hypot(w, h));
  const seen = new Float32Array(2 * reach + 2);
  const index = (x: number, y: number) => Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x)));
  for (let k = 0; k <= 2 * reach; k++) {
    const t = k - reach;
    const [px, py] = [r * nx - t * ny, r * ny + t * nx];
    let hit = 0;
    for (let o = -2; o <= 2 && !hit; o++) {
      const [x, y] = [Math.round(px + o * nx), Math.round(py + o * ny)];
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const i = y * w + x;
      if (!mag[i] || turn(dir[i], a) > 0.4) continue;
      const [bright, dark] = [index(x + SIDE * nx, y + SIDE * ny), index(x - SIDE * nx, y - SIDE * ny)];
      if (colours.some((c) => c[bright] - c[dark] > 4)) hit = 1;
    }
    seen[k + 1] = seen[k] + hit;
  }
  return { a, nx, ny, r, border: false, start: -reach, seen };
}

/** Part of the line between two of its points that is visible as an edge. */
function visible(line: Line, p: Point, q: Point): number {
  if (line.border) return BORDER;
  const at = ([x, y]: Point) => Math.min(line.seen.length - 1, Math.max(0, Math.round(y * line.nx - x * line.ny - line.start)));
  const [from, to] = [at(p), at(q)].sort((x, y) => x - y);
  return to > from ? (line.seen[to] - line.seen[from]) / (to - from) : 0;
}

interface Found {
  corners: Quad;
  /** For each side (starting at the corner with the same number): lies on the border of the photo. */
  border: boolean[];
  /** The page is brighter than what is around it. */
  inward: boolean;
}

function bestQuad({ w, h }: Edges, lines: Line[]): Found | null {
  // Opposite sides: the brighter side is towards each other (bright page) or away (dark page).
  const pairs: [Line, Line, boolean][] = [];
  lines.forEach((p, i) => {
    for (const q of lines.slice(i + 1)) {
      if (turn(p.a, q.a + Math.PI) > 0.8 || (p.border && q.border)) continue;
      const gap = middle(p.a, p.r, w, h) + middle(q.a, q.r, w, h);
      if (Math.abs(gap) < Math.min(w, h) * 0.15) continue;
      const inward = gap < 0;
      // The borders look inwards, which fits a page of any brightness only if turned round.
      if (!inward && (p.border || q.border)) continue;
      pairs.push([p, q, inward]);
    }
  });
  let best: Found | null = null;
  let top = 0;
  const inside = ([x, y]: Point) => x > -0.03 * w && y > -0.03 * h && x < 1.03 * w && y < 1.03 * h;
  pairs.forEach(([a, c, inward], i) => {
    for (const [b, d, same] of pairs.slice(i + 1)) {
      if (same !== inward) continue;
      const lean = turn(a.a, b.a);
      if (lean < 0.75 || lean > Math.PI - 0.75) continue;
      const corners: Quad = [meet(d, a), meet(a, b), meet(b, c), meet(c, d)];
      if (!corners.every(inside) || !isConvex(corners)) continue;
      const area = quadArea(corners) / (w * h);
      if (area < MIN_AREA) continue;
      const sides = [a, b, c, d];
      const seen = sides.map((s, k) => visible(s, corners[k], corners[(k + 1) % 4]));
      const least = Math.min(...seen);
      const mean = seen.reduce((x, y) => x + y) / 4;
      if (least < MIN_SIDE || mean < MIN_MEAN || sides.filter((s) => s.border).length > 1) continue;
      const score = (mean + least) * area ** 0.25;
      if (score <= top) continue;
      top = score;
      best = { corners, border: sides.map((s) => s.border), inward };
    }
  });
  return best;
}

/** Moves the sides to where the edge is in the larger picture. */
function refine(photo: Pixels, quad: Quad, border: boolean[], inward: boolean, scale: number): Quad {
  const { data, width: w, height: h } = photo;
  const reach = Math.ceil(scale * 2.5) + 1;
  const centre = [0, 1].map((k) => quad.reduce((sum, p) => sum + p[k], 0) / 4);
  const lines = quad.map((p, k) => {
    const q = quad[(k + 1) % 4];
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const [tx, ty] = [(q[0] - p[0]) / length, (q[1] - p[1]) / length];
    let [nx, ny] = [-ty, tx];
    if ((centre[0] - p[0]) * nx + (centre[1] - p[1]) * ny < 0) [nx, ny] = [-nx, -ny];
    const straight = { nx, ny, r: p[0] * nx + p[1] * ny };
    if (border[k]) return straight;
    // Colour at a distance from the line, averaged a little along it.
    const colour = (t: number, o: number, c: number) => {
      let sum = 0;
      for (let s = -2; s <= 2; s++) {
        const x = Math.min(w - 1, Math.max(0, Math.round(p[0] + (t + s) * tx + o * nx)));
        const y = Math.min(h - 1, Math.max(0, Math.round(p[1] + (t + s) * ty + o * ny)));
        sum += data[(y * w + x) * 4 + c];
      }
      return sum / 5;
    };
    const points: { t: number; o: number }[] = [];
    for (let n = 0; n <= 60; n++) {
      const t = length * (0.04 + (0.92 * n) / 60);
      let [most, at] = [4, NaN];
      const profile = [0, 1, 2].map((c) => Array.from({ length: 2 * reach + 5 }, (_, i) => colour(t, i - reach - 2, c)));
      for (let o = -reach; o <= reach; o++) {
        for (const v of profile) {
          const i = o + reach + 2;
          const rise = ((v[i + 1] + v[i + 2] - v[i - 1] - v[i - 2]) / 2) * (inward ? 1 : -1);
          if (rise > most) [most, at] = [rise, o];
        }
      }
      if (!Number.isNaN(at)) points.push({ t: t - length / 2, o: at });
    }
    // A line through the points, without those that belong to something else.
    let [slope, offset] = [0, median(points.map((x) => x.o))];
    for (let round = 0, limit = scale * 1.5 + 1; round < 4; round++, limit = Math.max(1.5, limit / 1.6)) {
      const near = points.filter((x) => Math.abs(x.o - offset - slope * x.t) <= limit);
      if (near.length < 15) return straight;
      const [mt, mo] = [avg(near.map((x) => x.t)), avg(near.map((x) => x.o))];
      const spread = near.reduce((sum, x) => sum + (x.t - mt) ** 2, 0);
      slope = near.reduce((sum, x) => sum + (x.t - mt) * (x.o - mo), 0) / spread;
      offset = mo - slope * mt;
    }
    const at = (t: number): Point => [p[0] + (t + length / 2) * tx + (offset + slope * t) * nx, p[1] + (t + length / 2) * ty + (offset + slope * t) * ny];
    const [from, to] = [at(-length / 2), at(length / 2)];
    const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const [mx, my] = [-(to[1] - from[1]) / long, (to[0] - from[0]) / long];
    return { nx: mx, ny: my, r: from[0] * mx + from[1] * my };
  });
  const out = quad.map((_, k) => meet(lines[(k + 3) % 4], lines[k])) as Quad;
  return isConvex(out) ? out : quad;
}

const avg = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const median = (v: number[]) => (v.length ? v.sort((a, b) => a - b)[v.length >> 1] : 0);
