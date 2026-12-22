// Takes the date, place, camera and so on over into a photo that was drawn anew.
import { SIG, Tiff, ascii, hasAny, isPhotoFormat, join, photoParts, pngChunk, resources, starts, viewOf, type PhotoParts } from './photo-meta.ts';

/** Formats that hidden data can be written into. */
export const canKeep = (to: string): boolean => to === 'jpg' || to === 'png' || to === 'webp';

/** What to take over from a photo, or undefined if there is nothing. */
export function takeParts(bytes: Uint8Array, format: string): PhotoParts | undefined {
  if (!isPhotoFormat(format)) return undefined;
  const { parts, info } = photoParts(bytes, format);
  return hasAny(info) && (parts.exif || parts.xmp || parts.photoshop) ? parts : undefined;
}

/** True if a TIFF holds data about a photo. It is not taken over. */
export function tiffHasPhotoData(bytes: Uint8Array): boolean {
  if (!Tiff.is(bytes)) return false;
  const t = new Tiff(bytes);
  return t.entries(t.first).some((e) => [0x010f, 0x0110, 0x013b, 0x8769, 0x8825].includes(e.tag));
}

/**
 * Writes the data into `image`, which must be fresh from an encoder.
 * `complete` is false if something did not fit.
 */
export function putParts(image: Uint8Array, to: string, parts: PhotoParts, width: number, height: number): { bytes: Uint8Array; complete: boolean } {
  const exif = parts.exif && freshExif(parts.exif, width, height);
  const xmp = parts.xmp && freshXmp(parts.xmp);
  if (to === 'jpg') return intoJpeg(image, exif, xmp, parts.photoshop && onlyIptc(parts.photoshop));
  if (to === 'png') return { bytes: intoPng(image, exif, xmp), complete: true };
  return { bytes: intoWebp(image, exif, xmp, width, height), complete: true };
}

/** The new picture is upright, in sRGB, and may have another size or show only a part. */
function freshExif(source: Uint8Array, width: number, height: number): Uint8Array {
  let b = source.slice();
  const t = new Tiff(b);
  const set = (at: number, type: number, value: number) => (type === 3 ? t.view.setUint16(at + 8, value, t.little) : t.view.setUint32(at + 8, value, t.little));
  const ifd0 = t.entries(t.first);
  for (const e of ifd0) {
    if (e.tag === 0x0112) set(e.at, e.type, 1);
    if (e.tag === 0x0100) set(e.at, e.type, width);
    if (e.tag === 0x0101) set(e.at, e.type, height);
  }
  const exif = ifd0.find((e) => e.tag === 0x8769);
  for (const e of exif ? t.entries(t.u32(exif.at + 8)) : []) {
    if (e.tag === 0xa001) set(e.at, e.type, 1);
    if (e.tag === 0xa002) set(e.at, e.type, width);
    if (e.tag === 0xa003) set(e.at, e.type, height);
  }
  // The old preview would still show what was cut off or covered.
  const second = t.next(t.first);
  if (second) {
    const list = t.entries(second);
    const value = (tag: number) => {
      const e = list.find((x) => x.tag === tag);
      return e ? t.u32(e.at + 8) : 0;
    };
    const [start, size] = [value(0x0201), value(0x0202)];
    t.view.setUint32(t.first + 2 + ifd0.length * 12, 0, t.little);
    b.fill(0, second, Math.min(second + 2 + list.length * 12 + 4, b.length));
    if (start && size) {
      b.fill(0, start, start + size);
      if (start + size >= b.length - 1) b = b.slice(0, start);
    }
  }
  return b;
}

/** Without what describes the old file: rotation, motion photo clip, HDR layer, previews. */
function freshXmp(source: Uint8Array): Uint8Array {
  const names = '(?:tiff:Orientation|xmpNote:HasExtendedXMP|(?:GCamera|Camera|Container|GContainer|Item|hdrgm|HDRGainMap|GDepth|GImage):\\w+|xmp:Thumbnails|xmpGImg:\\w+)';
  const text = new TextDecoder()
    .decode(source)
    .replace(new RegExp(`<(${names})(?:\\s[^>]*)?(?:/>|>[\\s\\S]*?</\\1\\s*>)`, 'g'), '')
    .replace(new RegExp(`\\s${names}\\s*=\\s*("[^"]*"|'[^']*')`, 'g'), '');
  return new TextEncoder().encode(text);
}

/** Leaves out Photoshop's own preview, layers and so on. */
function onlyIptc(b: Uint8Array): Uint8Array | undefined {
  const keep: Uint8Array[] = [];
  resources(b, (id, _start, end, from) => {
    if (id === 0x0404) keep.push(b.slice(from, end), new Uint8Array((end - from) % 2));
  });
  return keep.length ? join(keep) : undefined;
}

function intoJpeg(b: Uint8Array, exif?: Uint8Array, xmp?: Uint8Array, iptc?: Uint8Array): { bytes: Uint8Array; complete: boolean } {
  const parts: Uint8Array[] = [];
  let complete = true;
  const add = (marker: number, signature: string, data: Uint8Array | undefined) => {
    if (!data) return;
    const size = 2 + signature.length + data.length;
    if (size > 0xffff) complete = false;
    else parts.push(Uint8Array.of(0xff, marker, size >> 8, size & 255), ascii(signature), data);
  };
  add(0xe1, SIG.exif, exif);
  add(0xe1, SIG.xmp, xmp);
  add(0xed, SIG.photoshop, iptc);
  // After the JFIF header, if there is one.
  const at = b[3] === 0xe0 ? 4 + viewOf(b).getUint16(4) : 2;
  return { bytes: join([b.subarray(0, at), ...parts, b.subarray(at)]), complete };
}

function intoPng(b: Uint8Array, exif?: Uint8Array, xmp?: Uint8Array): Uint8Array {
  const at = 8 + 12 + viewOf(b).getUint32(8); // behind the header chunk
  return join([
    b.subarray(0, at),
    ...(exif ? [pngChunk('eXIf', exif)] : []),
    ...(xmp ? [pngChunk('iTXt', join([ascii('XML:com.adobe.xmp\0\0\0\0\0'), xmp]))] : []),
    b.subarray(at),
  ]);
}

function intoWebp(b: Uint8Array, exif: Uint8Array | undefined, xmp: Uint8Array | undefined, width: number, height: number): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const head = new Uint8Array(8);
    head.set(ascii(type));
    viewOf(head).setUint32(4, data.length, true);
    return join([head, data, new Uint8Array(data.length % 2)]);
  };
  let features: Uint8Array;
  let rest = b.subarray(12);
  if (starts(b, 12, 'VP8X')) {
    features = b.slice(20, 30);
    rest = b.subarray(30);
  } else {
    features = new Uint8Array(10);
    // Lossless files say in their header whether they use transparency.
    if (starts(b, 12, 'VP8L') && viewOf(b).getUint32(21, true) & (1 << 28)) features[0] |= 0x10;
    const v = viewOf(features);
    v.setUint16(4, (width - 1) & 0xffff, true);
    features[6] = (width - 1) >> 16;
    v.setUint16(7, (height - 1) & 0xffff, true);
    features[9] = (height - 1) >> 16;
  }
  if (exif) features[0] |= 0x08;
  if (xmp) features[0] |= 0x04;
  const out = join([b.slice(0, 12), chunk('VP8X', features), rest, ...(exif ? [chunk('EXIF', exif)] : []), ...(xmp ? [chunk('XMP ', xmp)] : [])]);
  viewOf(out).setUint32(4, out.length - 8, true);
  return out;
}
