/**
 * Edit recipes: a non-destructive description of what to do to a file.
 * The editors produce them, the converters apply them right before encoding.
 */

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ColorAdjust {
  brightness: number; // -100..100
  contrast: number; // -100..100
  saturation: number; // -100..100
  hue: number; // -180..180 degrees
  warmth: number; // -100..100 (image only)
  exposure: number; // -100..100 (image only)
  preset: string; // id from PRESETS
}

export const defaultColor = (): ColorAdjust => ({ brightness: 0, contrast: 0, saturation: 0, hue: 0, warmth: 0, exposure: 0, preset: 'none' });

export interface Orientation {
  rotate: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
}

/* ------------------------------------------------------------ image */

export type ShapeType = 'pen' | 'highlighter' | 'line' | 'arrow' | 'rect' | 'ellipse' | 'text' | 'pixelate' | 'blur';

export interface Shape {
  type: ShapeType;
  color: string;
  /** Stroke width in pixels of the oriented full-resolution image. */
  size: number;
  /** pen/highlighter: polyline; line/arrow: two points; rect/ellipse/pixelate/blur: two corners; text: anchor. */
  points: [number, number][];
  fill?: boolean;
  text?: string;
}

export interface ImageEdit extends Orientation {
  kind: 'image';
  /** Fine rotation in degrees (-45..45). The image is zoomed so no empty corners show. */
  straighten: number;
  /** Crop in coordinates of the oriented (rotated/flipped/straightened) full-resolution image. */
  crop: Rect | null;
  color: ColorAdjust;
  blur: number; // 0..100
  sharpen: number; // 0..100
  vignette: number; // 0..100
  shapes: Shape[];
}

export const newImageEdit = (): ImageEdit => ({
  kind: 'image', rotate: 0, flipH: false, flipV: false, straighten: 0, crop: null,
  color: defaultColor(), blur: 0, sharpen: 0, vignette: 0, shapes: [],
});

/* ------------------------------------------------------------ audio */

export interface Marker {
  /** Split position in seconds of the source. The part that starts here gets this name / skip flag. */
  t: number;
  name?: string;
  skip?: boolean;
}

export interface AudioEdit {
  kind: 'audio';
  duration: number;
  trimStart: number;
  trimEnd: number;
  /** Regions removed from the audio (seconds of the source). */
  cuts: [number, number][];
  /** Split points: one output file per part. */
  markers: Marker[];
  firstPart: { name?: string; skip?: boolean };
  fadeIn: number;
  fadeOut: number;
  volume: number; // dB
  normalize: boolean;
  speed: number;
  reverse: boolean;
  channels: 'keep' | 'mono' | 'stereo';
}

export const newAudioEdit = (duration: number): AudioEdit => ({
  kind: 'audio', duration, trimStart: 0, trimEnd: duration, cuts: [], markers: [], firstPart: {},
  fadeIn: 0, fadeOut: 0, volume: 0, normalize: false, speed: 1, reverse: false, channels: 'keep',
});

export interface AudioPart {
  index: number;
  name?: string;
  /** Source ranges kept for this part, in order. */
  segments: [number, number][];
  /** Length of the part in the source timeline (before speed change). */
  length: number;
  start: number;
  end: number;
  skip: boolean;
}

/** Intervals of [a, b] that are not covered by any cut. */
export function keptRanges(a: number, b: number, cuts: [number, number][]): [number, number][] {
  const sorted = cuts.map(([x, y]) => [Math.min(x, y), Math.max(x, y)] as [number, number]).sort((p, q) => p[0] - q[0]);
  const out: [number, number][] = [];
  let pos = a;
  for (const [x, y] of sorted) {
    if (y <= pos) continue;
    if (x >= b) break;
    if (x > pos) out.push([pos, Math.min(x, b)]);
    pos = Math.max(pos, y);
    if (pos >= b) break;
  }
  if (pos < b) out.push([pos, b]);
  return out.filter(([x, y]) => y - x > 0.005);
}

/** The output files an audio edit produces (markers split the trimmed, cut audio into parts). */
export function audioParts(e: AudioEdit): AudioPart[] {
  const marks = e.markers.filter((m) => m.t > e.trimStart + 0.01 && m.t < e.trimEnd - 0.01).sort((a, b) => a.t - b.t);
  const bounds = [e.trimStart, ...marks.map((m) => m.t), e.trimEnd];
  const parts: AudioPart[] = [];
  for (let i = 0; i < bounds.length - 1; i++) {
    const meta = i === 0 ? e.firstPart : marks[i - 1];
    const segments = keptRanges(bounds[i], bounds[i + 1], e.cuts);
    const length = segments.reduce((s, [x, y]) => s + y - x, 0);
    if (length <= 0.01) continue;
    parts.push({ index: i, name: meta.name, segments, length, start: bounds[i], end: bounds[i + 1], skip: !!meta.skip });
  }
  return parts;
}

/* ------------------------------------------------------------ video */

export interface VideoEdit extends Orientation {
  kind: 'video';
  duration: number;
  /** Source dimensions (before orientation). */
  width: number;
  height: number;
  trimStart: number;
  trimEnd: number;
  /** Crop in oriented source pixels. */
  crop: Rect | null;
  color: ColorAdjust;
  speed: number;
  volume: number; // dB
  mute: boolean;
  fadeIn: number;
  fadeOut: number;
}

export const newVideoEdit = (duration: number, width: number, height: number): VideoEdit => ({
  kind: 'video', duration, width, height, trimStart: 0, trimEnd: duration, rotate: 0, flipH: false, flipV: false,
  crop: null, color: defaultColor(), speed: 1, volume: 0, mute: false, fadeIn: 0, fadeOut: 0,
});

export type EditRecipe = ImageEdit | AudioEdit | VideoEdit;

/* ------------------------------------------------------------ helpers */

export const colorIsNeutral = (c: ColorAdjust) =>
  !c.brightness && !c.contrast && !c.saturation && !c.hue && !c.warmth && !c.exposure && c.preset === 'none';

export function isNoop(e: EditRecipe): boolean {
  switch (e.kind) {
    case 'image':
      return !e.rotate && !e.flipH && !e.flipV && !e.straighten && !e.crop && colorIsNeutral(e.color) && !e.blur && !e.sharpen && !e.vignette && !e.shapes.length;
    case 'audio':
      return e.trimStart <= 0.001 && e.trimEnd >= e.duration - 0.001 && !e.cuts.length && !e.markers.length && !e.fadeIn && !e.fadeOut && !e.volume &&
        !e.normalize && e.speed === 1 && !e.reverse && e.channels === 'keep' && !e.firstPart.skip;
    case 'video':
      return e.trimStart <= 0.001 && e.trimEnd >= e.duration - 0.001 && !e.rotate && !e.flipH && !e.flipV && !e.crop && colorIsNeutral(e.color) &&
        e.speed === 1 && !e.volume && !e.mute && !e.fadeIn && !e.fadeOut;
  }
}

export const clone = <T>(x: T): T => structuredClone(x);

export function formatTime(s: number, precise = true): string {
  if (!Number.isFinite(s)) return '–';
  const neg = s < 0;
  s = Math.abs(s);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const secStr = precise ? sec.toFixed(2).padStart(5, '0') : String(Math.floor(sec)).padStart(2, '0');
  return `${neg ? '-' : ''}${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${secStr}`;
}
