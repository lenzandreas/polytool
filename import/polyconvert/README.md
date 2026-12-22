# PolyConvert

A private file converter and media editor that runs entirely in the browser. Files are never uploaded: every conversion and edit happens locally with JavaScript and WebAssembly.

## Features

- Drag and drop (anywhere on the page), file picker, or paste from the clipboard
- Batch conversion with a per-file target and "convert all to …"
- Save each file, everything as a ZIP, or (in Chrome and Edge) write everything straight into a folder you pick. Existing files are never overwritten.
- Settings: image quality, resize (percent or width/height), video quality, audio bitrate, trim audio/video, and PDF render resolution
- English and German UI, dark and light mode
- Heavy libraries load only when needed (the ffmpeg engine, ~31 MB, loads on first audio/video use; the editors load when first opened)

## Editing

Image, audio and video rows have an **Edit** button. Edits are stored as a non-destructive recipe and applied when the file is converted, so editing and converting happen in one step (choose the same format to keep it). Everything is undoable (Ctrl+Z / Ctrl+Shift+Z).

**Images**
- Crop with free or fixed aspect ratios (1:1, 4:3, 3:2, 16:9, 9:16, 4:5, 2:3, original), rotate, flip, straighten
- Exposure, brightness, contrast, saturation, warmth, hue, sharpen, blur, vignette
- Looks: grayscale, sepia, warm, cool, vivid, noir, fade, vintage, invert
- Draw and annotate: pen, highlighter, arrow, line, rectangle, ellipse, text, plus pixelate and blur areas to redact details; erase single shapes
- Hold-to-compare with the original

**Audio**
- Waveform with zoom, selection and playback (only the kept audio is played, with fades and volume)
- Trim, cut out any number of sections
- Multi-cut: split one file into several in a single edit, by hand, at silences (optionally removing them), every N seconds or into N equal parts. Each part can be named or left out and becomes its own file (with track numbers)
- Fade in/out (per part), volume, loudness normalization, speed (pitch kept), reverse, mono/stereo

**Video**
- Timeline with thumbnails and trim handles, frame stepping, I / O keys
- Crop with aspect ratios, rotate, flip
- Colour: exposure, brightness, contrast, saturation, warmth, hue, looks
- Speed, fade in/out, volume or remove audio
- Save the current frame as an image (added to the file list)
- Formats the browser cannot play (AVI, WMV, FLV, …) get a low-resolution preview made with ffmpeg; the export still uses the original

Notes: image editing uses the first frame of animated GIFs. Video previews of colour are a close approximation of the ffmpeg result.

## Supported conversions

| Category | From | To |
|---|---|---|
| Images | PNG, JPG, WebP, AVIF, GIF, BMP, ICO, TIFF, SVG, HEIC | PNG, JPG, WebP, AVIF, GIF, BMP, ICO (multi-size), TIFF, PDF |
| Documents | DOCX, HTML, Markdown, TXT | PDF, DOCX, HTML, Markdown, TXT |
| PDF | PDF | PNG / JPG / WebP (one image per page), TXT |
| Data | CSV, TSV, XLSX, XLS, ODS, JSON, XML, YAML, TOML | CSV, TSV, XLSX, ODS, JSON, XML, YAML, TOML, HTML table, Markdown table |
| Video | MP4, WebM, MOV, MKV, AVI, WMV, FLV, MPEG/TS, 3GP, OGV | MP4, WebM, MOV, MKV, AVI, GIF, plus audio extraction |
| Audio | MP3, WAV, OGG, Opus, FLAC, M4A, AAC, WMA, AIFF, AMR | MP3, WAV, OGG, Opus, FLAC, M4A, AAC |

Animated GIFs can also be converted to MP4/WebM.

Notes:
- DOCX conversion keeps structure (headings, lists, tables, images, links), not the exact page layout.
- Image converters use the first frame of animated inputs.
- Audio and video run in single-threaded ffmpeg.wasm, so no special server headers (COOP/COEP) are needed. Large videos take a while.

## Development

```bash
npm install
npm run dev      # local dev server
npm run build    # type-check and production build into dist/
```

## Deployment

`.github/workflows/deploy.yml` builds the site and deploys it to GitHub Pages on every push to `main`. In the repository settings, set Pages → Source to "GitHub Actions".

The build uses a relative base path, so `dist/` can also be hosted on any static web server.

## Libraries

ffmpeg.wasm, pdf.js, pdfmake + html-to-pdfmake, mammoth, docx, marked, turndown, SheetJS (xlsx), yaml, smol-toml, fast-xml-parser, heic2any, UTIF, gifenc, @jsquash/avif, fflate.
