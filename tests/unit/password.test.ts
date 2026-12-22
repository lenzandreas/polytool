import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { decryptArgs, encryptArgs, passwordTooLong } from '../../src/engines/pdf/qpdf-args.ts';
import { makeSample } from '../fixtures/make.ts';
import { qpdf } from '../fixtures/qpdf.ts';

const plain = await makeSample();
const latin = (b: Uint8Array) => Buffer.from(b).toString('latin1');

test('passwords of every kind open the file again, others do not', async () => {
  for (const password of ['geheim', 'Grüße € 日本', '-- "quoted" @x=\\', ' spaces ', '🔑🔑']) {
    const locked = (await qpdf(plain, encryptArgs(password, {})))!;
    assert.match(latin(locked), /\/AESV3/);
    assert.match(latin(locked), /\/R 6/);
    await assert.rejects(PDFDocument.load(locked), /encrypted/);
    assert.equal(await qpdf(locked, decryptArgs), undefined);
    assert.equal(await qpdf(locked, decryptArgs, `${password}x`), undefined);
    const open = (await qpdf(locked, decryptArgs, password))!;
    assert.equal((await PDFDocument.load(open)).getPageCount(), 4);
  }
});

test('older encryption with umlauts in the password', async () => {
  for (const bits of [['--bits=40'], ['--bits=128', '--use-aes=n'], ['--bits=128', '--use-aes=y']]) {
    const locked = (await qpdf(plain, ['--allow-weak-crypto', '--encrypt', '--user-password=müde', '--owner-password=x', ...bits, '--']))!;
    assert.ok(await qpdf(locked, decryptArgs, 'müde'), bits.join());
    assert.ok(await qpdf(locked, encryptArgs('neü', {}), 'müde'), bits.join());
    assert.equal(await qpdf(locked, decryptArgs, 'mude'), undefined, bits.join());
  }
});

test('limits can be lifted again with the password, but not without', async () => {
  const locked = (await qpdf(plain, encryptArgs('abc', { print: true, copy: true, change: true })))!;
  const flags = Number(/\/P (-?\d+)/.exec(latin(locked))![1]);
  for (const bit of [3, 4, 5, 6, 9, 11, 12]) assert.equal(flags & (1 << (bit - 1)), 0, `permission ${bit}`);
  assert.equal(await qpdf(locked, decryptArgs), undefined);
  assert.ok(await qpdf(locked, decryptArgs, 'abc'));
});

test('a password can be changed', async () => {
  const first = (await qpdf(plain, encryptArgs('one', {})))!;
  const second = (await qpdf(first, encryptArgs('two', {}), 'one'))!;
  assert.equal(await qpdf(second, decryptArgs, 'one'), undefined);
  assert.ok(await qpdf(second, decryptArgs, 'two'));
});

test('too long passwords are noticed', () => {
  assert.equal(passwordTooLong('a'.repeat(127)), false);
  assert.equal(passwordTooLong('ä'.repeat(64)), true);
});
