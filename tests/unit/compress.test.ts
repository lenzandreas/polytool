import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream, PDFRef, decodePDFRawStream } from 'pdf-lib';
import { compressPdf, scaledSize, toRgba, unpredict, type ImageSource } from '../../src/engines/pdf/compress.ts';
import { findPlacements, multiply, tokenize } from '../../src/engines/pdf/placements.ts';
import { makeScan } from '../fixtures/make.ts';

test('matrices combine in PDF order', () => {
  // Scale by 2, then move by (10, 20).
  assert.deepEqual(multiply([2, 0, 0, 2, 0, 0], [1, 0, 0, 1, 10, 20]), [2, 0, 0, 2, 10, 20]);
});

test('the tokenizer skips strings, dictionaries and inline images', () => {
  const src = new TextEncoder().encode('(a (nested) \\) Do) Tj <</A 1>> BI /W 2 ID \x00EI\xff EI 1 0 0 1 5 5 cm /Im#30 Do');
  const toks = [...tokenize(src)].filter((t) => t.kind !== 'other');
  assert.deepEqual(toks.map((t) => ('value' in t ? t.value : '')), ['Tj', 'A', 1, 'BI', 'W', 2, 'EI', 1, 0, 0, 1, 5, 5, 'cm', 'Im0', 'Do']);
});

test('placements find the largest size, also inside form XObjects', async () => {
  const doc = await PDFDocument.load(await makeScan());
  const places = [...findPlacements(doc).values()];
  assert.equal(places.length, 1);
  assert.ok(Math.abs(places[0].width - 495) < 0.01, String(places[0].width));
  assert.ok(Math.abs(places[0].height - 495 * 1.333) < 0.01, String(places[0].height));
});

test('images are only scaled down when clearly above the target', () => {
  assert.equal(scaledSize(1200, 288, 150), 600);
  assert.equal(scaledSize(640, 288, 150), 640);
  assert.equal(scaledSize(500, 288, 150), 500);
  assert.equal(scaledSize(500, 0, 150), 500);
});

test('PNG predictor "Sub", "Up" and "Paeth" rows decode', async () => {
  const doc = await PDFDocument.create();
  const parms = doc.context.obj({ Predictor: 15, Colors: 1, Columns: 3, BitsPerComponent: 8 });
  // Row 1: Sub [10, +5, +5] -> 10 15 20; row 2: Up [+1 +1 +1] -> 11 16 21; row 3: Paeth [0 0 0] -> 11 16 21.
  const data = new Uint8Array([1, 10, 5, 5, 2, 1, 1, 1, 4, 0, 0, 0]);
  const out = unpredict(data, parms, (o) => o);
  assert.deepEqual([...out!], [10, 15, 20, 11, 16, 21, 11, 16, 21]);
});

test('indexed and 4-bit grey samples turn into RGBA', () => {
  const rgba = toRgba(new Uint8Array([0x01]), 2, 1, 1, 4, { kind: 'gray' });
  assert.deepEqual([...rgba!], [0, 0, 0, 255, 17, 17, 17, 255]);
  const pal = toRgba(new Uint8Array([0x40]), 2, 1, 1, 2, { kind: 'indexed', base: 'rgb', hival: 1, table: new Uint8Array([1, 2, 3, 4, 5, 6]) });
  assert.deepEqual([...pal!], [4, 5, 6, 255, 1, 2, 3, 255]);
});

test('compress replaces images and keeps the text layer', async () => {
  const input = await makeScan();
  const seen: [ImageSource, number, number][] = [];
  const result = await compressPdf(input, {
    dpi: 150,
    quality: 0.75,
    grayscale: false,
    encode: async (src, w, h) => {
      seen.push([src, w, h]);
      return new Uint8Array(1000).fill(7);
    },
  });
  assert.equal(result.images, 1);
  assert.equal(result.compressed, 1);
  assert.equal(seen.length, 1);
  const [src, w, h] = seen[0];
  assert.equal(src.kind, 'rgba');
  assert.equal([src.width, src.height].join('x'), '1200x1600');
  // The first pixel of the fixture: (0 + 0, 0 + 0, 120 + 0).
  if (src.kind === 'rgba') assert.deepEqual([...src.data.subarray(0, 4)], [0, 0, 120, 255]);
  // Drawn at most 495 × 660 pt: 1031 × 1375 pixels at 150 dpi.
  assert.deepEqual([w, h], [1031, 1375]);
  assert.ok(result.bytes.length < input.length / 100);

  const out = await PDFDocument.load(result.bytes);
  const images = out.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'));
  assert.equal(images.length, 1);
  const dict = (images[0][1] as PDFRawStream).dict;
  assert.equal(dict.get(PDFName.of('Filter')), PDFName.of('DCTDecode'));
  assert.equal(dict.get(PDFName.of('DecodeParms')), undefined);
  assert.equal((dict.get(PDFName.of('Width')) as PDFNumber).asNumber(), 1031);
  assert.equal(out.getPageCount(), 2);
  assert.ok(images[0][0] instanceof PDFRef);
  // Page content (with the invisible text layer) and fonts are untouched.
  const before = await PDFDocument.load(input);
  assert.deepEqual(pageContent(out, 0), pageContent(before, 0));
  assert.equal(out.getPage(0).node.Resources()?.lookup(PDFName.of('Font'), PDFDict).keys().length, 1);
});

test('an image is kept when the new version is not smaller', async () => {
  const input = await makeScan();
  const result = await compressPdf(input, { dpi: 150, quality: 0.75, grayscale: false, encode: async () => new Uint8Array(10_000_000) });
  assert.equal(result.compressed, 0);
  const out = await PDFDocument.load(result.bytes);
  const img = out.context.enumerateIndirectObjects().find(([, o]) => o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'));
  assert.equal((img![1] as PDFRawStream).dict.get(PDFName.of('Filter')), PDFName.of('FlateDecode'));
});

function pageContent(doc: PDFDocument, index: number): string {
  const contents = doc.getPage(index).node.Contents();
  const streams = contents instanceof PDFArray ? contents.asArray().map((r) => doc.context.lookup(r)) : [contents];
  return streams.map((s) => Buffer.from(decodePDFRawStream(s as PDFRawStream).decode()).toString('latin1')).join('\n');
}

test('filter arrays work and fax-coded black-and-white scans are left alone', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const fax = doc.context.register(
    doc.context.stream(new Uint8Array(5000), {
      Type: 'XObject', Subtype: 'Image', Width: 2480, Height: 3508, ColorSpace: 'DeviceGray', BitsPerComponent: 1,
      Filter: ['CCITTFaxDecode'], DecodeParms: [{ K: -1, Columns: 2480, Rows: 3508 }],
    }),
  );
  page.node.setXObject(PDFName.of('Im0'), fax);
  const result = await compressPdf(await doc.save(), { dpi: 150, quality: 0.75, grayscale: false, encode: async () => new Uint8Array(1) });
  assert.deepEqual([result.images, result.compressed, result.unsupported], [1, 0, 1]);
});
