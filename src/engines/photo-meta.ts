// Finds and removes hidden data in photos (EXIF, XMP, IPTC, previews, clips)
// without touching the picture itself. Nothing is decoded or compressed again.

export interface PhotoInfo {
  location?: { lat: number; lon: number };
  /** Place names written into the file, e.g. "Munich, Germany". */
  place?: string;
  /** Location data that is there but cannot be read as coordinates. */
  someLocation?: boolean;
  /** As in EXIF: "2024:03:14 10:22:33". */
  date?: string;
  camera?: string;
  serial?: string;
  author?: string;
  software?: string;
  text?: string;
  /** Smaller or further pictures inside the file. */
  preview?: boolean;
  /** The moving part of a "motion photo", often with sound. */
  clip?: boolean;
  /** Anything else that is not needed to show the picture. */
  other?: boolean;
}

export type CleanMode = 'all' | 'location';

export const PHOTO_FORMATS = ['jpg', 'png', 'webp', 'heic', 'avif'] as const;
export const isPhotoFormat = (id: string): boolean => (PHOTO_FORMATS as readonly string[]).includes(id);

export const hasLocation = (i: PhotoInfo): boolean => !!(i.location || i.place || i.someLocation);
export const hasAny = (i: PhotoInfo): boolean => Object.values(i).some((v) => v !== undefined && v !== false);

/** Thrown if hidden data would still be in the result; the file is not handed out then. */
export class NotCleanError extends Error {}

/** Lists what a photo reveals. Works on a copy, `bytes` is not changed. */
export function readPhoto(bytes: Uint8Array, format: string): PhotoInfo {
  const info: PhotoInfo = {};
  handler(format)(bytes.slice(), 'read', info);
  return info;
}

/** Returns a cleaned copy, after checking it. */
export function cleanPhoto(bytes: Uint8Array, format: string, mode: CleanMode): Uint8Array {
  const out = handler(format)(bytes.slice(), mode, {});
  const left = readPhoto(out, format);
  if (mode === 'all' ? hasAny(left) : hasLocation(left)) throw new NotCleanError();
  return out;
}

/** The blocks a photo carries its data in, to take them over into a converted photo. */
export interface PhotoParts {
  /** Starts with its byte order mark. */
  exif?: Uint8Array;
  xmp?: Uint8Array;
  /** Photoshop block, without its signature. */
  photoshop?: Uint8Array;
}

export function photoParts(bytes: Uint8Array, format: string): { parts: PhotoParts; info: PhotoInfo } {
  const [parts, info]: [PhotoParts, PhotoInfo] = [{}, {}];
  handler(format)(bytes.slice(), 'read', info, parts);
  return { parts, info };
}

/** Fills `info` when reading; otherwise returns the cleaned file. May change `b`. */
type Handler = (b: Uint8Array, mode: 'read' | CleanMode, info: PhotoInfo, parts?: PhotoParts) => Uint8Array;

function handler(format: string): Handler {
  if (format === 'jpg') return jpeg;
  if (format === 'png') return png;
  if (format === 'webp') return webp;
  if (format === 'heic' || format === 'avif') return heif;
  throw new Error(`No photo format: ${format}`);
}

// ------------------------------------------------------------------ bytes

const latin1 = new TextDecoder('latin1');
const str = (b: Uint8Array, from: number, to: number) => latin1.decode(b.subarray(from, to));
export const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
export const starts = (b: Uint8Array, at: number, s: string) => {
  for (let i = 0; i < s.length; i++) if (b[at + i] !== s.charCodeAt(i)) return false;
  return true;
};
export const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
export function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
class Damaged extends Error {
  constructor() {
    super('The file is damaged');
  }
}

// ------------------------------------------------------------------- EXIF

export interface Entry {
  at: number;
  tag: number;
  type: number;
  count: number;
  /** Where the value is, and its size. */
  value: number;
  size: number;
}
const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];

/** A TIFF structure, as EXIF uses it. `b` starts at its byte order mark. */
export class Tiff {
  readonly view: DataView;
  readonly little: boolean;
  readonly b: Uint8Array;
  constructor(b: Uint8Array) {
    this.b = b;
    this.view = viewOf(b);
    this.little = b[0] === 0x49;
  }
  static is(b: Uint8Array): boolean {
    return b.length >= 8 && (starts(b, 0, 'II*\0') || starts(b, 0, 'MM\0*'));
  }
  u16 = (at: number) => (at + 2 <= this.b.length ? this.view.getUint16(at, this.little) : 0);
  u32 = (at: number) => (at + 4 <= this.b.length ? this.view.getUint32(at, this.little) : 0);
  get first(): number {
    return this.u32(4);
  }
  entries(ifd: number): Entry[] {
    if (!ifd || ifd + 2 > this.b.length) return [];
    const out: Entry[] = [];
    const n = this.u16(ifd);
    for (let i = 0; i < n; i++) {
      const at = ifd + 2 + i * 12;
      if (at + 12 > this.b.length) break;
      const [tag, type, count] = [this.u16(at), this.u16(at + 2), this.u32(at + 4)];
      const size = (TYPE_SIZE[type] ?? 1) * count;
      out.push({ at, tag, type, count, size, value: size <= 4 ? at + 8 : this.u32(at + 8) });
    }
    return out;
  }
  next(ifd: number): number {
    return ifd ? this.u32(ifd + 2 + this.u16(ifd) * 12) : 0;
  }
  text(e: Entry | undefined): string | undefined {
    if (!e) return undefined;
    const raw = this.b.subarray(e.value, Math.min(e.value + e.size, this.b.length));
    return new TextDecoder().decode(raw).split('\0')[0].trim() || undefined;
  }
  rational(at: number): number {
    return this.u32(at) / (this.u32(at + 4) || NaN);
  }
}

function readExif(b: Uint8Array, info: PhotoInfo, parts?: PhotoParts): number {
  if (parts && Tiff.is(b)) parts.exif ??= b;
  if (!Tiff.is(b)) {
    // Left empty by an earlier cleaning, or not understood.
    if (b.some((x) => x !== 0)) info.other = true;
    return 1;
  }
  const t = new Tiff(b);
  const ifd0 = t.entries(t.first);
  const find = (list: Entry[], tag: number) => list.find((e) => e.tag === tag);
  const pointer = (tag: number) => {
    const e = find(ifd0, tag);
    return e ? t.u32(e.at + 8) : 0;
  };
  const exif = t.entries(pointer(0x8769));

  const [make, model] = [t.text(find(ifd0, 0x010f)), t.text(find(ifd0, 0x0110))];
  const lens = t.text(find(exif, 0xa434));
  const camera = model && make && !model.toLowerCase().startsWith(make.toLowerCase()) ? `${make} ${model}` : model ?? make;
  info.camera ??= [camera, lens && lens !== camera ? lens : undefined].filter(Boolean).join(', ') || undefined;
  info.date ??= t.text(find(exif, 0x9003)) ?? t.text(find(exif, 0x9004)) ?? t.text(find(ifd0, 0x0132));
  info.serial ??= t.text(find(exif, 0xa431)) ?? t.text(find(exif, 0xa435));
  info.author ??= [t.text(find(ifd0, 0x013b)), t.text(find(exif, 0xa430)), t.text(find(ifd0, 0x8298))].filter((x, i, l) => x && l.indexOf(x) === i).join(', ') || undefined;
  info.software ??= t.text(find(ifd0, 0x0131));
  info.text ??= t.text(find(ifd0, 0x010e));

  const gps = t.entries(pointer(0x8825));
  const degrees = (tag: number, ref: number, negative: string) => {
    const e = find(gps, tag);
    if (!e || e.count < 3 || e.type !== 5) return NaN;
    const value = t.rational(e.value) + (t.rational(e.value + 8) || 0) / 60 + (t.rational(e.value + 16) || 0) / 3600;
    return t.text(find(gps, ref))?.toUpperCase() === negative ? -value : value;
  };
  const [lat, lon] = [degrees(2, 1, 'S'), degrees(4, 3, 'W')];
  if (Number.isFinite(lat) && Number.isFinite(lon)) info.location ??= { lat, lon };
  // The version tag alone says nothing about a place.
  else if (gps.some((e) => e.tag !== 0)) info.someLocation = true;

  if (t.next(t.first)) info.preview = true;
  const orientation = find(ifd0, 0x0112);
  const angle = orientation ? t.u16(orientation.at + 8) : 1;
  // Whatever else there is, unless it is just the orientation we write ourselves.
  if (exif.length > 0 || ifd0.some((e) => e.tag !== 0x0112)) info.other = true;
  return angle >= 1 && angle <= 8 ? angle : 1;
}

/** Wipes the GPS part of an EXIF block, keeping its size and everything else. */
function wipeGps(b: Uint8Array): void {
  if (!Tiff.is(b)) return;
  const t = new Tiff(b);
  const pointer = t.entries(t.first).find((e) => e.tag === 0x8825);
  if (!pointer) return;
  const gps = t.u32(pointer.at + 8);
  const list = t.entries(gps);
  for (const e of list) if (e.size > 4) b.fill(0, e.value, e.value + e.size);
  if (list.length) b.fill(0, gps, gps + 2 + list.length * 12 + 4);
  // Close the gap: move the entries behind it and the link to the next part.
  const n = t.u16(t.first);
  const end = t.first + 2 + n * 12 + 4;
  b.copyWithin(pointer.at, pointer.at + 12, end);
  b.fill(0, end - 12, end);
  t.view.setUint16(t.first, n - 1, t.little);
}

/** EXIF with nothing but the orientation. */
function orientationExif(angle: number): Uint8Array {
  return Uint8Array.of(0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, angle, 0, 0, 0, 0, 0, 0);
}

// ------------------------------------------------------------- XMP, IPTC

const PLACE_NAMES = '(?:exif:GPS\\w+|photoshop:(?:City|State|Country)|Iptc4xmpCore:(?:Location|CountryCode)|Iptc4xmpExt:(?:Location\\w*|City|Sublocation|ProvinceState|Country\\w*|WorldRegion)|[\\w-]+:(?:G[Pp][Ss]\\w*|Latitude|Longt?itude))';
const placeAttribute = () => new RegExp(`\\s${PLACE_NAMES}\\s*=\\s*("[^"]*"|'[^']*')`, 'g');
const placeElement = () => new RegExp(`<(${PLACE_NAMES})(?:\\s[^>]*)?(?:/>|>[\\s\\S]*?</\\1\\s*>)`, 'g');

/** What cleaning leaves where XMP cannot be cut out. */
const EMPTY_XMP = '<x:xmpmeta xmlns:x="adobe:ns:meta/"/>';

function readXmp(b: Uint8Array, info: PhotoInfo, parts?: PhotoParts): void {
  const s = new TextDecoder().decode(b);
  const content = s.replace(/\0/g, '').trim();
  if (!content || content === EMPTY_XMP) return;
  if (parts) parts.xmp ??= b;
  info.other = true;
  const value = (name: string) => {
    const m = new RegExp(`${name}\\s*=\\s*["']([^"']+)["']|<${name}[^>]*>([\\s\\S]*?)</${name}>`).exec(s);
    return (m?.[1] ?? m?.[2])?.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() || undefined;
  };
  info.place ??= [value('photoshop:City'), value('photoshop:Country')].filter(Boolean).join(', ') || undefined;
  info.author ??= value('dc:creator');
  info.date ??= value('exif:DateTimeOriginal') ?? value('photoshop:DateCreated');
  info.software ??= value('xmp:CreatorTool');
  if (placeAttribute().test(s) || placeElement().test(s)) info.someLocation = true;
}

/** Blanks place data in XMP. The size stays the same, so nothing after it moves. */
function wipeXmpPlaces(b: Uint8Array): void {
  const blank = (m: string) => ' '.repeat(m.length);
  b.set(ascii(latin1Safe(b).replace(placeElement(), blank).replace(placeAttribute(), blank)));
}
/** One character per byte (the "latin1" decoder maps some bytes to other characters). */
function latin1Safe(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
}

const IPTC_PLACES = new Set([26, 27, 90, 92, 95, 100, 101]);

/** Calls `visit` for every resource of a Photoshop block. */
export function resources(b: Uint8Array, visit: (id: number, start: number, end: number, from: number) => void): void {
  const v = viewOf(b);
  let at = 0;
  while (at + 12 <= b.length && starts(b, at, '8BIM')) {
    const name = b[at + 6] + 1;
    const start = at + 6 + name + (name % 2) + 4;
    if (start > b.length) return;
    const size = v.getUint32(start - 4);
    const next = start + size + (size % 2);
    visit(v.getUint16(at + 4), start, Math.min(start + size, b.length), at);
    at = next;
  }
}

/** Goes through the IPTC entries in a Photoshop block (without its signature). */
function iptc(b: Uint8Array, visit: (dataset: number, value: Uint8Array) => void): void {
  const v = viewOf(b);
  resources(b, (id, start, end) => {
    if (id !== 0x0404) return;
    for (let i = start; i + 5 <= end && b[i] === 0x1c; ) {
      const length = v.getUint16(i + 3);
      if (length > 0x7fff) break;
      if (b[i + 1] === 2) visit(b[i + 2], b.subarray(i + 5, Math.min(i + 5 + length, end)));
      i += 5 + length;
    }
  });
}

function readIptc(b: Uint8Array, info: PhotoInfo, parts?: PhotoParts): void {
  if (parts) parts.photoshop ??= b;
  info.other = true;
  const places: string[] = [];
  iptc(b, (dataset, value) => {
    const text = new TextDecoder().decode(value).trim();
    if (!text) return;
    if (IPTC_PLACES.has(dataset)) places.push(text);
    if (dataset === 80) info.author ??= text;
    if (dataset === 120) info.text ??= text;
  });
  if (places.length) info.place ??= places.join(', ');
}
const wipeIptcPlaces = (b: Uint8Array) => iptc(b, (dataset, value) => IPTC_PLACES.has(dataset) && value.fill(0x20));

// ------------------------------------------------------------------- JPEG

export const SIG = {
  exif: 'Exif\0\0',
  xmp: 'http://ns.adobe.com/xap/1.0/\0',
  xmpMore: 'http://ns.adobe.com/xmp/extension/\0',
  photoshop: 'Photoshop 3.0\0',
  icc: 'ICC_PROFILE\0',
  jfif: 'JFIF\0',
  adobe: 'Adobe',
};

const jpeg: Handler = (b, mode, info, parts) => {
  const keep: Uint8Array[] = [b.subarray(0, 2)];
  let orientation = 1;
  let head = 1; // where the orientation goes: after JFIF, before everything else
  let at = 2;
  const v = viewOf(b);
  for (;;) {
    if (at + 2 > b.length) {
      at = b.length; // cut off, but still a picture
      break;
    }
    if (b[at] !== 0xff) throw new Damaged();
    const marker = b[at + 1];
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (marker === 0xd9) {
      keep.push(b.subarray(at, at + 2));
      at += 2;
      break;
    }
    if (at + 4 > b.length) throw new Damaged();
    let end = at + 2 + v.getUint16(at + 2);
    if (end > b.length) throw new Damaged();
    const data = b.subarray(at + 4, end);
    const is = (sig: string) => starts(data, 0, sig);
    let needed = true;
    if (marker === 0xe1 && is(SIG.exif)) {
      const tiff = data.subarray(6);
      if (mode === 'read') readExif(tiff, info, parts);
      else if (mode === 'location') wipeGps(tiff);
      else orientation = readExif(tiff, {});
      needed = false;
    } else if (marker === 0xe1 && is(SIG.xmp)) {
      const xmp = data.subarray(SIG.xmp.length);
      if (mode === 'read') readXmp(xmp, info, parts);
      else wipeXmpPlaces(xmp);
      needed = false;
    } else if (marker === 0xe1 && is(SIG.xmpMore)) {
      // Long XMP is cut into pieces anywhere, so its parts cannot be told apart.
      const more = data.subarray(SIG.xmpMore.length + 40);
      if (mode === 'read') {
        if (more.some((x) => x !== 0x20)) info.other = true;
        if (/GPS|Latitude|Location/.test(str(more, 0, more.length))) info.someLocation = true;
      } else more.fill(0x20);
      needed = false;
    } else if (marker === 0xed && is(SIG.photoshop)) {
      const block = data.subarray(SIG.photoshop.length);
      if (mode === 'read') readIptc(block, info, parts);
      else wipeIptcPlaces(block);
      needed = false;
    } else if (marker === 0xfe || (marker >= 0xe0 && marker <= 0xef)) {
      needed = (marker === 0xe0 && is(SIG.jfif)) || (marker === 0xe2 && is(SIG.icc)) || (marker === 0xee && is(SIG.adobe));
      if (!needed) info.other = true;
    }
    if (marker === 0xda) {
      // The picture data itself, up to the next real marker.
      while (end < b.length && !(b[end] === 0xff && end + 1 < b.length && b[end + 1] !== 0 && b[end + 1] !== 0xff && !(b[end + 1] >= 0xd0 && b[end + 1] <= 0xd7))) end++;
    }
    if (needed || mode === 'location') keep.push(b.subarray(at, end));
    if (marker === 0xe0 && needed) head = keep.length;
    at = end;
  }

  // Behind the picture: previews, HDR data or the clip of a motion photo.
  const rest = b.subarray(at);
  if (mode === 'read' && rest.some((x) => x !== 0)) {
    const s = latin1Safe(rest);
    if (/ftyp(isom|mp4|qt|avc|iso)/.test(s)) info.clip = true;
    if (s.includes('\xff\xd8\xff')) info.preview = true;
    if (!info.clip && !info.preview) info.other = true;
    if (CLIP_PLACE.test(s)) info.someLocation = true;
    for (const exif of exifBlocks(rest, s)) {
      const inner: PhotoInfo = {};
      readExif(exif, inner);
      if (hasLocation(inner)) info.someLocation = true;
    }
    if (placeAttribute().test(s) || placeElement().test(s)) info.someLocation = true;
  }
  if (mode === 'location') {
    for (const exif of exifBlocks(rest, latin1Safe(rest))) wipeGps(exif);
    wipeXmpPlaces(rest);
    wipeClipPlace(rest);
    keep.push(rest);
  }
  if (mode === 'all' && orientation > 1) {
    const exif = join([ascii(SIG.exif), orientationExif(orientation)]);
    keep.splice(head, 0, Uint8Array.of(0xff, 0xe1, 0, exif.length + 2), exif);
  }
  return mode === 'read' ? b : join(keep);
};

/** Coordinates as phones write them into videos, e.g. "+48.1374+011.5755/"; zeros are what wiping leaves. */
const CLIP_PLACE = /[+-](?!00\.0+[+-]000\.0+)\d{2}\.\d{2,}[+-]\d{3}\.\d{2,}/;
function wipeClipPlace(b: Uint8Array): void {
  b.set(ascii(latin1Safe(b).replace(new RegExp(CLIP_PLACE, 'g'), (m) => m.replace(/\d/g, '0'))));
}

function exifBlocks(b: Uint8Array, s: string): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (let i = s.indexOf(SIG.exif); i >= 0; i = s.indexOf(SIG.exif, i + 6)) if (Tiff.is(b.subarray(i + 6))) out.push(b.subarray(i + 6));
  return out;
}

// -------------------------------------------------------------------- PNG

const PNG_NEEDED = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'cICP', 'mDCV', 'cLLI', 'mDCv', 'cLLi', 'sBIT', 'bKGD', 'hIST', 'pHYs', 'acTL', 'fcTL', 'fdAT']);

const png: Handler = (b, mode, info, parts) => {
  const keep = [b.subarray(0, 8)];
  const v = viewOf(b);
  let at = 8;
  let orientation = 1;
  while (at + 12 <= b.length) {
    const size = v.getUint32(at);
    const end = at + 12 + size;
    if (end > b.length) throw new Damaged();
    const type = str(b, at + 4, at + 8);
    const data = b.subarray(at + 8, at + 8 + size);
    let needed = PNG_NEEDED.has(type);
    if (type === 'eXIf') {
      if (mode === 'read') readExif(data, info, parts);
      else if (mode === 'location') wipeGps(data);
      else orientation = readExif(data, {});
    } else if (type === 'iTXt' && starts(data, 0, 'XML:com.adobe.xmp\0\0')) {
      if (mode === 'read') readXmp(data.subarray(22), info, parts);
      else wipeXmpPlaces(data.subarray(22));
    } else if (!needed && mode === 'read') {
      info.other = true;
      // EXIF or XMP that another program packed into a text entry.
      if (rawProfile(type, data)) info.someLocation = true;
      if (type === 'tEXt' || type === 'iTXt') {
        const key = str(data, 0, data.indexOf(0));
        const text = new TextDecoder().decode(data.subarray(key.length + 1)).replace(/\0/g, '').trim();
        if (key === 'Author') info.author ??= text;
        if (key === 'Software') info.software ??= text;
        if (key === 'Description' || key === 'Comment' || key === 'Title') info.text ??= text.slice(0, 200);
      }
    }
    if (mode === 'location' && !needed) {
      needed = !rawProfile(type, data);
      v.setUint32(end - 4, crc32(b.subarray(at + 4, end - 4)));
    }
    if (mode === 'all' && type === 'IDAT' && orientation > 1) {
      keep.push(pngChunk('eXIf', orientationExif(orientation)));
      orientation = 1;
    }
    if (needed) keep.push(b.subarray(at, end));
    at = end;
    if (type === 'IEND') break;
  }
  if (mode === 'read' && at < b.length) info.other = true;
  return mode === 'read' ? b : join(keep);
};

/** Packed metadata whose content cannot be edited in place; it may hold a location. */
const rawProfile = (type: string, data: Uint8Array) =>
  /^[tzi]TXt$/i.test(type) && /^(Raw profile type (exif|xmp|iptc|APP1|8bim)|XML:com\.adobe\.xmp)/i.test(str(data, 0, 40)) && !starts(data, 0, 'XML:com.adobe.xmp\0\0');

export function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const v = viewOf(out);
  v.setUint32(0, data.length);
  out.set(ascii(type), 4);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ------------------------------------------------------------------- WebP

const WEBP_NEEDED = new Set(['VP8X', 'VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);

const webp: Handler = (b, mode, info, parts) => {
  const v = viewOf(b);
  const keep: Uint8Array[] = [];
  let features: Uint8Array | undefined;
  let orientation = 1;
  let at = 12;
  while (at + 8 <= b.length) {
    const type = str(b, at, at + 4);
    const size = v.getUint32(at + 4, true);
    if (at + 8 + size > b.length) throw new Damaged();
    const end = Math.min(at + 8 + size + (size % 2), b.length);
    const data = b.subarray(at + 8, at + 8 + size);
    if (type === 'VP8X') features = data;
    if (type === 'EXIF') {
      const tiff = starts(data, 0, SIG.exif) ? data.subarray(6) : data;
      if (mode === 'read') readExif(tiff, info, parts);
      else if (mode === 'location') wipeGps(tiff);
      else orientation = readExif(tiff, {});
    } else if (type === 'XMP ') {
      if (mode === 'read') readXmp(data, info, parts);
      else wipeXmpPlaces(data);
    } else if (!WEBP_NEEDED.has(type)) info.other = true;
    if (mode === 'location' || WEBP_NEEDED.has(type)) keep.push(b.subarray(at, end));
    at = end;
  }
  if (mode === 'read') return b;
  if (mode === 'all' && features) {
    features[0] &= ~0x0c; // no EXIF, no XMP
    if (orientation > 1) {
      features[0] |= 0x08;
      const exif = orientationExif(orientation);
      keep.push(ascii('EXIF'), Uint8Array.of(exif.length, 0, 0, 0), exif);
    }
  }
  const out = join([b.slice(0, 12), ...keep]);
  viewOf(out).setUint32(4, out.length - 8, true);
  return out;
};

// ------------------------------------------------------------- HEIC, AVIF

interface Box {
  type: string;
  start: number;
  /** Where the content begins. */
  body: number;
  end: number;
}
function boxes(b: Uint8Array, from: number, to: number): Box[] {
  const v = viewOf(b);
  const out: Box[] = [];
  let at = from;
  while (at + 8 <= to) {
    let size = v.getUint32(at);
    let body = at + 8;
    if (size === 1) {
      if (at + 16 > to) throw new Damaged();
      size = Number(v.getBigUint64(at + 8));
      body = at + 16;
    } else if (size === 0) size = to - at;
    if (size < body - at || at + size > to) throw new Damaged();
    out.push({ type: str(b, at + 4, at + 8), start: at, body, end: at + size });
    at += size;
  }
  return out;
}

/**
 * These files list their parts with fixed positions. So the hidden parts are
 * overwritten where they are, which cannot disturb the picture. The rotation
 * of the picture is not in the EXIF data here.
 */
const heif: Handler = (b, mode, info, parts) => {
  const top = boxes(b, 0, b.length);
  for (const meta of top.filter((x) => x.type === 'meta')) {
    for (const part of hiddenItems(b, meta)) {
      if (part.kind === 'exif') {
        // Starts with the distance to the TIFF structure.
        const bytes = part.read();
        const tiff = bytes.length > 4 ? bytes.subarray(4 + viewOf(bytes).getUint32(0)) : bytes;
        if (mode === 'read') readExif(tiff, info, parts);
        else {
          if (mode === 'location') wipeGps(tiff);
          else {
            bytes.fill(0);
            const empty = Uint8Array.of(0, 0, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8);
            if (bytes.length >= empty.length + 6) bytes.set(empty);
          }
          part.write(bytes);
        }
      } else {
        const bytes = part.read();
        if (mode === 'read') readXmp(bytes, info, parts);
        else {
          if (mode === 'location') wipeXmpPlaces(bytes);
          else {
            bytes.fill(0x20);
            if (bytes.length >= EMPTY_XMP.length) bytes.set(ascii(EMPTY_XMP));
          }
          part.write(bytes);
        }
      }
    }
  }
  // Phones add the clip of a motion photo and their own data as extra boxes.
  const known = new Set(['ftyp', 'meta', 'mdat', 'moov', 'free', 'skip', 'styp', 'sidx', 'moof', 'mfra', 'pdin', 'idat']);
  let length = b.length;
  for (const box of top.reverse()) {
    if (box.type === 'moov') {
      const movie = b.subarray(box.body, box.end);
      if (mode !== 'read') wipeClipPlace(movie);
      else if (CLIP_PLACE.test(latin1Safe(movie))) info.someLocation = true;
    }
    if (known.has(box.type)) continue;
    if (mode === 'read') {
      if (box.type === 'mpvd') info.clip = true;
      else info.other = true;
      if (CLIP_PLACE.test(latin1Safe(b.subarray(box.body, box.end)))) info.someLocation = true;
    } else if (mode === 'location') wipeClipPlace(b.subarray(box.body, box.end));
    else if (box.end === length) length = box.start;
    else {
      b.set(ascii('free'), box.start + 4);
      b.fill(0, box.body, box.end);
    }
  }
  return b.subarray(0, length);
};

interface HiddenItem {
  kind: 'exif' | 'xmp';
  read: () => Uint8Array;
  write: (bytes: Uint8Array) => void;
}

function hiddenItems(b: Uint8Array, meta: Box): HiddenItem[] {
  const v = viewOf(b);
  const inside = boxes(b, meta.body + 4, meta.end);
  const box = (type: string) => inside.find((x) => x.type === type);
  const [iinf, iloc, idat] = [box('iinf'), box('iloc'), box('idat')];
  if (!iinf || !iloc) return [];

  const kinds = new Map<number, HiddenItem['kind']>();
  const listStart = iinf.body + 4 + (b[iinf.body] === 0 ? 2 : 4);
  for (const infe of boxes(b, listStart, iinf.end)) {
    const version = b[infe.body];
    if (version < 2) continue;
    const wide = version === 3;
    const id = wide ? v.getUint32(infe.body + 4) : v.getUint16(infe.body + 4);
    const typeAt = infe.body + (wide ? 10 : 8);
    const type = str(b, typeAt, typeAt + 4);
    if (type === 'Exif') kinds.set(id, 'exif');
    if (type === 'mime' && /rdf\+xml/.test(str(b, typeAt + 4, infe.end))) kinds.set(id, 'xmp');
  }

  const out: HiddenItem[] = [];
  const version = b[iloc.body];
  let at = iloc.body + 4;
  const number = (size: number): number => {
    let n = 0;
    for (let i = 0; i < size; i++) n = n * 256 + b[at++];
    return n;
  };
  const sizes = number(2);
  const [offsetSize, lengthSize, baseSize, indexSize] = [sizes >> 12, (sizes >> 8) & 15, (sizes >> 4) & 15, version > 0 ? sizes & 15 : 0];
  const count = number(version < 2 ? 2 : 4);
  for (let i = 0; i < count; i++) {
    const id = number(version < 2 ? 2 : 4);
    const method = version > 0 ? number(2) & 15 : 0;
    number(2);
    const base = number(baseSize);
    const extents = Array.from({ length: number(2) }, () => {
      number(indexSize);
      return { offset: number(offsetSize), length: number(lengthSize) };
    });
    const kind = kinds.get(id);
    if (!kind) continue;
    if (method > 1 || (method === 1 && !idat)) throw new Damaged();
    const shift = base + (method === 1 ? idat!.body : 0);
    const parts = extents.map((e) => {
      const start = shift + e.offset;
      const end = e.length ? start + e.length : b.length;
      if (end > b.length) throw new Damaged();
      return b.subarray(start, end);
    });
    out.push({
      kind,
      read: () => join(parts),
      write: (bytes) => {
        let from = 0;
        for (const p of parts) {
          p.set(bytes.subarray(from, from + p.length));
          from += p.length;
        }
      },
    });
  }
  return out;
}
