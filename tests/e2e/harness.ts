// Shared set-up of the browser tests: serves the built app, opens pages in
// Chromium and fails the run if a page reports an error or contacts another server.
import { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type BrowserContextOptions, type Page } from 'playwright';
import { preview, type PreviewServer } from 'vite';

let server: PreviewServer;
let browser: Browser;
export let base: string;
export const dir = mkdtempSync(join(tmpdir(), 'polytool-e2e-'));
const foreignRequests: string[] = [];
const pageErrors: string[] = [];
let counter = 0;
const tmp = (ext: string) => join(dir, `tmp-${++counter}.${ext}`);

before(async () => {
  server = await preview({ preview: { port: 4173, strictPort: false }, logLevel: 'silent' });
  base = server.resolvedUrls!.local[0];
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  await new Promise<void>((r) => server.httpServer.close(() => r()));
  assert.deepEqual(foreignRequests, [], 'the app must not contact any other server');
  assert.deepEqual(pageErrors, [], 'no errors in the page');
});

export const closeServer = (): Promise<void> => new Promise((r) => {
  server.httpServer.close(() => r());
  (server.httpServer as import('node:http').Server).closeAllConnections();
});

export async function open(hash = '', opts: BrowserContextOptions & { ignoreErrors?: boolean } = {}): Promise<Page> {
  const { ignoreErrors, ...context } = opts;
  const page = await browser.newPage({ acceptDownloads: true, locale: 'en-US', serviceWorkers: 'block', ...context });
  page.on('request', (r) => {
    const url = r.url();
    if (!url.startsWith(base) && !url.startsWith('blob:') && !url.startsWith('data:')) foreignRequests.push(url);
  });
  if (!ignoreErrors) {
    page.on('pageerror', (e) => pageErrors.push(String(e)));
    page.on('console', (m) => {
      // "PDF needs a password" and similar are logged on purpose.
      if (m.type() === 'error') pageErrors.push(m.text());
    });
  }
  await page.goto(`${base}#${hash}`);
  return page;
}

export interface TestFile {
  name: string;
  data: Uint8Array | string;
  mime?: string;
}

export async function upload(page: Page, files: TestFile[]): Promise<void> {
  await page.locator('input[type=file]').first().setInputFiles(
    files.map((f) => ({ name: f.name, mimeType: f.mime ?? (/\.pdf$/.test(f.name) ? 'application/pdf' : ''), buffer: Buffer.from(f.data) })),
  );
}

export async function download(page: Page, click: () => Promise<void>): Promise<{ name: string; data: Uint8Array }> {
  const [d] = await Promise.all([page.waitForEvent('download', { timeout: 60_000 }), click()]);
  const path = tmp('bin');
  await d.saveAs(path);
  return { name: d.suggestedFilename(), data: new Uint8Array(readFileSync(path)) };
}

/** Clicks a tool's button, waits for its result and saves it. */
export async function runAndSave(page: Page, button: string): Promise<Uint8Array> {
  await page.getByRole('button', { name: button, exact: true }).click();
  await page.locator('.result').waitFor({ timeout: 60_000 });
  return (await download(page, () => page.locator('.result-actions .primary').click())).data;
}

/** Opens "More options". */
export async function openMore(page: Page): Promise<void> {
  await page.locator('.more-options:not([open]) > summary').click();
}

export function pdfText(bytes: Uint8Array, pageNo: number): string {
  const file = tmp('pdf');
  writeFileSync(file, bytes);
  return execFileSync('pdftotext', ['-f', String(pageNo), '-l', String(pageNo), file, '-'], { encoding: 'utf8' });
}

/** Draws a page and returns the grey value (0-255) at positions given as fractions of the page. */
export function grayPage(bytes: Uint8Array, pageNo: number): (fx: number, fy: number) => number {
  const file = tmp('pdf');
  writeFileSync(file, bytes);
  const pgm = execFileSync('pdftoppm', ['-r', '50', '-gray', '-f', String(pageNo), '-l', String(pageNo), file]);
  // Binary PGM: "P5\n<w> <h>\n255\n" followed by one byte per pixel.
  const header = /^P5\s+(\d+)\s+(\d+)\s+255\s/.exec(pgm.subarray(0, 50).toString('latin1'))!;
  const [w, h] = [Number(header[1]), Number(header[2])];
  return (fx, fy) => pgm[header[0].length + Math.floor(fy * h) * w + Math.floor(fx * w)];
}

export const grayAt = (bytes: Uint8Array, pageNo: number, fx: number, fy: number): number => grayPage(bytes, pageNo)(fx, fy);
