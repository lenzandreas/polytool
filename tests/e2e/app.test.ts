// Browser tests of the app around the tools: suggestions, passing results on,
// the editors and offline use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import { unzipSync } from 'fflate';
import type { Page } from 'playwright';
import { SECRETS, makeSample } from '../fixtures/make.ts';
import { photoOfText } from '../fixtures/photo.ts';
import { makeWav } from '../fixtures/wav.ts';
import { containsSecret } from '../leak-scan.ts';
import { base, closeServer, download, open, pdfText, runAndSave, upload } from './harness.ts';

const sample = await makeSample();
const heic = new Uint8Array(readFileSync(new URL('../fixtures/red.heic', import.meta.url)));
const locked = new Uint8Array(readFileSync(new URL('../fixtures/protected.pdf', import.meta.url)));

/** Records a one second clip of a moving square with the browser. */
async function recordClip(page: Page): Promise<Uint8Array> {
  return new Uint8Array(
    await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 160;
      c.height = 120;
      const g = c.getContext('2d')!;
      const rec = new MediaRecorder(c.captureStream(20), { mimeType: 'video/webm' });
      const parts: Blob[] = [];
      rec.ondataavailable = (e) => parts.push(e.data);
      rec.start();
      for (let i = 0; i < 20; i++) {
        g.fillStyle = '#fff';
        g.fillRect(0, 0, 160, 120);
        g.fillStyle = '#06c';
        g.fillRect(i * 6, 40, 40, 40);
        await new Promise((r) => setTimeout(r, 50));
      }
      await new Promise((r) => ((rec.onstop = r), rec.stop()));
      return [...new Uint8Array(await new Blob(parts).arrayBuffer())];
    }),
  );
}

test('the start page suggests tools, and the file is already there in the tool', async () => {
  const page = await open();
  // The name is misleading on purpose; the content decides.
  await upload(page, [{ name: 'contract', data: sample, mime: '' }]);
  await page.getByRole('heading', { name: 'What would you like to do?' }).waitFor();
  assert.equal(await page.locator('.suggestions > .cards .card').count(), 5);
  await page.locator('[data-tool=split]').click();
  await page.getByText('4 pages').waitFor();
  // Going back keeps the file.
  await page.getByRole('link', { name: 'Your files' }).click();
  await page.locator('.work-files').waitFor(); // the page switches a moment after the click
  assert.equal(await page.locator('.work-files li').count(), 1);
  await page.close();
});

test('results can be passed from tool to tool without saving', async () => {
  const page = await open();
  await upload(page, [{ name: 'a.pdf', data: sample }, { name: 'photo.heic', data: heic }]);
  await page.locator('[data-tool=merge]').click();
  await page.locator('.file-row').nth(1).waitFor();
  await page.getByRole('button', { name: 'Merge', exact: true }).click();
  await page.getByRole('button', { name: 'Continue with this result' }).click();
  await page.locator('.work-files .name', { hasText: 'merged.pdf' }).waitFor();
  assert.equal(await page.locator('.work-files li').count(), 1);

  await page.locator('.more summary').click();
  await page.locator('[data-tool=numbers]').click();
  const out = await runAndSave(page, 'Add page numbers');
  assert.equal((await PDFDocument.load(out)).getPageCount(), 5, 'four pages and the photo');
  assert.match(pdfText(out, 5), /\b5\b/);
  await page.close();
});

test('blackening and then continuing leaves nothing of the original behind', async () => {
  const page = await open();
  await upload(page, [{ name: 'a.pdf', data: sample }]);
  await page.locator('[data-tool=redact]').click();
  await page.locator('.redact-page').nth(3).waitFor();
  await page.getByPlaceholder('Name, number, word').fill(SECRETS.page1);
  await page.getByRole('button', { name: 'Mark matches' }).click();
  await page.getByText('1 areas marked').waitFor();
  await page.getByRole('button', { name: 'Blacken', exact: true }).click();
  await page.getByRole('button', { name: 'Continue with this result' }).click();
  await page.locator('.work-files').waitFor();
  assert.deepEqual(await page.locator('.work-files .name').allTextContents(), ['a-redacted.pdf']);
  await page.locator('[data-tool=organize]').click();
  await page.locator('.organize .thumb').nth(3).waitFor();
  const out = await runAndSave(page, 'Create PDF');
  assert.equal(containsSecret(out, SECRETS.page1), false);
  assert.equal(containsSecret(out, SECRETS.title), false);
  await page.close();
});

test('changing the boxes removes the outdated result', async () => {
  const page = await open('redact');
  await upload(page, [{ name: 'a.pdf', data: sample }]);
  await page.getByRole('button', { name: 'Black out whole page' }).first().click();
  await page.getByRole('button', { name: 'Blacken', exact: true }).click();
  await page.locator('.result').waitFor();
  await page.getByRole('button', { name: 'Black out whole page' }).nth(1).click();
  assert.equal(await page.locator('.result').count(), 0);
  await page.close();
});

test('protected PDFs ask for the password', async () => {
  const page = await open('export', { ignoreErrors: true });
  await upload(page, [{ name: 'protected.pdf', data: locked }]);
  await page.locator('input[type=password]').fill('geheim');
  await page.getByRole('button', { name: 'Open' }).click();
  await page.getByText('1 pages').waitFor();
  await page.close();
});

test('with several PDFs a tool lets you choose, and unusable files are explained', async () => {
  const page = await open();
  await upload(page, [{ name: 'a.pdf', data: sample }, { name: 'locked.pdf', data: locked }, { name: 'x.bin', data: new Uint8Array([0, 1, 2]) }]);
  assert.match((await page.locator('.work-files .unsupported').textContent()) ?? '', /Not supported/);
  await page.locator('[data-tool=compress]').click();
  await page.getByLabel('File', { exact: true }).selectOption({ label: 'locked.pdf' });
  await page.locator('input[type=password]').waitFor();
  await page.close();
});

test('editing an image: open, adjust, apply, save', async () => {
  const page = await open();
  await upload(page, [{ name: 'IMG_1.heic', data: heic }]);
  await page.locator('[data-tool=edit-image]').click();
  await page.locator('.editor').waitFor();
  await page.getByRole('tab', { name: 'Adjust' }).click();
  await page.locator('.editor input[type=range]:visible').first().fill('50');
  await page.getByRole('button', { name: 'Apply' }).click();
  // HEIC cannot be written, so the edited photo becomes a JPG.
  const out = await download(page, () => page.locator('.file[data-status=done] .action button').click());
  assert.equal(out.name, 'IMG_1.jpg');
  // The edit is still there after a visit to the start page.
  await page.getByRole('link', { name: 'Your files' }).click();
  await page.locator('[data-tool=convert]').click();
  await page.locator('.edited-badge').waitFor();
  await page.close();
});

test('splitting audio in the editor gives one file per part', async () => {
  const page = await open('edit-audio');
  await upload(page, [{ name: 'memo.wav', data: makeWav(4) }]);
  await page.getByRole('tab', { name: 'Parts' }).click();
  await page.locator('.ed-section', { hasText: 'Into equal parts' }).getByRole('button').last().click();
  await page.getByRole('button', { name: 'Apply', exact: true }).last().click();
  await page.locator('.file[data-status=done]').waitFor({ timeout: 60_000 });
  const zip = unzipSync((await download(page, () => page.locator('.file .action button').click())).data);
  assert.ok(Object.keys(zip).length >= 2, Object.keys(zip).join());
  await page.close();
});

test('the video editor plays, edits and exports a clip', async () => {
  const page = await open('edit-video');
  await upload(page, [{ name: 'clip.webm', data: await recordClip(page), mime: 'video/webm' }]);
  await page.getByRole('tab', { name: 'Color' }).click();
  await page.locator('.editor input[type=range]:visible').first().fill('30');
  await page.getByRole('button', { name: 'Apply', exact: true }).last().click();
  await page.locator('.edited-badge').waitFor();
  await page.locator('.actions .primary').click();
  await page.locator('.file[data-status=done]').waitFor({ timeout: 60_000 });
  await page.close();
});

test('files dropped on an open tool reach it, others are named', async () => {
  const page = await open('merge');
  await page.getByText('Drop PDFs or images here').waitFor();
  const drop = (name: string, bytes: number[]) =>
    page.evaluate(
      ([n, b]) => {
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array(b as number[])], n as string));
        for (const type of ['dragenter', 'dragover', 'drop']) document.querySelector('.dropzone')!.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
      },
      [name, bytes] as const,
    );
  await drop('a.pdf', [...sample]);
  await page.locator('.file-row').waitFor();
  assert.equal(await page.locator('.file-row').count(), 1, 'added once');
  await drop('song.mp3', [0x49, 0x44, 0x33, 3, 0]);
  await page.getByText('This tool cannot use: song.mp3').waitFor();
  await page.close();
});

test('language, search and theme', async () => {
  const page = await open('tools');
  await page.getByRole('button', { name: 'DE', exact: true }).click();
  await page.getByRole('heading', { name: 'Alle Werkzeuge' }).waitFor();
  await page.getByRole('searchbox').fill('schwärzen');
  assert.deepEqual(await page.locator('.card strong').allTextContents(), ['PDF schwärzen']);
  const before = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.getByRole('button', { name: 'Dunkelmodus umschalten' }).click();
  await page.reload();
  assert.notEqual(await page.evaluate(() => document.documentElement.dataset.theme), before);
  assert.equal(await page.evaluate(() => document.documentElement.lang), 'de');
  await page.close();
});

// Last, because it switches the server off.
test('once downloaded, everything works offline', async () => {
  const page = await open('', { serviceWorkers: 'allow', ignoreErrors: true });
  await page.getByRole('button', { name: /Make available offline/ }).click();
  await page.getByText('Available offline', { exact: true }).waitFor({ timeout: 60_000 });
  await closeServer();
  await assert.rejects(fetch(base), 'the server is really gone');
  await page.reload();
  await page.getByText('Available offline', { exact: true }).waitFor();
  await upload(page, [{ name: 'a.md', data: '# Offline' }]);
  await page.locator('[data-tool=to-pdf]').click();
  await page.locator('.actions .primary').click();
  const out = await download(page, () => page.locator('.file[data-status=done] .action button').click());
  assert.match(pdfText(out.data, 1), /Offline/);

  const photo = await photoOfText(page, ['Reading without a connection']);
  await page.goto(`${base}#ocr`);
  await page.reload();
  await upload(page, [{ name: 'p.jpg', data: photo, mime: 'image/jpeg' }]);
  assert.match(pdfText(await runAndSave(page, 'Recognise text'), 1), /Reading without a connection/);
  await page.close();
});
