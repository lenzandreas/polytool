// Copies the pdf.js helper data (fonts, character maps, decoders) and the language
// data for text recognition into public/, so nothing is ever loaded from a CDN.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = join(root, 'node_modules', 'pdfjs-dist');
const dest = join(root, 'public', 'pdfjs');

rmSync(dest, { recursive: true, force: true });
mkdirSync(dest, { recursive: true });
for (const dir of ['standard_fonts', 'cmaps', 'wasm', 'iccs']) {
  cpSync(join(src, dir), join(dest, dir), { recursive: true });
}
console.log('pdf.js assets copied to public/pdfjs');

// Language data for text recognition: the compact variant, named the way
// Tesseract looks for it.
const ocr = join(root, 'public', 'ocr');
rmSync(ocr, { recursive: true, force: true });
mkdirSync(ocr, { recursive: true });
for (const lang of ['deu', 'eng']) {
  const file = `${lang}.traineddata.gz`;
  cpSync(join(root, 'node_modules', '@tesseract.js-data', lang, '4.0.0_best_int', file), join(ocr, file));
}
console.log('language data copied to public/ocr');
