// Browser tests of the document scanner, on a drawn photo of a sheet of paper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unzipSync } from 'fflate';
import { PDFDocument } from 'pdf-lib';
import { devices, type Page } from 'playwright';
import { grayPage, open, pdfText, runAndSave, upload } from './harness.ts';
import { photoOfPaper, photoOfText } from '../fixtures/photo.ts';

const LINES = ['Sehr geehrte Frau Müller,', 'die Prüfung dauert 14 Tage.', 'Mit freundlichen Grüßen'];
const ready = (page: Page, count: number) => page.waitForFunction((n) => document.querySelectorAll('.scan-grid canvas').length === n, count);

/** Colour in the middle of an element, as it is on the screen. */
async function shown(page: Page, selector: string): Promise<number[]> {
  const png = (await page.locator(selector).first().screenshot()).toString('base64');
  return page.evaluate(async (data) => {
    const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const g = new OffscreenCanvas(img.width, img.height).getContext('2d')!;
    g.drawImage(img, 0, 0);
    return [...g.getImageData(img.width >> 1, img.height >> 1, 1, 1).data];
  }, png);
}

test('a photo becomes a straight, white, searchable A4 page', async () => {
  const page = await open('scan');
  await upload(page, [{ name: 'brief.jpg', data: await photoOfPaper(page, LINES), mime: 'image/jpeg' }]);
  await ready(page, 1);
  await page.getByLabel('Make text searchable').check();
  const out = await runAndSave(page, 'Create scan');
  const { width, height } = (await PDFDocument.load(out)).getPage(0).getSize();
  assert.ok(Math.abs(width - 595.28) < 0.1 && Math.abs(height - 841.89) < 0.1);
  assert.equal(pdfText(out, 1).replace(/\s+/g, ' ').trim(), LINES.join(' '));
  // No table at the edges, no shadow on the paper; the stamp is still there.
  const gray = grayPage(out, 1);
  for (const [x, y] of [[0.01, 0.01], [0.99, 0.01], [0.01, 0.99], [0.99, 0.99], [0.2, 0.6], [0.5, 0.6], [0.9, 0.6]]) assert.ok(gray(x, y) > 245, `${x}, ${y}: ${gray(x, y)}`);
  assert.ok(gray(0.76, 0.85) < 150);
  await page.close();
});

test('edges and look can be changed for a single page', async () => {
  const page = await open('scan');
  await upload(page, [
    { name: 'a.jpg', data: await photoOfPaper(page, LINES), mime: 'image/jpeg' },
    { name: 'b.jpg', data: await photoOfText(page, LINES), mime: 'image/jpeg' },
  ]);
  await ready(page, 2);
  assert.equal(await page.getByText('No page edges found').count(), 1);

  await page.getByRole('button', { name: /Page 1$/ }).click();
  const [r, , b] = await shown(page, '.edges-photo');
  assert.ok(r > 100 && b > 90, `the photo is visible: ${r}, ${b}`);
  // Down to the upper half of the page, with mouse and keyboard.
  for (const n of [3, 4]) {
    const corner = page.getByRole('button', { name: `Corner ${n}` });
    const box = (await corner.boundingBox())!;
    const photo = (await page.locator('.edges-photo').boundingBox())!;
    await page.mouse.move(box.x + 22, box.y + 22);
    await page.mouse.down();
    await page.mouse.move(box.x + 22, box.y + 22 - photo.height * 0.4, { steps: 3 });
    assert.ok(await page.locator('.edges-lens').isVisible());
    await page.mouse.up();
    const before = (await corner.boundingBox())!.y;
    await corner.press('Shift+ArrowUp');
    assert.ok((await corner.boundingBox())!.y < before);
  }
  await page.locator('.edges-dialog select').selectOption('bw');
  await page.getByRole('button', { name: 'Apply' }).click();
  await page.waitForFunction(() => {
    const c = document.querySelector<HTMLCanvasElement>('.scan-grid canvas')!;
    return c.width > c.height;
  });

  await page.getByLabel('Save as').selectOption('png');
  const files = unzipSync(await runAndSave(page, 'Create scan'));
  assert.deepEqual(Object.keys(files), ['a-scan.png', 'b-scan.png']);
  const size = (png: Uint8Array) => [16, 20].map((o) => new DataView(png.buffer, png.byteOffset).getUint32(o));
  const [w, h] = size(files['a-scan.png']);
  assert.ok(w > h, `${w} × ${h}`);
  assert.equal(files['a-scan.png'][24], 1, 'one bit per pixel');
  assert.deepEqual(size(files['b-scan.png']), [1100, 340]);
  assert.equal(files['b-scan.png'][24], 8);
  await page.close();
});

test('pages can be turned, reordered and removed; unreadable files are left out', async () => {
  const page = await open('scan');
  const photo = await photoOfPaper(page, LINES);
  await upload(page, [
    { name: 'a.jpg', data: photo, mime: 'image/jpeg' },
    { name: 'broken.jpg', data: photo.slice(0, 200), mime: 'image/jpeg' },
    { name: 'b.jpg', data: photo, mime: 'image/jpeg' },
    { name: 'c.jpg', data: photo, mime: 'image/jpeg' },
  ]);
  await ready(page, 3);
  await page.getByText('“broken.jpg” is not an image').waitFor();
  await page.locator('.scan-grid .thumb').nth(2).getByRole('button', { name: 'Remove' }).click();
  await page.locator('.scan-grid .thumb').nth(1).getByRole('button', { name: 'Rotate right' }).click();
  await page.waitForFunction(() => {
    const c = document.querySelectorAll<HTMLCanvasElement>('.scan-grid canvas')[1];
    return c.width > c.height;
  });
  await page.locator('.scan-grid .thumb').nth(1).getByRole('button', { name: 'Move up' }).click();
  await page.locator('.form-grid select').first().selectOption('bw');
  const out = await runAndSave(page, 'Create scan');
  const sizes = (await PDFDocument.load(out)).getPages().map((p) => p.getWidth() > p.getHeight());
  assert.deepEqual(sizes, [true, false]);
  // Black and white pages are tiny.
  assert.ok(out.length < 60_000, String(out.length));
  await page.close();
});

test('the camera button is there on phones only', async () => {
  const desktop = await open('scan');
  await desktop.getByRole('button', { name: 'Create scan' }).waitFor();
  assert.equal(await desktop.getByRole('button', { name: 'Take a photo' }).count(), 0);
  await desktop.close();
  const { defaultBrowserType: _, ...phone } = devices['Pixel 7'];
  const page = await open('scan', { ...phone });
  await page.getByRole('button', { name: 'Take a photo' }).waitFor();
  const camera = page.locator('input[capture=environment]');
  await camera.setInputFiles({ name: 'image.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(await photoOfPaper(page, LINES)) });
  await ready(page, 1);
  assert.equal(await page.getByText('No page edges found').count(), 0);
  await page.close();
});
