import type { ColorAdjust } from './recipe';

/**
 * One colour pipeline for image editing, video preview and video export:
 *   1. linear channel mix (exposure, warmth, preset)  → ffmpeg colorchannelmixer
 *   2. luma contrast + brightness, saturation          → ffmpeg eq
 *   3. hue rotation                                    → ffmpeg hue
 *   4. per-channel offset (image-only presets)
 */

type M3 = [number, number, number, number, number, number, number, number, number];

export interface Preset {
  id: string;
  m: M3;
  offset?: [number, number, number];
  /** Presets that can be expressed with ffmpeg filters (no offset term). */
  video: boolean;
}

const I: M3 = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const L = [0.299, 0.587, 0.114];
const satMatrix = (s: number): M3 => {
  const m = [] as number[];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) m.push((1 - s) * L[c] + (r === c ? s : 0));
  return m as M3;
};
const gray: M3 = [...L, ...L, ...L] as M3;
const sepia: M3 = [0.393, 0.769, 0.189, 0.349, 0.686, 0.168, 0.272, 0.534, 0.131];
const mix = (a: M3, b: M3, t: number) => a.map((v, i) => v * (1 - t) + b[i] * t) as M3;
const scale = (a: M3, k: number) => a.map((v) => v * k) as M3;

export const PRESETS: Preset[] = [
  { id: 'none', m: I, video: true },
  { id: 'grayscale', m: gray, video: true },
  { id: 'sepia', m: sepia, video: true },
  { id: 'warm', m: [1.08, 0, 0, 0, 1.02, 0, 0, 0, 0.86], video: true },
  { id: 'cool', m: [0.88, 0, 0, 0, 1, 0, 0, 0, 1.12], video: true },
  { id: 'vivid', m: satMatrix(1.45), video: true },
  { id: 'noir', m: scale(gray, 1.35), offset: [-0.17, -0.17, -0.17], video: false },
  { id: 'fade', m: mix(scale(I, 0.82), gray, 0.2), offset: [0.1, 0.1, 0.1], video: false },
  { id: 'vintage', m: scale(mix(I, sepia, 0.55), 0.9), offset: [0.06, 0.04, 0.0], video: false },
  { id: 'invert', m: scale(I, -1), offset: [1, 1, 1], video: false },
];

const presetOf = (id: string) => PRESETS.find((p) => p.id === id) ?? PRESETS[0];

const mul = (a: M3, b: M3): M3 => {
  const o = [] as number[];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o.push(a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c]);
  return o as M3;
};

/** Linear part: preset ∘ warmth ∘ exposure. */
export function linearMatrix(c: ColorAdjust): M3 {
  const ex = Math.pow(2, c.exposure / 100);
  const w = (c.warmth / 100) * 0.18;
  const base: M3 = [ex * (1 + w), 0, 0, 0, ex * (1 + w * 0.15), 0, 0, 0, ex * (1 - w)];
  return mul(presetOf(c.preset).m, base);
}

export const contrastFactor = (v: number) => 1 + v / 100;
export const brightnessOffset = (v: number) => (v / 100) * 0.25;
export const saturationFactor = (v: number) => 1 + v / 100;

/** Luminance-preserving hue rotation. */
function hueMatrix(deg: number): M3 {
  const a = (deg * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  return [
    0.213 + cos * 0.787 - sin * 0.213, 0.715 - cos * 0.715 - sin * 0.715, 0.072 - cos * 0.072 + sin * 0.928,
    0.213 - cos * 0.213 + sin * 0.143, 0.715 + cos * 0.285 + sin * 0.14, 0.072 - cos * 0.072 - sin * 0.283,
    0.213 - cos * 0.213 - sin * 0.787, 0.715 - cos * 0.715 + sin * 0.715, 0.072 + cos * 0.928 + sin * 0.072,
  ];
}

/** Apply colour adjustments to RGBA pixels in place. */
export function applyColor(px: Uint8ClampedArray, c: ColorAdjust, allowOffsets = true): void {
  const preset = presetOf(c.preset);
  const m = linearMatrix(allowOffsets || preset.video ? c : { ...c, preset: 'none' });
  const off = allowOffsets ? preset.offset ?? [0, 0, 0] : [0, 0, 0];
  const k = contrastFactor(c.contrast);
  const br = brightnessOffset(c.brightness);
  const s = saturationFactor(c.saturation);
  const hm = c.hue ? hueMatrix(c.hue) : null;
  // Per-channel lookup for the luma curve would not capture the cross terms, so compute per pixel.
  for (let i = 0; i < px.length; i += 4) {
    let r = px[i] / 255;
    let g = px[i + 1] / 255;
    let b = px[i + 2] / 255;
    let r1 = m[0] * r + m[1] * g + m[2] * b;
    let g1 = m[3] * r + m[4] * g + m[5] * b;
    let b1 = m[6] * r + m[7] * g + m[8] * b;
    r1 = r1 < 0 ? 0 : r1 > 1 ? 1 : r1;
    g1 = g1 < 0 ? 0 : g1 > 1 ? 1 : g1;
    b1 = b1 < 0 ? 0 : b1 > 1 ? 1 : b1;
    const y = 0.299 * r1 + 0.587 * g1 + 0.114 * b1;
    const y2 = (y - 0.5) * k + 0.5 + br;
    let dr = r1 - y;
    let dg = g1 - y;
    let db = b1 - y;
    if (hm) {
      const nr = hm[0] * dr + hm[1] * dg + hm[2] * db;
      const ng = hm[3] * dr + hm[4] * dg + hm[5] * db;
      const nb = hm[6] * dr + hm[7] * dg + hm[8] * db;
      dr = nr;
      dg = ng;
      db = nb;
    }
    r = y2 + s * dr + off[0];
    g = y2 + s * dg + off[1];
    b = y2 + s * db + off[2];
    px[i] = r * 255;
    px[i + 1] = g * 255;
    px[i + 2] = b * 255;
  }
}

/** ffmpeg filters (video) equivalent to applyColor without offsets. */
export function colorFilters(c: ColorAdjust): string[] {
  const f: string[] = [];
  const m = linearMatrix(presetOf(c.preset).video ? c : { ...c, preset: 'none' });
  const isIdentity = m.every((v, i) => Math.abs(v - I[i]) < 1e-4);
  if (!isIdentity) {
    const n = (v: number) => v.toFixed(4);
    f.push(`colorchannelmixer=rr=${n(m[0])}:rg=${n(m[1])}:rb=${n(m[2])}:gr=${n(m[3])}:gg=${n(m[4])}:gb=${n(m[5])}:br=${n(m[6])}:bg=${n(m[7])}:bb=${n(m[8])}`);
  }
  if (c.contrast || c.brightness || c.saturation) {
    f.push(`eq=contrast=${contrastFactor(c.contrast).toFixed(3)}:brightness=${brightnessOffset(c.brightness).toFixed(3)}:saturation=${saturationFactor(c.saturation).toFixed(3)}`);
  }
  if (c.hue) f.push(`hue=h=${c.hue}`);
  return f;
}
