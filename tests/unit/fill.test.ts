import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PDFDocument, PDFName, PDFString, degrees } from 'pdf-lib';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { MissingLettersError, placeOnPdf, readFormInfo, type Placed } from '../../src/engines/pdf/fill.ts';
import { extractInk, type Pixels } from '../../src/engines/ink.ts';

const font = async () => new Uint8Array(readFileSync(new URL('../../node_modules/pdfjs-dist/standard_fonts/LiberationSans-Regular.ttf', import.meta.url)));
const text = (value: string, frame: Partial<Placed['frame']> = {}, page = 0): Placed => ({ page, kind: 'text', text: value, size: 10, color: 'black', frame: { x: 100, y: 700, angle: 0, unit: 1, ...frame } });
async function read(bytes: Uint8Array): Promise<{ str: string; transform: number[] }[]> {
  const pdf = await getDocument({ data: bytes.slice(), verbosity: 0 }).promise;
  const { items } = await (await pdf.getPage(1)).getTextContent();
  await pdf.loadingTask.destroy();
  return (items as { str: string; transform: number[] }[]).filter((i) => i.str.trim());
}
async function blank(rotate = 0): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]).setRotation(degrees(rotate));
  return doc.save();
}

test('text is drawn line by line below its corner, also on turned pages', async () => {
  const upright = await read(await placeOnPdf(await blank(), [text('Eins\nZwei')], font));
  assert.deepEqual(upright.map((i) => i.str), ['Eins', 'Zwei']);
  assert.deepEqual(upright.map((i) => i.transform.slice(4).map((n) => Math.round(n * 10) / 10)), [[100, 690.5], [100, 678.5]]);
  const [turned] = await read(await placeOnPdf(await blank(90), [text('Eins', { angle: 90 })], font));
  assert.deepEqual(turned.transform.map((n) => Math.round(n * 10) / 10), [0, 10, -10, 0, 109.5, 700]);
});

test('letters beyond Western European ones are embedded, others are refused', async () => {
  const out = await read(await placeOnPdf(await blank(), [text('Łukasz Čapek 5 €')], font));
  assert.equal(out.map((i) => i.str).join(''), 'Łukasz Čapek 5 €');
  await assert.rejects(placeOnPdf(await blank(), [text('漢字')], font), MissingLettersError);
});

test('signature fields are recognised as signed or still empty', async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  assert.deepEqual(await readFormInfo(await doc.save()), { signed: false, unsigned: new Set() });
  const field = (T: string, V?: object) => doc.context.register(doc.context.obj({ FT: 'Sig', T: PDFString.of(T), ...(V ? { V: doc.context.obj(V as never) } : {}) } as never));
  doc.catalog.set(PDFName.of('AcroForm'), doc.context.obj({ Fields: [field('a')] }));
  assert.equal((await readFormInfo(await doc.save())).signed, false);
  doc.catalog.set(PDFName.of('AcroForm'), doc.context.obj({ Fields: [field('b', { Type: 'Sig' })] }));
  assert.equal((await readFormInfo(await doc.save())).signed, true);
});

/** Paper with a shadow from left to right, grain, a dark edge at the top and a stroke. */
function paper(stroke: boolean): Pixels {
  const [width, height] = [600, 300];
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let v = 230 - (x / width) * 110 + ((x * 7919 + y * 104729) % 13) - 6;
      if (y < 8) v = 40;
      if (stroke && x > 150 && x < 450 && Math.abs(y - 150 - 40 * Math.sin(x / 30)) < 3) v *= 0.35;
      data.set([v, v, v, 255], (y * width + x) * 4);
    }
  }
  return { data, width, height };
}

test('a signature is cut out of a photo with shadows', () => {
  const ink = extractInk(paper(true), [0, 0, 1])!;
  assert.ok(Math.abs(ink.width - 303) < 10 && Math.abs(ink.height - 90) < 12, `${ink.width} × ${ink.height}`);
  let [solid, clear] = [0, 0];
  for (let i = 3; i < ink.data.length; i += 4) ink.data[i] > 200 ? solid++ : ink.data[i] === 0 && clear++;
  assert.ok(solid > 1500 && clear > ink.width * ink.height * 0.8, `${solid} solid, ${clear} clear`);
  assert.deepEqual([...ink.data.slice(0, 3)], [0, 0, 255]);
});

test('empty paper gives no signature', () => {
  const blankPaper = paper(false);
  // Without the dark edge, which would be kept if there is nothing else.
  for (let i = 0; i < 600 * 8 * 4; i++) blankPaper.data[i] = 220;
  assert.equal(extractInk(blankPaper, [0, 0, 0]), null);
});
