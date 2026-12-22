// Browser tests of text recognition, on pictures of text made in the browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import type { Page } from 'playwright';
import { download, grayPage, open, pdfText, runAndSave, upload } from './harness.ts';
import { photoOfText } from '../fixtures/photo.ts';

const GERMAN = ['Sehr geehrte Frau Müller,', 'die Prüfung der Übernahme größerer', 'Beträge dauert höchstens 14 Tage.', 'Mit freundlichen Grüßen'];
const flat = (s: string) => s.replace(/\s+/g, ' ').trim();

/** A two page "scan": page 1 upright, page 2 scanned upside down on a page with its own rotation. */
async function scan(page: Page): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setTitle('Mein Scan');
  const put = async (turn: number, rotate: number) => {
    const img = await doc.embedJpg(await photoOfText(page, GERMAN, turn));
    const p = doc.addPage([img.width / 2, img.height / 2]);
    p.drawImage(img, { x: 0, y: 0, width: img.width / 2, height: img.height / 2 });
    p.setRotation(degrees(rotate));
  };
  await put(0, 0);
  await put(180, 90);
  return doc.save();
}

test('a scan becomes searchable and keeps looking the same', async () => {
  const page = await open('ocr');
  const before = await scan(page);
  await upload(page, [{ name: 'brief.pdf', data: before }]);
  await page.getByRole('button', { name: 'Recognise text' }).click();
  await page.locator('.result').waitFor({ timeout: 90_000 });
  const { name, data } = await download(page, () => page.locator('.result-actions .primary').click());
  assert.equal(name, 'brief-searchable.pdf');
  assert.equal(flat(pdfText(before, 1)), '');
  assert.equal(flat(pdfText(data, 1)), GERMAN.join(' '));
  // pdftotext lists the lines of an upside-down page from the bottom up.
  assert.equal(flat(pdfText(data, 2)), [...GERMAN].reverse().join(' '));
  const doc = await PDFDocument.load(data);
  assert.equal(doc.getTitle(), 'Mein Scan');
  assert.equal(doc.getPage(1).getRotation().angle, 90);
  // The layer is invisible: the pages look exactly as before.
  for (const n of [1, 2]) {
    const [now, then] = [grayPage(data, n), grayPage(before, n)];
    for (let x = 0.02; x < 1; x += 0.01) for (let y = 0.02; y < 1; y += 0.02) assert.equal(now(x, y), then(x, y));
  }

  // Doing it again changes nothing, because there is text now.
  await page.getByRole('button', { name: 'Continue with this result' }).click();
  await page.locator('.more summary').click();
  await page.locator('[data-tool=ocr]').click();
  await page.getByRole('button', { name: 'Recognise text' }).click();
  await page.getByText('already contains text on every page').waitFor();
  await page.close();
});

test('photos become one text file, in their order', async () => {
  const page = await open('ocr');
  await upload(page, [
    { name: 'a.jpg', data: await photoOfText(page, ['The first page of the letter']), mime: 'image/jpeg' },
    { name: 'b.jpg', data: await photoOfText(page, ['The second page is shorter']), mime: 'image/jpeg' },
  ]);
  await page.getByLabel('Language of the document').selectOption('eng');
  await page.getByLabel('Save as').selectOption('txt');
  const text = new TextDecoder().decode(await runAndSave(page, 'Recognise text'));
  assert.match(text, /The first page of the letter[\s\S]*The second page is shorter/);
  await page.close();
});

test('only pages without text are read', async () => {
  const page = await open('ocr');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  doc.addPage([595, 842]).drawText('This page was written on a computer and has real text.', { x: 50, y: 700, size: 12, font });
  const img = await doc.embedJpg(await photoOfText(page, ['Scanned appendix']));
  const p = doc.addPage([img.width / 2, img.height / 2]);
  p.drawImage(img, { x: 0, y: 0, width: img.width / 2, height: img.height / 2 });
  // A page number stamped onto the scan does not count as its text.
  p.drawText('2', { x: 10, y: 5, size: 8, font });
  await upload(page, [{ name: 'mixed.pdf', data: await doc.save() }]);
  const out = await runAndSave(page, 'Recognise text');
  assert.equal(flat(pdfText(out, 1)), 'This page was written on a computer and has real text.');
  assert.match(flat(pdfText(out, 2)), /Scanned appendix/);
  await page.close();
});

test('recognition can be cancelled and started again', async () => {
  const page = await open('ocr');
  await upload(page, [{ name: 'a.jpg', data: await photoOfText(page, ['Try this again']), mime: 'image/jpeg' }]);
  await page.getByRole('button', { name: 'Recognise text' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByText('Cancelled.').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Cancel' }).count(), 0);
  assert.match(pdfText(await runAndSave(page, 'Recognise text'), 1), /Try this again/);
  await page.close();
});

test('files that cannot be changed are refused before the work starts', async () => {
  const page = await open('ocr', { ignoreErrors: true });
  await upload(page, [{ name: 'protected.pdf', data: new Uint8Array(readFileSync(new URL('../fixtures/protected.pdf', import.meta.url))) }]);
  await page.getByRole('button', { name: 'Recognise text' }).click();
  await page.locator('input[type=password]').fill('geheim');
  await page.getByRole('button', { name: 'Open' }).click();
  await page.getByText('is password protected or encrypted').waitFor();
  await page.close();
});
