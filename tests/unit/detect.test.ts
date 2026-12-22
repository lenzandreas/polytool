import { test } from 'node:test';
import assert from 'node:assert/strict';
import { zipSync } from 'fflate';
import { detectFormat } from '../../src/engines/formats.ts';

const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const id = async (name: string, data: Uint8Array | string, type = '') =>
  (await detectFormat(new File([(typeof data === 'string' ? new TextEncoder().encode(data) : data) as BlobPart], name, { type })))?.id;

test('content wins over a wrong or missing file name', async () => {
  assert.equal(await id('photo.jpg', bytes('\x89PNG\r\n\x1a\n....')), 'png');
  assert.equal(await id('scan', bytes('%PDF-1.7\n')), 'pdf');
  assert.equal(await id('invoice.txt', bytes('%PDF-1.7\n')), 'pdf');
  assert.equal(await id('IMG_1', bytes('\0\0\0\x18ftypheic\0\0\0\0mif1heic')), 'heic');
  assert.equal(await id('x.png', 'just some notes'), 'txt');
});

test('Office files are told apart by what is in the ZIP', async () => {
  const zip = (entries: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, bytes(v)])));
  assert.equal(await id('a', zip({ '[Content_Types].xml': '', 'word/document.xml': 'x' })), 'docx');
  assert.equal(await id('a.zip', zip({ '[Content_Types].xml': '', 'xl/workbook.xml': 'x' })), 'xlsx');
  // The telling entry is far away from the start of a big file.
  const big = zipSync({ 'word/media/image1.png': [new Uint8Array(300_000).map((_, i) => (i * 7919) % 251), { level: 0 }], 'word/document.xml': bytes('x') });
  assert.equal(await id('a', big), 'docx');
  assert.equal(await id('archive.zip', zip({ 'readme.txt': 'hello' })), undefined);
});

test('media containers', async () => {
  assert.equal(await id('a', bytes('RIFF\0\0\0\0WAVEfmt ')), 'wav');
  assert.equal(await id('a', bytes('RIFF\0\0\0\0WEBPVP8 ')), 'webp');
  assert.equal(await id('a', bytes('\x1a\x45\xdf\xa3....webm')), 'webm');
  assert.equal(await id('a', bytes('\x1a\x45\xdf\xa3....matroska')), 'mkv');
  assert.equal(await id('a', bytes('OggS........OpusHead')), 'opus');
  assert.equal(await id('a', bytes('\0\0\0\x18ftypisom\0\0\x02\0isommp41')), 'mp4');
  assert.equal(await id('a.m4a', bytes('\0\0\0\x18ftypisom\0\0\x02\0isommp41')), 'm4a');
  assert.equal(await id('a', bytes('\0\0\0\x14ftypqt  \0\0\0\0qt  ')), 'mov');
  assert.equal(await id('a', bytes('ID3\x03\0')), 'mp3');
  assert.equal(await id('song.wma', bytes('\x30\x26\xb2\x75\x8e\x66\xcf\x11')), 'wma');
});

test('text formats go by name, and by content without one', async () => {
  assert.equal(await id('a.csv', 'a,b\n1,2'), 'csv');
  assert.equal(await id('a.md', '# Hi'), 'md');
  assert.equal(await id('a.yaml', '{"a": 1}'), 'yaml');
  assert.equal(await id('a', '{"a": 1}'), 'json');
  assert.equal(await id('a', '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'), 'svg');
  assert.equal(await id('a', '<!doctype html><p>Hi'), 'html');
  assert.equal(await id('a', 'Grüße'), 'txt');
  // UTF-16 text with a byte order mark must not look like an MP3 frame.
  assert.equal(await id('a.txt', bytes('\xff\xfeh\0i\0')), 'txt');
});

test('unknown binary files are not guessed', async () => {
  assert.equal(await id('a.bin', bytes('\0\x01\x02\x03')), undefined);
  assert.equal(await id('setup.exe', bytes('MZ\x90\0\x03\0')), undefined);
  // A damaged PDF keeps its name so the tool can report the real problem.
  assert.equal(await id('broken.pdf', bytes('\0\x01\x02\x03')), 'pdf');
});
