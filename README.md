# PolyTool

Convert, edit and work with PDFs, images, documents, spreadsheets, audio and
video right in the browser. **Your files never leave your device.** The web
server only delivers the app; every file is opened, changed and saved inside
the browser tab.

*Deutsch: PDFs, Bilder, Dokumente, Tabellen, Audio und Video direkt im Browser
umwandeln und bearbeiten. Die Dateien werden nie hochgeladen. Die Oberfläche
gibt es auf Deutsch und Englisch.*

PolyTool combines two earlier projects,
[PolyConvert](https://github.com/lenzandreas/polyconvert) and
[PDF-Tool](https://github.com/lenzandreas/pdf-tool), and contains their history.

## How it works

1. **Drop your files.** PolyTool looks at their content (not just the name) and
   suggests up to five fitting tools; the rest are one click away.
2. **Use the tool.** Each one has one main button. Settings most people do not
   need are under *More options*, which stays open once you have opened it.
3. **Save, or continue with the result.** Results can go straight into the next
   tool, e.g. merge, then make smaller, then add page numbers.

**All tools** (also Ctrl+K) lists and searches everything. Every tool has its
own address, e.g. `#redact` or `#convert`, that can be bookmarked.

## Tools

| PDF | |
| --- | --- |
| Merge PDFs | Combine PDFs and images, optionally only some pages of each. |
| Make PDF smaller | Scale down and re-encode images. Text and OCR layers are kept. |
| Blacken PDF | Draw boxes, or find text, e-mail addresses, IBANs and phone numbers. The covered content is removed for good, see [docs/pdf.md](docs/pdf.md). |
| Fill in & sign PDF | Type into form fields, place text, ticks and dates anywhere, and add a drawn or photographed signature. |
| Split PDF | Every page, every *n* pages, custom parts, or selected pages. |
| Organize PDF pages | Reorder, rotate, duplicate and delete, also across files. |
| Scan documents | Turn phone photos of paper into straight, white pages without shadows, as PDF, JPG or PNG, optionally searchable, see [docs/pdf.md](docs/pdf.md). |
| Images to PDF, PDF to images | Including HEIC and TIFF; PNG, JPG or WebP output. |
| Recognise text (OCR) | Make scans and photos searchable, or save their text. German and English, also for pages scanned sideways or upside down. |
| PDF password | Encrypt with AES-256, change or remove the password, lift printing and copying restrictions. |
| Add page numbers, PDF metadata | |

| Convert | From | To |
| --- | --- | --- |
| Images | PNG, JPG, WebP, AVIF, GIF, BMP, ICO, TIFF, SVG, HEIC | PNG, JPG, WebP, AVIF, GIF, BMP, ICO, TIFF, PDF |
| Documents | DOCX, HTML, Markdown, TXT | PDF, DOCX, HTML, Markdown, TXT |
| PDF | PDF | PNG, JPG, WebP, TXT |
| Data | CSV, TSV, XLSX, XLS, ODS, JSON, XML, YAML, TOML | CSV, TSV, XLSX, ODS, JSON, XML, YAML, TOML, HTML and Markdown tables |
| Video | MP4, WebM, MOV, MKV, AVI, WMV, FLV, MPEG/TS, 3GP, OGV | MP4, WebM, MOV, MKV, AVI, GIF, or only the sound |
| Audio | MP3, WAV, OGG, Opus, FLAC, M4A, AAC, WMA, AIFF, AMR | MP3, WAV, OGG, Opus, FLAC, M4A, AAC |

| Edit | |
| --- | --- |
| Images | Crop, rotate, straighten, colours, looks, draw, text, pixelate and blur. |
| Hidden photo data | See and remove location, date, camera and more in JPG, PNG, WebP, HEIC and AVIF, see [docs/photos.md](docs/photos.md). |
| Audio | Trim, cut, split into parts (also at silences), fade, loudness, speed. |
| Video | Trim, crop, rotate, colours, speed, fade, volume, save a frame. |

Good to know: DOCX conversion keeps the structure (headings, lists, tables,
images, links), not the exact layout. Image tools use the first frame of
animated files. The audio/video engine (about 31 MB) loads on first use, and
large videos take a while. Text recognition loads about 8 MB on first use and
takes roughly one to three seconds per page on a computer; it reads print, not
handwriting, and important names and numbers should be checked.

## Privacy

- No file is ever uploaded. There is no backend, no analytics, no cookies and
  no CDN; all code and fonts come from your own server.
- A strict Content Security Policy stops the page from talking to any other
  server, even by mistake. The browser tests check that it never does.
- **Make available offline** in the footer downloads the whole app, after which
  it works without a connection. Tools used once are kept in any case.

## Hosting

The app is a set of static files and works from any folder.

**GitHub Pages:** in the repository settings, set Pages → Source to "GitHub
Actions". Every push to `main` that passes the tests goes online.

**Your own web space (e.g. netcup Webhosting, Apache):** open the latest run
under **Actions → Test and deploy**, download `polytool-website` and upload its
*contents* (including the hidden file `.htaccess`) into the web folder, or build
it yourself with `npm ci && npm run build`, which creates `dist/`.

**nginx (e.g. a netcup VPS):** use [`docs/nginx.conf`](docs/nginx.conf) as a
starting point. Offline use needs HTTPS.

## Development

Needs Node.js 22 or newer.

```bash
npm ci
npm run dev        # local dev server
npm test           # unit tests
npm run test:e2e   # builds, then drives the app in Chromium (needs poppler-utils)
```

```
src/registry.ts      the list of all tools: suggestions, search and addresses come from it
src/shell/           start page, "All tools", tool page, shared files, saving, offline use
src/tools/           the interface of each tool (tools/pdf/*, tools/convert.ts)
src/editor/          image, audio and video editors
src/engines/         the actual work, independent of the interface
scripts/             copies fonts, decoders and language data into the build, collects licences
src/i18n/            English and German texts
tests/               unit tests, browser tests and the leak scanner
```

**Adding a tool:** write a `mount(root, ctx)` function (see
`src/tools/types.ts`), add one entry to `src/registry.ts` and its texts to
`src/i18n/`. `ctx` provides the files and takes the results, so a tool needs no
upload or download code of its own.

## Licence

GPL-3.0-or-later, see [LICENSE](LICENSE). The website includes ffmpeg.wasm
(GPL-2.0-or-later) and other libraries; the build lists them with their
licences in `licenses.txt`, which the footer links to.
