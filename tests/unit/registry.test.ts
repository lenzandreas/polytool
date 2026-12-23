import { test } from 'node:test';
import assert from 'node:assert/strict';
import { POPULAR, TOOLS, searchTools, suggest, toolById } from '../../src/registry.ts';
import { FORMATS } from '../../src/engines/formats.ts';
import { targetsFor } from '../../src/engines/convert/targets.ts';

const top = (...formats: (string | undefined)[]) => suggest(formats).top.map((s) => s.tool.id);
const more = (...formats: string[]) => suggest(formats).more.map((s) => s.tool.id);

test('suggestions fit the files', () => {
  assert.deepEqual(top('pdf'), ['compress', 'fill', 'redact', 'split', 'organize']);
  assert.deepEqual(more('pdf').sort(), ['convert', 'export', 'metadata', 'numbers', 'ocr', 'password']);
  assert.equal(top('pdf', 'pdf')[0], 'merge');
  assert.equal(top('pdf', 'jpg')[0], 'merge');
  assert.equal(top('jpg')[0], 'edit-image');
  assert.ok(top('jpg', 'heic').includes('images'));
  assert.ok(top('jpg', 'heic').includes('photo-data'));
  assert.ok(top('jpg').includes('scan'));
  assert.ok(top('jpg').includes('photo-data'));
  assert.ok(top('jpg', 'heic').includes('scan'));
  assert.ok(!top('png').includes('scan'));
  assert.ok(top('png').includes('images'));
  assert.ok(top('png').includes('ocr'));
  assert.ok(more('jpg').includes('ocr'));
  assert.equal(top('docx')[0], 'to-pdf');
  assert.equal(top('csv')[0], 'to-excel');
  assert.equal(top('xlsx')[0], 'to-csv');
  assert.equal(top('mp4')[0], 'edit-video');
  assert.deepEqual(top('mp3'), ['edit-audio', 'convert']);
});

test('never more than five suggestions, and none for unusable files', () => {
  for (const a of FORMATS) for (const b of FORMATS) assert.ok(suggest([a.id, b.id]).top.length <= 5);
  assert.deepEqual(suggest([undefined]), { top: [], more: [] });
  // An unusable file does not take the suggestions away from the others.
  assert.deepEqual(top('pdf', undefined), top('pdf'));
});

test('every known format has at least one suggestion', () => {
  for (const f of FORMATS) assert.ok(top(f.id).length > 0, f.id);
});

test('presets only accept files they can turn into their target', () => {
  for (const [id, to] of [['to-pdf', 'pdf'], ['to-excel', 'xlsx'], ['to-csv', 'csv'], ['to-mp3', 'mp3'], ['shrink-video', 'mp4'], ['extract-audio', 'mp3']]) {
    for (const f of FORMATS) if (toolById(id)!.accepts(f.id)) assert.ok(targetsFor(f.id).includes(to), `${id}: ${f.id}`);
  }
});

test('search finds tools in both languages', () => {
  assert.ok(searchTools('schwärzen').some((x) => x.id === 'redact'));
  assert.ok(searchTools('kleiner pdf').some((x) => x.id === 'compress'));
  assert.ok(searchTools('unterschreiben').some((x) => x.id === 'fill'));
  assert.ok(searchTools('passwort').some((x) => x.id === 'password'));
  assert.ok(searchTools('standort').some((x) => x.id === 'photo-data'));
  assert.ok(searchTools('durchsuchbar').some((x) => x.id === 'ocr'));
  assert.ok(searchTools('einscannen').some((x) => x.id === 'scan'));
  assert.ok(searchTools('mp3').some((x) => x.id === 'to-mp3'));
  assert.deepEqual(searchTools('qqqq'), []);
});

test('tool ids are unique and usable as addresses', () => {
  assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length);
  assert.ok(!toolById('tools'), '#tools is the list of all tools');
  for (const id of POPULAR) assert.ok(toolById(id), id);
});
