// Makes the photographed paper white and evenly lit.
import type { Pixels } from '../ink';

export type Look = 'color' | 'gray' | 'bw' | 'photo';

/** Brightness, relative to the paper, that becomes white. */
const WHITE = 0.9;
/** What becomes black depends on how dark the writing is, within these limits. */
const BLACK = [0.12, 0.42];

/** Changes the picture in place. 'photo' leaves it as it is, 'bw' leaves only 0 and 255. */
export function cleanPage(page: Pixels, look: Look): void {
  if (look === 'photo') return;
  const { data, width: w, height: h } = page;
  const paper = paperColour(page);
  const { cols, rows, cell, map } = paper;
  const black = inkLevel(page, paper);
  const counts = new Uint32Array(256);
  const here = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    const [r0, r1, fy] = between(y, cell, rows);
    for (let x = 0; x < w; x++) {
      const [c0, c1, fx] = between(x, cell, cols);
      const i = (y * w + x) * 4;
      for (let k = 0; k < 3; k++) {
        const top = map[(r0 * cols + c0) * 3 + k] * (1 - fx) + map[(r0 * cols + c1) * 3 + k] * fx;
        const bottom = map[(r1 * cols + c0) * 3 + k] * (1 - fx) + map[(r1 * cols + c1) * 3 + k] * fx;
        here[k] = (data[i + k] / (top * (1 - fy) + bottom * fy) - black) / (WHITE - black);
      }
      if (look === 'color') {
        for (let k = 0; k < 3; k++) data[i + k] = here[k] * 255;
      } else {
        data[i] = data[i + 1] = data[i + 2] = (0.299 * here[0] + 0.587 * here[1] + 0.114 * here[2]) * 255;
        counts[data[i]]++;
      }
    }
  }
  whitenEdges(page);
  if (look !== 'bw') return;
  const limit = Math.min(200, Math.max(120, divide(counts)));
  for (let i = 0; i < data.length; i += 4) data[i] = data[i + 1] = data[i + 2] = data[i] > limit ? 255 : 0;
}

/** Brightness of the darkest writing relative to the paper, so that pencil and thin print become readable. */
function inkLevel({ data, width: w, height: h }: Pixels, { cols, cell, map }: Paper): number {
  const counts = new Uint16Array(256);
  const step = Math.max(1, Math.round(Math.sqrt((w * h) / 60_000)));
  let total = 0;
  // The rim may still show the table.
  for (let y = Math.round(h * 0.03); y < h * 0.97; y += step) {
    for (let x = Math.round(w * 0.03); x < w * 0.97; x += step, total++) {
      const p = (Math.floor(y / cell) * cols + Math.floor(x / cell)) * 3;
      counts[Math.min(255, Math.round((data[(y * w + x) * 4 + 1] / map[p + 1]) * 255))]++;
    }
  }
  return Math.min(BLACK[1], Math.max(BLACK[0], percentile(counts, total * 0.015) / 255));
}

/** Paper is never quite straight. Slivers of the table along the edges become white, wider dark areas stay. */
function whitenEdges({ data, width: w, height: h }: Pixels): void {
  const limit = Math.max(3, Math.round(Math.min(w, h) * 0.018));
  const light = (i: number) => 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  const along = (count: number, start: (n: number) => number, step: number) => {
    for (let n = 0; n < count; n++) {
      const from = start(n) * 4;
      let k = 0;
      while (k <= limit && light(from + k * step * 4) < 235) k++;
      if (k > limit) continue;
      for (let j = 0; j < k; j++) data.fill(255, from + j * step * 4, from + j * step * 4 + 4);
    }
  };
  along(h, (y) => y * w, 1);
  along(h, (y) => y * w + w - 1, -1);
  along(w, (x) => x, w);
  along(w, (x) => (h - 1) * w + x, -w);
}

/** The two cells between whose centres a pixel lies, and how far it is from the first. */
function between(x: number, cell: number, count: number): [number, number, number] {
  const at = Math.min(count - 1, Math.max(0, (x + 0.5) / cell - 0.5));
  const first = Math.floor(at);
  return [first, Math.min(count - 1, first + 1), at - first];
}

interface Paper {
  cols: number;
  rows: number;
  cell: number;
  /** Colour of the empty paper in every cell. */
  map: Float32Array;
}

/**
 * Looks at the picture in small squares. The brightest part of a square is
 * the paper between the letters, as bright as the light at that place. Squares
 * that show a picture or a coloured area take their value from the paper around.
 */
function paperColour({ data, width: w, height: h }: Pixels): Paper {
  const cell = Math.max(6, Math.ceil(Math.max(w, h) / 90));
  const [cols, rows] = [Math.ceil(w / cell), Math.ceil(h / cell)];
  const n = cols * rows;
  const map = new Float32Array(n * 3);
  const flat = new Uint8Array(n);
  const step = Math.max(1, Math.floor(cell / 14));
  const counts = [0, 1, 2].map(() => new Uint16Array(256));
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      counts.forEach((x) => x.fill(0));
      let total = 0;
      for (let y = r * cell; y < Math.min(h, (r + 1) * cell); y += step) {
        for (let x = c * cell; x < Math.min(w, (c + 1) * cell); x += step, total++) {
          const i = (y * w + x) * 4;
          for (let k = 0; k < 3; k++) counts[k][data[i + k]]++;
        }
      }
      let spread = 0;
      for (let k = 0; k < 3; k++) {
        const high = percentile(counts[k], total * 0.85);
        map[(r * cols + c) * 3 + k] = Math.max(1, high);
        spread = Math.max(spread, 1 - percentile(counts[k], total * 0.6) / Math.max(1, high));
      }
      flat[r * cols + c] = spread < 0.13 ? 1 : 0;
    }
  }

  // What the paper looks like: the middle of the brighter half of the even squares.
  const light = (i: number) => 0.299 * map[i * 3] + 0.587 * map[i * 3 + 1] + 0.114 * map[i * 3 + 2];
  const even = [...flat.keys()].filter((i) => flat[i]).sort((a, b) => light(b) - light(a));
  const typical = even.slice(0, Math.max(1, even.length >> 1));
  const mid = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1] ?? 255;
  const tint = (i: number, k: number) => map[i * 3 + k] / (map[i * 3] + map[i * 3 + 1] + map[i * 3 + 2]);
  const paperTint = [0, 1, 2].map((k) => mid(typical.map((i) => tint(i, k))));
  const paperLight = mid(typical.map(light));
  let known = Uint8Array.from({ length: n }, (_, i) =>
    flat[i] && light(i) > paperLight * 0.3 && [0, 1, 2].reduce((sum, k) => sum + Math.abs(tint(i, k) - paperTint[k]), 0) < 0.07 ? 1 : 0,
  );
  if (known.reduce((a, b) => a + b, 0) < n * 0.15) {
    // Hardly any paper to be seen: correct the overall brightness only.
    const bright = [0, 1, 2].map((k) => Array.from({ length: n }, (_, i) => map[i * 3 + k]).sort((a, b) => b - a)[Math.floor(n * 0.05)]);
    for (let i = 0; i < n; i++) map.set(bright, i * 3);
    return { cols, rows, cell, map };
  }

  const around = (i: number, use: (j: number) => void) => {
    const [r, c] = [Math.floor(i / cols), i % cols];
    for (let y = Math.max(0, r - 1); y <= Math.min(rows - 1, r + 1); y++) for (let x = Math.max(0, c - 1); x <= Math.min(cols - 1, c + 1); x++) use(y * cols + x);
  };
  // A single dark square between bright ones is a thick letter, not a shadow.
  const lights = Float32Array.from({ length: n }, (_, i) => light(i));
  known = known.map((ok, i) => {
    let brighter = 0;
    around(i, (j) => (brighter += known[j] && lights[j] > lights[i] * 1.12 ? 1 : 0));
    return ok && brighter < 5 ? 1 : 0;
  });
  // Fill the gaps from their edges inwards.
  for (let gaps = true; gaps; ) {
    gaps = false;
    const next = known.slice();
    for (let i = 0; i < n; i++) {
      if (known[i]) continue;
      const sum = [0, 0, 0];
      let count = 0;
      around(i, (j) => {
        if (!known[j]) return;
        for (let k = 0; k < 3; k++) sum[k] += map[j * 3 + k];
        count++;
      });
      if (!count) {
        gaps = true;
        continue;
      }
      for (let k = 0; k < 3; k++) map[i * 3 + k] = sum[k] / count;
      next[i] = 1;
    }
    known = next;
  }
  // Smooth steps between squares.
  const smooth = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    let count = 0;
    around(i, (j) => {
      for (let k = 0; k < 3; k++) smooth[i * 3 + k] += map[j * 3 + k];
      count++;
    });
    for (let k = 0; k < 3; k++) smooth[i * 3 + k] /= count;
  }
  return { cols, rows, cell, map: smooth };
}

function percentile(counts: Uint16Array, wanted: number): number {
  let sum = 0;
  for (let v = 0; v < 256; v++) if ((sum += counts[v]) >= wanted) return v;
  return 255;
}

/** Best limit between ink and paper (Otsu's method). */
function divide(counts: Uint32Array): number {
  const total = counts.reduce((a, b) => a + b, 0);
  const sum = counts.reduce((a, b, v) => a + b * v, 0);
  let [below, sumBelow, best, at] = [0, 0, 0, 160];
  for (let v = 0; v < 256; v++) {
    below += counts[v];
    sumBelow += v * counts[v];
    if (!below || below === total) continue;
    const gap = sumBelow / below - (sum - sumBelow) / (total - below);
    const score = below * (total - below) * gap * gap;
    if (score > best) [best, at] = [score, v];
  }
  return at;
}
