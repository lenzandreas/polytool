import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument, degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { addTextLayer, type LayerWord } from '../../src/engines/pdf/textlayer.ts';

interface Item { str: string; transform: number[]; width: number }
async function items(bytes: Uint8Array, pageNo = 1): Promise<Item[]> {
  const pdf = await getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const list = (await (await pdf.getPage(pageNo)).getTextContent()).items as Item[];
  await pdf.loadingTask.destroy();
  return list.filter((i) => i.str?.trim());
}
const word = (text: string, from: [number, number], to: [number, number]): LayerWord => ({ text, from, to, size: 10 });

test('words land where they were recognised, in all four directions', async () => {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  const out = await addTextLayer(await doc.save(), [
    [word('Grüße', [100, 700], [160, 700]), word('hoch', [300, 100], [300, 150]), word('kopf', [500, 400], [450, 400]), word('runter', [50, 300], [50, 240])],
  ]);
  const found = await items(out);
  assert.deepEqual(found.map((i) => i.str.trim()), ['Grüße', 'hoch', 'kopf', 'runter']);
  assert.deepEqual(found.map((i) => i.transform.slice(4).map(Math.round)), [[100, 700], [300, 100], [500, 400], [50, 300]]);
  const direction = found.map((i) => [Math.sign(i.transform[0]), Math.sign(i.transform[1])]);
  assert.deepEqual(direction, [[1, 0], [0, 1], [-1, 0], [0, -1]]);
});

test('content that leaves its coordinates changed does not move the text', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  page.node.addContentStream(doc.context.register(doc.context.stream('0.24 0 0 -0.24 30 800 cm')));
  const [found] = await items(await addTextLayer(await doc.save(), [[word('hier', [100, 700], [130, 700])]]));
  assert.deepEqual(found.transform.slice(4).map(Math.round), [100, 700]);
});

test('other pages, properties and characters the font lacks', async () => {
  const doc = await PDFDocument.create();
  doc.setTitle('Titel');
  doc.addPage([595, 842]).setRotation(degrees(90));
  doc.addPage([595, 842]);
  const out = await addTextLayer(await doc.save(), [undefined, [word('ﬁnden → 5 €', [10, 10], [80, 10]), word('漢字', [10, 50], [30, 50])]]);
  assert.deepEqual((await items(out, 1)).length, 0);
  assert.deepEqual((await items(out, 2)).map((i) => i.str.trim().replace(/\s+/g, ' ')), ['finden 5 €']);
  const again = await PDFDocument.load(out);
  assert.equal(again.getTitle(), 'Titel');
  assert.equal(again.getPage(0).getRotation().angle, 90);
});
