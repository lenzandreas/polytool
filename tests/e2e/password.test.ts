// Browser tests of adding and removing PDF passwords.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PDFDocument } from 'pdf-lib';
import type { Page } from 'playwright';
import { decryptArgs } from '../../src/engines/pdf/qpdf-args.ts';
import { makeSample } from '../fixtures/make.ts';
import { qpdf } from '../fixtures/qpdf.ts';
import { open, openMore, pdfText, runAndSave, upload } from './harness.ts';

const plain = await makeSample();
const PASSWORD = 'Grüße € 12';

async function fillIn(page: Page, password: string, repeat = password, label = 'Password'): Promise<void> {
  await page.getByLabel(label, { exact: true }).fill(password);
  await page.getByLabel('Repeat password').fill(repeat);
}

test('a password is added, and removed again', async () => {
  const page = await open('password');
  await upload(page, [{ name: 'a.pdf', data: plain }]);
  await page.getByRole('button', { name: 'Protect with password' }).click();
  await page.getByText('Please enter a password.').waitFor();
  await fillIn(page, PASSWORD, 'something else');
  await page.getByRole('button', { name: 'Protect with password' }).click();
  await page.getByText('The two passwords are not the same.').waitFor();
  await fillIn(page, PASSWORD);
  const locked = await runAndSave(page, 'Protect with password');
  await page.getByText('a-protected.pdf').waitFor();
  await assert.rejects(PDFDocument.load(locked), /encrypted/);
  assert.equal(await qpdf(locked, decryptArgs), undefined);
  assert.ok(await qpdf(locked, decryptArgs, PASSWORD));
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  assert.ok(!stored.includes('Gr'), stored);
  await page.close();

  const again = await open('password');
  await upload(again, [{ name: 'b.pdf', data: locked }]);
  const ask = again.locator('.password-form input');
  await ask.fill('wrong');
  await again.getByRole('button', { name: 'Open' }).click();
  await again.getByText('Wrong password').waitFor();
  await ask.fill(PASSWORD);
  await again.getByRole('button', { name: 'Open' }).click();
  await again.getByText('This PDF is protected with a password.').waitFor();
  const free = await runAndSave(again, 'Remove password');
  assert.equal((await PDFDocument.load(free)).getPageCount(), 4);
  assert.equal(pdfText(free, 1), pdfText(plain, 1));

  // Or another password instead.
  await again.getByText('Set a new password instead').click();
  await fillIn(again, 'second', 'second', 'New password');
  const second = await runAndSave(again, 'Set new password');
  assert.equal(await qpdf(second, decryptArgs, PASSWORD), undefined);
  assert.ok(await qpdf(second, decryptArgs, 'second'));
  await again.close();
});

test('older kinds of encryption and files that are only restricted are unlocked', async () => {
  const kinds: [string, string[]][] = [
    ['RC4 40', ['--bits=40', '--print=n']],
    ['RC4 128', ['--bits=128', '--use-aes=n', '--print=none']],
    ['AES 128', ['--bits=128', '--use-aes=y', '--modify=none']],
    ['AES 256', ['--bits=256', '--extract=n']],
  ];
  const page = await open('password');
  for (const [name, args] of kinds) {
    for (const user of ['', 'müde']) {
      const locked = (await qpdf(plain, ['--allow-weak-crypto', '--encrypt', `--user-password=${user}`, '--owner-password=unknown', ...args, '--']))!;
      assert.ok(locked, name);
      await page.reload();
      await upload(page, [{ name: 'x.pdf', data: locked }]);
      if (user) {
        await page.locator('.password-form input').fill(user);
        await page.getByRole('button', { name: 'Open' }).click();
      }
      const free = await runAndSave(page, user ? 'Remove password' : 'Remove restrictions');
      assert.equal(pdfText(free, 1), pdfText(plain, 1), `${name} ${user}`);
      assert.equal((await PDFDocument.load(free)).getPageCount(), 4);
    }
  }
  await page.close();
});

test('limits are set, and the shown password needs no repetition', async () => {
  const page = await open('password');
  await upload(page, [{ name: 'a.pdf', data: plain }]);
  await page.getByLabel('Password', { exact: true }).fill('abc');
  await page.getByLabel('Show password').check();
  assert.equal(await page.getByLabel('Repeat password').isVisible(), false);
  await openMore(page);
  await page.getByLabel('print', { exact: true }).check();
  const out = Buffer.from(await runAndSave(page, 'Protect with password')).toString('latin1');
  assert.equal(Number(/\/P (-?\d+)/.exec(out)![1]) & 4, 0);
  await page.close();
});

test('other tools say where the password can be removed', async () => {
  const page = await open('split', { ignoreErrors: true });
  await upload(page, [{ name: 'p.pdf', data: new Uint8Array(readFileSync(new URL('../fixtures/protected.pdf', import.meta.url))) }]);
  await page.locator('input[type=password]').fill('geheim');
  await page.getByRole('button', { name: 'Open' }).click();
  await page.getByRole('button', { name: /^Split/ }).click();
  await page.getByText('Remove the password with the “PDF password” tool first.').waitFor();
  await page.close();
});
