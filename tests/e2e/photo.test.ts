// Browser tests of hidden photo data: removing it, keeping it when converting,
// and leaving it out of PDFs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import type { Page } from 'playwright';
import { hasAny, readPhoto } from '../../src/engines/photo-meta.ts';
import { dir, download, open, openMore, runAndSave, upload } from './harness.ts';

const load = (name: string) => new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));
const file = (name: string) => ({ name, data: load(name) });
const latin = (b: Uint8Array) => Buffer.from(b).toString('latin1');

/** Size and pixels of a picture as the browser shows it. */
const look = (page: Page, data: Uint8Array) =>
  page.evaluate(async (bytes) => {
    const img = new Image();
    img.src = URL.createObjectURL(new Blob([new Uint8Array(bytes)]));
    await img.decode();
    const c = new OffscreenCanvas(img.naturalWidth, img.naturalHeight);
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    return `${c.width}x${c.height} ${g.getImageData(0, 0, c.width, c.height).data.join()}`;
  }, [...data]);

test('photos show what they reveal and are cleaned without changing the picture', async () => {
  const page = await open('photo-data');
  const names = ['hidden.jpg', 'hidden.png', 'hidden.webp', 'hidden.avif', 'hidden.heic'];
  await upload(page, names.map(file));
  await page.getByText('48.1374° N 11.5755° W').nth(4).waitFor();
  assert.match((await page.locator('.photo').first().textContent())!, /iPhone 15.*Erika Muster/);
  const zip = unzipSync(await runAndSave(page, 'Remove hidden data'));
  assert.deepEqual(Object.keys(zip), names.map((n) => n.replace('.', '-clean.')));
  for (const n of names) {
    const [format, out] = [n.split('.')[1], zip[n.replace('.', '-clean.')]];
    assert.ok(!hasAny(readPhoto(out, format)), n);
    if (format !== 'heic') assert.ok((await look(page, out)) === (await look(page, load(n))), `${n} looks the same`);
  }

  await openMore(page);
  await page.getByLabel('What to remove').selectOption('location');
  const only = unzipSync(await runAndSave(page, 'Remove location'));
  const info = readPhoto(only['hidden-clean.jpg'], 'jpg');
  assert.equal(info.location, undefined);
  assert.equal(info.date, '2024:03:14 10:22:33');
  await page.close();
});

test('photos without hidden data need nothing, damaged ones are left out', async () => {
  const page = await open('photo-data', { ignoreErrors: true });
  const { cleanPhoto } = await import('../../src/engines/photo-meta.ts');
  await upload(page, [{ name: 'plain.jpg', data: cleanPhoto(load('hidden.jpg'), 'jpg', 'all') }]);
  await page.getByText('There is no hidden data in here.').waitFor();
  assert.ok(await page.getByRole('button', { name: 'Remove hidden data' }).isDisabled());
  await upload(page, [{ name: 'broken.jpg', data: load('hidden.jpg').slice(0, 700) }]);
  await page.getByText('cannot be removed safely').waitFor();
  await page.close();
});

/** Converts the file in the list and returns the result. */
async function convert(page: Page, to: string): Promise<Uint8Array> {
  await page.locator('select.target').selectOption(to);
  await page.locator('.actions .primary').click();
  await page.locator('.file[data-status=done]').waitFor();
  return (await download(page, () => page.locator('.file .action button').click())).data;
}

test('converting keeps date, location and camera unless told otherwise', async () => {
  for (const source of ['hidden.jpg', 'hidden.heic', 'hidden.avif']) {
    const page = await open('convert');
    await upload(page, [file(source)]);
    for (const to of ['jpg', 'png', 'webp']) {
      const out = await convert(page, to);
      const info = readPhoto(out, to);
      assert.equal(info.date, '2024:03:14 10:22:33', `${source} → ${to}`);
      assert.ok(Math.abs(info.location!.lat - 48.1374) < 1e-4, `${source} → ${to}`);
      // Still opens, and is not turned a second time.
      if (source === 'hidden.jpg') assert.match(await look(page, out), /^64x96 /, to);
    }
    assert.equal(await page.locator('.data-lost').count(), 0);
    await convert(page, 'gif');
    assert.equal(await page.locator('.data-lost').count(), 1);
    await page.locator('select.target').selectOption('webp');
    await openMore(page);
    await page.getByLabel('Remove hidden data').check();
    assert.ok(!hasAny(readPhoto(await convert(page, 'webp'), 'webp')), source);
    await page.close();
  }
});

test('PDFs made from photos do not tell where they were taken', async () => {
  const page = await open('images');
  const { cleanPhoto } = await import('../../src/engines/photo-meta.ts');
  // Upright, so that the JPEG goes into the PDF as it is.
  const upright = load('hidden.jpg');
  const at = latin(upright).indexOf('Exif\0\0') + 6;
  const entries = Buffer.from(upright.buffer, upright.byteOffset + at);
  const big = entries[0] === 0x4d;
  const n = big ? entries.readUInt16BE(8) : entries.readUInt16LE(8);
  for (let i = 0; i < n; i++) {
    const e = 10 + i * 12;
    if ((big ? entries.readUInt16BE(e) : entries.readUInt16LE(e)) === 0x0112) big ? entries.writeUInt16BE(1, e + 8) : entries.writeUInt16LE(1, e + 8);
  }
  await upload(page, [{ name: 'a.jpg', data: upright }, file('hidden.png'), file('hidden.heic')]);
  await page.locator('.thumb').nth(2).waitFor();
  const pdf = await runAndSave(page, 'Create PDF');
  const folder = mkdtempSync(join(dir, 'pdf-'));
  writeFileSync(join(folder, 'x.pdf'), pdf);
  execFileSync('pdfimages', ['-all', join(folder, 'x.pdf'), join(folder, 'i')]);
  const pictures = readdirSync(folder).filter((f) => f.startsWith('i-'));
  assert.ok(pictures.length >= 3);
  for (const f of pictures) assert.doesNotMatch(latin(new Uint8Array(readFileSync(join(folder, f)))), /Erika|iPhone|2024:03|GPS/, f);
  // The JPEG itself was not compressed again.
  const jpegs = pictures.filter((f) => f.endsWith('.jpg')).map((f) => readFileSync(join(folder, f)));
  assert.ok(jpegs.some((j) => j.equals(cleanPhoto(upright, 'jpg', 'all'))));
  await page.close();
});
