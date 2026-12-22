// Collects the licences of everything that ends up in the website into
// public/licenses.txt, which is linked in the footer.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8'));
const parts = [
  `PolyTool is free software under the GNU General Public License, version 3 or later.
Source code: https://github.com/lenzandreas/polytool

Audio and video are processed by ffmpeg.wasm (@ffmpeg/core), a build of FFmpeg
with x264 and other libraries, licensed under GPL-2.0-or-later. Its source code
and build scripts: https://github.com/ffmpegwasm/ffmpeg.wasm

HEIC photos are read by libheif and libde265 (heic-to), licensed under
LGPL-3.0. Their source code: https://github.com/hoppergee/heic-to

PDF passwords are handled by qpdf (@neslinesli93/qpdf-wasm), Copyright (c)
2005-2021 Jay Berkenbilt, 2022-2025 Jay Berkenbilt and Manfred Holger, licensed
under the Apache License 2.0 (https://www.apache.org/licenses/LICENSE-2.0). It
includes zlib and libjpeg-turbo; this software is based in part on the work of
the Independent JPEG Group. Source code: https://github.com/qpdf/qpdf, build
scripts: https://github.com/neslinesli93/qpdf-wasm

The website contains the following packages.`,
];
for (const [path, info] of Object.entries(lock.packages)) {
  if (!path || info.dev || !existsSync(join(root, path))) continue;
  const dir = join(root, path);
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const file = readdirSync(dir).find((f) => /^(licen[cs]e|copying)/i.test(f));
  const license = typeof pkg.license === 'string' ? pkg.license : pkg.license?.type ?? pkg.licenses?.map((l) => l.type).join(', ') ?? info.license ?? 'see package';
  parts.push(`${pkg.name} ${pkg.version} (${license})${file ? `\n\n${readFileSync(join(dir, file), 'utf8').trim()}` : ''}`);
}
writeFileSync(join(root, 'public', 'licenses.txt'), parts.join(`\n\n${'-'.repeat(72)}\n\n`) + '\n');
console.log(`licences of ${parts.length - 1} packages written to public/licenses.txt`);
