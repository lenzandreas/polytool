// Browser tests of filling in and signing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import type { Page } from 'playwright';
import { makeForm, makeSample } from '../fixtures/make.ts';
import { grayPage, open, pdfText, runAndSave, upload } from './harness.ts';

const form = await makeForm();
async function ready(page: Page, n = 0): Promise<void> {
  const stage = page.locator('.fill-pages .page-stage').nth(n);
  await stage.scrollIntoViewIfNeeded(); // pages load when they come into view
  await stage.and(page.locator('[data-ready]')).waitFor({ timeout: 10_000 });
}
const tool = (page: Page, name: string) => page.locator('.fill-tools').getByRole('button', { name, exact: true });

/** Clicks a page at a position given as fractions of its size. */
async function clickPage(page: Page, n: number, fx: number, fy: number): Promise<void> {
  const layer = page.locator('.fill-layer').nth(n);
  await layer.scrollIntoViewIfNeeded();
  const box = (await layer.boundingBox())!;
  await page.evaluate(([y]) => window.scrollBy(0, y - 400), [box.y + fy * box.height]);
  const now = (await layer.boundingBox())!;
  await page.mouse.click(now.x + fx * now.width, now.y + fy * now.height);
}

async function draw(page: Page): Promise<void> {
  const pad = (await page.locator('.sign-pad').boundingBox())!;
  await page.mouse.move(pad.x + 100, pad.y + 60);
  await page.mouse.down();
  for (let i = 0; i <= 20; i++) await page.mouse.move(pad.x + 100 + i * 15, pad.y + 100 + 50 * Math.sin(i));
  await page.mouse.up();
}

test('form fields are filled in for real', async () => {
  const page = await open('fill');
  await upload(page, [{ name: 'antrag.pdf', data: form }]);
  await ready(page);
  await page.getByLabel('Name', { exact: true }).fill('Jörg Weißhaupt');
  await page.getByLabel('Ort', { exact: true }).fill('Łódź');
  await page.getByLabel('Bemerkung').fill('Erste Zeile\nZweite Zeile');
  assert.equal(await page.getByLabel('Kundennummer').count(), 0, 'read-only fields cannot be typed into');
  await page.getByLabel('AGB: ').check();
  await page.getByLabel('Zahlung: Rechnung').check();
  await page.getByLabel('Zahlung: Lastschrift').check();
  await page.getByLabel('Land').selectOption('Österreich');
  const out = await runAndSave(page, 'Create PDF');

  const f = (await PDFDocument.load(out)).getForm();
  assert.equal(f.getTextField('Name').getText(), 'Jörg Weißhaupt');
  assert.equal(f.getTextField('Ort').getText(), 'Łódź');
  assert.equal(f.getTextField('Kundennummer').getText(), '4711');
  assert.equal(f.getCheckBox('AGB').isChecked(), true);
  assert.equal(f.getRadioGroup('Zahlung').getSelected(), 'Lastschrift');
  assert.deepEqual(f.getDropdown('Land').getSelected(), ['Österreich']);
  // Not only stored, but also visible to readers that just show the page.
  const text = pdfText(out, 1);
  for (const part of ['Jörg Weißhaupt', 'Łódź', 'Erste Zeile', 'Zweite Zeile', 'Österreich']) assert.ok(text.includes(part), part);
  await page.close();
});

test('text, ticks and the date go where they are clicked, also on a turned page', async () => {
  const page = await open('fill');
  await upload(page, [{ name: 'a.pdf', data: await makeSample() }]);
  await ready(page, 1);
  await clickPage(page, 1, 0.5, 0.5);
  await page.keyboard.type('Hello there');
  await tool(page, 'Tick').click();
  await clickPage(page, 1, 0.25, 0.75);
  await ready(page, 3);
  await tool(page, 'Text').click();
  await clickPage(page, 3, 0.4, 0.6);
  await page.keyboard.type('Upright');
  await tool(page, 'Date').click();
  await clickPage(page, 3, 0.4, 0.8);
  // An empty text that was clicked by mistake leaves nothing behind.
  await tool(page, 'Text').click();
  await clickPage(page, 3, 0.7, 0.2);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.placed').count(), 4);
  const out = await runAndSave(page, 'Create PDF');
  assert.match(pdfText(out, 2), /Hello there/);
  assert.match(pdfText(out, 4), /Upright[\s\S]*\d\d\/\d\d\/20\d\d/);
  // The lowest point of the tick, a little left of and below its middle.
  const second = grayPage(out, 2);
  let dark = 255;
  for (let dx = -0.01; dx <= 0.01; dx += 0.002) for (let dy = -0.01; dy <= 0.01; dy += 0.002) dark = Math.min(dark, second(0.25 + dx, 0.75 + dy));
  assert.ok(dark < 120, `tick is visible (${dark})`);
  await page.close();
});

test('a drawn signature fits into the signature field and is not kept', async () => {
  const page = await open('fill');
  await upload(page, [{ name: 'antrag.pdf', data: form }]);
  await ready(page);
  await page.getByRole('button', { name: 'Sign here' }).click();
  assert.equal(await page.getByRole('button', { name: 'Use signature' }).isDisabled(), true);
  await draw(page);
  await page.getByRole('button', { name: 'Use signature' }).click();
  const placed = page.locator('.placed-image');
  await placed.waitFor();
  const [field, sign] = [(await page.locator('.sign-here').boundingBox())!, (await placed.boundingBox())!];
  assert.ok(sign.x >= field.x - 1 && sign.y >= field.y - 1 && sign.x + sign.width <= field.x + field.width + 1 && sign.y + sign.height <= field.y + field.height + 1);

  // The same signature can be used again for this file, and moved with the keyboard.
  await tool(page, 'Same signature again').click();
  assert.equal(await placed.count(), 2);
  const before = (await placed.nth(1).boundingBox())!;
  await placed.nth(1).focus();
  await page.keyboard.press('Shift+ArrowDown');
  assert.ok((await placed.nth(1).boundingBox())!.y > before.y + 5);
  await page.keyboard.press('Delete');
  assert.equal(await placed.count(), 1);

  const out = await runAndSave(page, 'Create PDF');
  const first = grayPage(out, 1);
  let dark = 0;
  for (let x = 150; x < 350; x += 1.5) for (let y = 440; y < 490; y += 1.5) if (first(x / 595, 1 - y / 842) < 140) dark++;
  assert.ok(dark > 20, `signature is visible (${dark})`);

  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  assert.doesNotMatch(stored, /sign|png|data:/i);
  await page.reload();
  await upload(page, [{ name: 'antrag.pdf', data: form }]);
  await ready(page);
  await tool(page, 'Signature').click();
  await page.getByRole('heading', { name: 'Your signature' }).waitFor();
  await page.close();
});

test('a signature is taken from a photo', async () => {
  const page = await open('fill');
  await upload(page, [{ name: 'a.pdf', data: await makeSample() }]);
  await ready(page);
  const photo = await page.evaluate(async () => {
    const c = new OffscreenCanvas(1600, 900);
    const g = c.getContext('2d')!;
    const shade = g.createLinearGradient(0, 0, 1600, 900);
    shade.addColorStop(0, '#f2efe8');
    shade.addColorStop(1, '#8f8b84');
    g.fillStyle = shade;
    g.fillRect(0, 0, 1600, 900);
    g.strokeStyle = '#223';
    g.lineWidth = 9;
    g.beginPath();
    for (let i = 0; i < 60; i++) g.lineTo(400 + i * 12, 450 + 120 * Math.sin(i / 3));
    g.stroke();
    return [...new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg' })).arrayBuffer())];
  });
  await tool(page, 'Signature').click();
  await page.getByRole('button', { name: 'From a photo' }).click();
  await page.getByLabel('Choose photo').setInputFiles({ name: 's.jpg', mimeType: 'image/jpeg', buffer: Buffer.from(photo) });
  await page.locator('.sign-preview canvas').waitFor();
  await page.getByRole('button', { name: 'Use signature' }).click();
  const size = await page.locator('.placed-image img').evaluate(async (img: HTMLImageElement) => (await img.decode(), [img.naturalWidth, img.naturalHeight]));
  // 720 × 249 in the photo, which is worked on at 1400 instead of 1600 wide.
  assert.ok(Math.abs(size[0] - 630) < 25 && Math.abs(size[1] - 218) < 25, size.join(' × '));
  await runAndSave(page, 'Create PDF');
  await page.getByText('a-signed.pdf').waitFor();
  await page.close();
});

test('protected files are refused, and nothing to save is explained', async () => {
  const page = await open('fill', { ignoreErrors: true });
  await upload(page, [{ name: 'protected.pdf', data: new Uint8Array(readFileSync(new URL('../fixtures/protected.pdf', import.meta.url))) }]);
  await page.locator('input[type=password]').fill('geheim');
  await page.getByRole('button', { name: 'Open' }).click();
  await page.getByText('is password protected or encrypted').waitFor();
  await upload(page, [{ name: 'antrag.pdf', data: form }]);
  await ready(page);
  await page.getByRole('button', { name: 'Create PDF' }).click();
  await page.getByText('Nothing has been filled in yet.').waitFor();
  await page.close();
});
