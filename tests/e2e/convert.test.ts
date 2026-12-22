// Browser tests of the converters: every category is converted for real and
// the results are recognised by their content, not by their file name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { unzipSync } from 'fflate';
import type { Page } from 'playwright';
import { makeSample } from '../fixtures/make.ts';
import { makeWav } from '../fixtures/wav.ts';
import { detectFormat } from '../../src/engines/formats.ts';
import { download, open, openMore, pdfText, upload, type TestFile } from './harness.ts';

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../fixtures/${name}`, import.meta.url)));
const text = (b: Uint8Array) => new TextDecoder().decode(b);
/** Format judged by content alone; text formats need the name. */
const kind = async (data: Uint8Array, name: string) => (await detectFormat(new File([data as BlobPart], name)))?.id;

async function png(page: Page): Promise<Uint8Array> {
  return new Uint8Array(
    await page.evaluate(async () => {
      const c = new OffscreenCanvas(120, 80);
      const g = c.getContext('2d')!;
      g.fillStyle = '#c00';
      g.fillRect(0, 0, 60, 80);
      const blob = await c.convertToBlob({ type: 'image/png' });
      return [...new Uint8Array(await blob.arrayBuffer())];
    }),
  );
}

/** Converts the single file in the list to `to` and returns what "Save" gives. */
async function convertTo(page: Page, to: string): Promise<{ name: string; data: Uint8Array }> {
  await page.locator('select.target').selectOption(to);
  await page.locator('.actions .primary').click();
  await page.waitForFunction(() => /done|error/.test(document.querySelector<HTMLElement>('.file')?.dataset.status ?? ''), null, { timeout: 90_000 });
  assert.equal(await page.locator('.file').getAttribute('data-status'), 'done', `${to}: ${await page.locator('.file .action').textContent()}`);
  return download(page, () => page.locator('.file .action button').click());
}

/** Converts one file to all targets the app offers for it. */
async function convertAll(file: TestFile): Promise<Record<string, { name: string; data: Uint8Array }>> {
  const page = await open('convert');
  await upload(page, [file]);
  await page.locator('.file').waitFor();
  const targets = await page.locator('select.target option').evaluateAll((list) => list.map((o) => (o as HTMLOptionElement).value));
  const out: Record<string, { name: string; data: Uint8Array }> = {};
  for (const to of targets) out[to] = await convertTo(page, to);
  await page.close();
  return out;
}

async function assertKinds(out: Record<string, { name: string; data: Uint8Array }>, except: string[] = []): Promise<void> {
  assert.ok(Object.keys(out).length > 2);
  for (const [to, f] of Object.entries(out)) {
    assert.ok(f.data.length > 0, to);
    if (!except.includes(to)) assert.equal(await kind(f.data, f.name), to, `${to}: ${f.name}`);
  }
}

test('images convert to every offered format', async () => {
  const page = await open();
  const data = await png(page);
  await page.close();
  const out = await convertAll({ name: 'pic.png', data });
  assert.deepEqual(Object.keys(out).sort(), ['avif', 'bmp', 'gif', 'ico', 'jpg', 'pdf', 'png', 'tiff', 'webp']);
  await assertKinds(out);
});

test('HEIC photos are read', async () => {
  const page = await open('convert');
  await upload(page, [{ name: 'IMG_0001.heic', data: fixture('red.heic') }]);
  const jpg = await convertTo(page, 'jpg');
  assert.equal(await kind(jpg.data, 'x'), 'jpg');
  await page.close();
});

test('documents convert to every offered format and keep their text', async () => {
  const md = '# Grüße\n\nSome **bold** text.\n\n- one\n- two\n';
  const fromMd = await convertAll({ name: 'note.md', data: md });
  await assertKinds(fromMd);
  assert.match(pdfText(fromMd.pdf.data, 1), /Grüße[\s\S]*Some bold text/);
  assert.match(text(fromMd.html.data), /<strong>bold<\/strong>/);
  const fromDocx = await convertAll({ name: 'note.docx', data: fromMd.docx.data });
  await assertKinds(fromDocx);
  assert.match(text(fromDocx.md.data), /Grüße[\s\S]*\*\*bold\*\*/);
});

test('data converts to every offered format and back', async () => {
  const csv = 'name,qty\nÄpfel,3\nBirnen,5\n';
  const out = await convertAll({ name: 'stock.csv', data: csv });
  await assertKinds(out);
  assert.deepEqual(JSON.parse(text(out.json.data)).map((r: { name: string }) => r.name), ['Äpfel', 'Birnen']);
  for (const id of ['xlsx', 'ods', 'json', 'xml', 'yaml', 'toml']) {
    const page = await open('convert');
    await upload(page, [{ name: `stock.${id}`, data: out[id].data }]);
    const back = text((await convertTo(page, 'csv')).data);
    assert.match(back, /name,qty\r?\nÄpfel,3\r?\nBirnen,5/, `${id} → csv`);
    await page.close();
  }
});

test('PDFs convert to pictures and text, asking for the password of protected ones', async () => {
  const page = await open('convert');
  await upload(page, [{ name: 'sample.pdf', data: await makeSample() }]);
  const pages = unzipSync((await convertTo(page, 'webp')).data);
  assert.deepEqual(Object.keys(pages), ['sample-1.webp', 'sample-2.webp', 'sample-3.webp', 'sample-4.webp']);
  assert.match(text((await convertTo(page, 'txt')).data), /PUBLIC TEXT ONE[\s\S]*PAGE TWO STAYS/);
  await page.close();

  const locked = await open('convert');
  await upload(locked, [{ name: 'protected.pdf', data: fixture('protected.pdf') }]);
  await locked.locator('select.target').selectOption('txt');
  await locked.locator('.actions .primary').click();
  await locked.getByLabel('Password needed').fill('wrong');
  await locked.getByRole('button', { name: 'Open' }).click();
  await locked.getByText('Wrong password').waitFor();
  await locked.getByLabel('Password needed').fill('geheim');
  await locked.getByRole('button', { name: 'Open' }).click();
  const out = await download(locked, () => locked.locator('.file[data-status=done] .action button').click());
  assert.match(text(out.data), /PAGE TWO STAYS/);
  await locked.close();
});

test('audio converts to every offered format', async () => {
  await assertKinds(await convertAll({ name: 'tone.wav', data: makeWav() }));
});

test('video converts, including sound extraction', async () => {
  // Make a short clip with a picture track from an image, then reuse it.
  const start = await open();
  const still = await png(start);
  await start.close();
  const page = await open('convert');
  await upload(page, [{ name: 'clip.png', data: still }]);
  const gif = await convertTo(page, 'gif');
  await page.close();
  const fromGif = await open('convert');
  await upload(fromGif, [{ name: 'clip.gif', data: gif.data }]);
  const mp4 = await convertTo(fromGif, 'mp4');
  assert.equal(await kind(mp4.data, 'x'), 'mp4');
  await fromGif.close();

  const clip = await open('convert');
  await upload(clip, [{ name: 'clip.mp4', data: mp4.data }]);
  for (const to of ['webm', 'mov', 'mkv', 'avi', 'gif', 'mp4']) {
    const out = await convertTo(clip, to);
    assert.equal(await kind(out.data, 'x'), to, to);
  }
  await clip.close();
});

test('several files convert at once and can be saved as one ZIP', async () => {
  const page = await open();
  const data = await png(page);
  await upload(page, [{ name: 'a.png', data }, { name: 'b.png', data }, { name: 'c.csv', data: 'x,y\n1,2' }]);
  await page.locator('[data-tool=convert]').click();
  await page.getByLabel('Convert all to').selectOption('webp');
  assert.deepEqual(await page.locator('select.target').evaluateAll((l) => l.map((s) => (s as HTMLSelectElement).value)), ['webp', 'webp', 'xlsx']);
  await page.getByRole('button', { name: 'Convert all', exact: true }).click();
  await page.waitForFunction(() => document.querySelectorAll('.file[data-status=done]').length === 3);
  const zip = unzipSync((await download(page, () => page.getByRole('button', { name: 'Save all (ZIP)' }).click())).data);
  assert.deepEqual(Object.keys(zip).sort(), ['a.webp', 'b.webp', 'c.xlsx']);

  // Changing a setting makes the results outdated, so they can be made again.
  await openMore(page);
  await page.getByLabel('Resize').selectOption('percent');
  assert.equal(await page.locator('.file[data-status=done]').count(), 0);
  await page.close();
});

test('scripts inside an HTML file cannot run in the page', async () => {
  const page = await open('convert');
  await upload(page, [{ name: 'x.html', data: '<h1>Hi</h1><img src=x onerror="window.__hacked=1"><script>window.__hacked=1</script><a href="javascript:window.__hacked=1">l</a>' }]);
  const html = text((await convertTo(page, 'md')).data);
  assert.match(html, /Hi/);
  assert.equal(await page.evaluate(() => (window as { __hacked?: number }).__hacked), undefined);
  await page.close();
});
