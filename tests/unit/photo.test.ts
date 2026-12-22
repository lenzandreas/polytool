// The hidden.* photos were written with ExifTool: an "iPhone 15" picture by
// "Erika Muster" (serial SN12345), taken in Munich, with EXIF and XMP; the JPEG
// also has IPTC, a comment and a preview, and "motion" a video clip at its end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanPhoto, hasAny, hasLocation, photoParts, readPhoto } from '../../src/engines/photo-meta.ts';
import { putParts, takeParts } from '../../src/engines/photo-keep.ts';

const load = (name: string) => new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));
const latin = (b: Uint8Array) => Buffer.from(b).toString('latin1');
const PHOTOS = [['hidden.jpg', 'jpg'], ['hidden-motion.jpg', 'jpg'], ['hidden.png', 'png'], ['hidden.webp', 'webp'], ['hidden.heic', 'heic'], ['hidden.avif', 'avif']] as const;
/** Everything that would give the person, the place or the device away. */
const SECRETS = /Erika|Muster|SN12345|iPhone|Test Lens|2024:03:14|2024-03-14|Garden|M\xc3\xbcnchen|Munich|48\.13|48,8/;

test('shows what a photo reveals', () => {
  for (const [name, format] of PHOTOS) {
    const i = readPhoto(load(name), format);
    assert.ok(Math.abs(i.location!.lat - 48.1374) < 1e-4 && Math.abs(i.location!.lon + 11.5755) < 1e-4, name);
    assert.equal(i.date, '2024:03:14 10:22:33', name);
    assert.equal(i.camera, 'Apple iPhone 15, Test Lens', name);
    assert.equal(i.serial, 'SN12345', name);
    assert.equal(i.author, 'Erika Muster', name);
    assert.equal(!!i.clip, name === 'hidden-motion.jpg', name);
  }
});

test('removes everything, keeping the rotation', () => {
  for (const [name, format] of PHOTOS) {
    const before = load(name);
    assert.match(latin(before), SECRETS, name);
    const out = cleanPhoto(before, format, 'all');
    assert.doesNotMatch(latin(out), SECRETS, name);
    assert.ok(!hasAny(readPhoto(out, format)), name);
    assert.deepEqual(before, load(name), 'the original is not touched');
    // Turned photos would lie on their side without this.
    if (format === 'jpg' || format === 'png' || format === 'webp') assert.equal(photoParts(out, format).parts.exif![19], 6, name);
  }
});

test('removes only the location', () => {
  for (const [name, format] of PHOTOS) {
    const out = cleanPhoto(load(name), format, 'location');
    const i = readPhoto(out, format);
    assert.ok(!hasLocation(i), name);
    assert.doesNotMatch(latin(out), /M\xc3\xbcnchen|Munich|48\.13|48,8/, name);
    assert.deepEqual([i.date, i.author, i.serial], ['2024:03:14 10:22:33', 'Erika Muster', 'SN12345'], name);
  }
});

test('coordinates of drones and in XMP only are found and removed', () => {
  const plain = cleanPhoto(load('hidden.png'), 'png', 'all');
  for (const xmp of ['<r drone-dji:GpsLatitude="48.1" x="1"/>', '<exif:GPSLatitude>48,8.2N</exif:GPSLatitude>', '<Iptc4xmpExt:LocationCreated><a>Home</a></Iptc4xmpExt:LocationCreated>']) {
    const b = putParts(plain, 'png', { xmp: new TextEncoder().encode(xmp) }, 96, 64).bytes;
    assert.ok(hasLocation(readPhoto(b, 'png')), xmp);
    assert.doesNotMatch(latin(cleanPhoto(b, 'png', 'location')), /48|Home/, xmp);
  }
});

test('damaged photos are refused, not handed out half cleaned', () => {
  for (const [name, format] of PHOTOS) assert.throws(() => cleanPhoto(load(name).slice(0, 700), format, 'all'), name);
});

test('hidden data moves into a converted photo', () => {
  const targets = { jpg: cleanPhoto(load('hidden.jpg'), 'jpg', 'all'), png: cleanPhoto(load('hidden.png'), 'png', 'all'), webp: cleanPhoto(load('hidden.webp'), 'webp', 'all') };
  for (const [name, format] of PHOTOS) {
    const parts = takeParts(load(name), format)!;
    for (const [to, image] of Object.entries(targets)) {
      const { bytes, complete } = putParts(image, to, parts, 50, 40);
      const i = readPhoto(bytes, to);
      assert.ok(complete);
      assert.equal(i.date, '2024:03:14 10:22:33', `${name} → ${to}`);
      assert.ok(hasLocation(i), `${name} → ${to}`);
      assert.ok(!i.preview, 'an old preview could show what was cut off');
    }
  }
  assert.equal(takeParts(targets.jpg, 'jpg'), undefined);
});
