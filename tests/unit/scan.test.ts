import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import type { Pixels } from '../../src/engines/ink.ts';
import { findPage } from '../../src/engines/scan/find.ts';
import { WHOLE, isConvex, pageRatio, perspective, turned, upright, type Point, type Quad } from '../../src/engines/scan/geometry.ts';
import { cutOut } from '../../src/engines/scan/warp.ts';
import { cleanPage } from '../../src/engines/scan/clean.ts';
import { bitsToPng, packBits } from '../../src/engines/scan/bits.ts';
import { imagesToPdf } from '../../src/engines/pdf/ops.ts';

type Colour = [number, number, number];
const TABLE: Colour = [120, 80, 50];
const noise = (i: number) => ((i * 7919) % 13) - 6;

/** A printed page, by position in fractions of its size: lines of "text", a frame, and a red stamp. */
function print(u: number, v: number): Colour {
  const frame = u > 0.1 && u < 0.9 && v > 0.62 && v < 0.8 && !(u > 0.104 && u < 0.896 && v > 0.623 && v < 0.797);
  const text = u > 0.12 && u < 0.85 && v > 0.1 && v < 0.55 && (v * 40) % 1 < 0.35 && (u * 60) % 1 < 0.6;
  if (u > 0.6 && u < 0.8 && v > 0.84 && v < 0.93) return [200, 40, 40];
  return frame || text ? [40, 40, 45] : [235, 232, 225];
}

/** A photo of that page. `light` is the brightness at a position of the photo. */
function photo(w: number, h: number, quad: Quad | null, light: (x: number, y: number) => number = () => 1): Pixels {
  const data = new Uint8ClampedArray(w * h * 4);
  // From the photo back to the page.
  const m = quad && perspective(quad);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let [u, v] = [x / w, y / h];
      if (m) {
        const [a, b, c, d, e, f, g, i] = m;
        const [p, q, r, s] = [a - g * x, b - i * x, d - g * y, e - i * y];
        const det = p * s - q * r;
        [u, v] = [((x - c) * s - q * (y - f)) / det, (p * (y - f) - (x - c) * r) / det];
      }
      const colour = u >= 0 && v >= 0 && u <= 1 && v <= 1 ? print(u, v) : TABLE;
      const k = light(x / w, y / h);
      const o = (y * w + x) * 4;
      data.set(colour.map((c) => c * k + noise(y * w + x)), o);
      data[o + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

/** What a camera above the lower edge of the page sees of an A4 page. */
function seen(w: number, h: number, tilt: number, spin: number, distance = 1.7): Quad {
  const focal = 0.75 * Math.max(w, h);
  return ([[-0.5, -Math.SQRT1_2], [0.5, -Math.SQRT1_2], [0.5, Math.SQRT1_2], [-0.5, Math.SQRT1_2]] as Point[]).map(([x, y]): Point => {
    const [sx, sy] = [x * Math.cos(spin) - y * Math.sin(spin), x * Math.sin(spin) + y * Math.cos(spin)];
    const z = distance - sy * Math.sin(tilt);
    return [w / 2 + (focal * sx) / z, h / 2 + (focal * sy * Math.cos(tilt)) / z];
  }) as Quad;
}

const [W, H] = [900, 1200];
const at = ({ data, width, height }: Pixels, u: number, v: number) => {
  const i = (Math.floor(v * height) * width + Math.floor(u * width)) * 4;
  return [data[i], data[i + 1], data[i + 2]];
};

function assertNear(found: Quad | null, wanted: Quad): void {
  assert.ok(found, 'page found');
  found.forEach(([x, y], i) => {
    const off = Math.hypot(x * W - wanted[i][0], y * H - wanted[i][1]);
    assert.ok(off < 8, `corner ${i} is ${off.toFixed(1)} px off`);
  });
}

test('finds a page photographed at an angle, with its real proportions', () => {
  for (const [tilt, spin] of [[0, 0.1], [0.4, 0.05], [0.6, -0.15]]) {
    const quad = seen(W, H, tilt, spin);
    const found = findPage(photo(W, H, quad, (x) => 1 - 0.4 * x));
    assertNear(found, quad);
    // Close enough to be taken for exactly A4.
    const ratio = pageRatio(found!.map(([x, y]): Point => [x * W, y * H]) as Quad, W, H);
    assert.ok(Math.abs(ratio - Math.SQRT1_2) < 1e-9, String(ratio));
  }
});

test('finds a page that runs out of the photo at one side', () => {
  const quad: Quad = [[150, 300], [760, 290], [800, 1300], [110, 1310]];
  const found = findPage(photo(W, H, quad))!;
  assert.ok(found);
  assert.ok(Math.abs(found[0][1] * H - 300) < 8 && found[2][1] > 0.98 && found[3][1] > 0.98);
});

test('leaves flat scans and empty tables whole', () => {
  // The frame printed on the page must not be taken for its edge.
  assert.equal(findPage(photo(W, H, null)), null);
  assert.equal(findPage(photo(W, H, [[-900, -900], [-800, -900], [-800, -800], [-900, -800]])), null);
});

test('straightens the page and removes the shadow, but keeps colours', () => {
  const quad = seen(W, H, 0.5, 0.15);
  const shadow = (x: number) => 0.95 - 0.45 / (1 + Math.exp((0.5 - x) * 25));
  const source = photo(W, H, quad, shadow);
  const page = cutOut(source, quad.map(([x, y]) => [x / W, y / H]) as Quad, 1e6);
  assert.ok(Math.abs(page.width / page.height - Math.SQRT1_2) < 0.002);
  const copy = (): Pixels => ({ ...page, data: page.data.slice() });

  const colour = copy();
  cleanPage(colour, 'color');
  for (const u of [0.05, 0.3, 0.5, 0.7, 0.95]) for (const v of [0.04, 0.59, 0.7]) assert.ok(Math.min(...at(colour, u, v)) > 245, `paper at ${u}, ${v}: ${at(colour, u, v)}`);
  const [r, g] = at(colour, 0.7, 0.88);
  assert.ok(r > 170 && g < 90, `stamp: ${at(colour, 0.7, 0.88)}`);

  const gray = copy();
  cleanPage(gray, 'gray');
  assert.equal(new Set(at(gray, 0.7, 0.88)).size, 1);

  const bw = copy();
  cleanPage(bw, 'bw');
  assert.deepEqual([...new Set(bw.data)].sort(), [0, 255]);
  const same = copy();
  cleanPage(same, 'photo');
  assert.deepEqual(same.data, page.data);
});

test('corners are put in order and turned with the page', () => {
  const quad: Quad = [[0.1, 0.1], [0.9, 0.2], [0.8, 0.9], [0.2, 0.8]];
  for (let k = 0; k < 4; k++) {
    assert.deepEqual(upright(turned(quad, k)), quad);
    assert.deepEqual(upright([...turned(quad, k)].reverse() as Quad), quad);
  }
  // Turned clockwise, the lower left corner comes to the top left.
  assert.deepEqual(turned(quad, 1)[0], quad[3]);
  assert.ok(isConvex(quad));
  assert.ok(!isConvex([[0, 0], [1, 0], [0.1, 0.1], [0, 1]]));
  assert.ok(!isConvex([[0, 0], [1, 1], [1, 0], [0, 1]]));
});

test('black and white pages take one bit per pixel in PNG and PDF', async () => {
  const page = cutOut(photo(301, 200, null), WHOLE, 1e6);
  cleanPage(page, 'bw');
  const packed = packBits(page);
  const row = Math.ceil(page.width / 8);
  const raw = inflateSync(packed.bits);
  assert.equal(raw.length, (row + 1) * page.height);
  const above = new Uint8Array(row);
  for (let y = 0; y < page.height; y++) {
    for (let i = 0; i < row; i++) above[i] += raw[y * (row + 1) + 1 + i];
    for (let x = 0; x < page.width; x++) assert.equal((above[x >> 3] >> (7 - (x & 7))) & 1, page.data[(y * page.width + x) * 4] ? 1 : 0);
  }
  const doc = await PDFDocument.create();
  const png = await doc.embedPng(bitsToPng(packed));
  assert.deepEqual([png.width, png.height], [page.width, page.height]);

  const pdf = await imagesToPdf([{ kind: 'bits', ...packed }], 'a4', 0);
  assert.ok(pdf.length < packed.bits.length + 2000);
  const { width, height } = (await PDFDocument.load(pdf)).getPage(0).getSize();
  assert.ok(width > height, 'landscape');
  const trimmed = (await PDFDocument.load(await imagesToPdf([{ kind: 'bits', ...packed }], 'trim'))).getPage(0).getSize();
  assert.ok(Math.abs(trimmed.width / trimmed.height - page.width / page.height) < 0.001);
  assert.ok(trimmed.width <= 841.9 && trimmed.height <= 595.3);
});
