// Text recognition with Tesseract. Everything it needs comes from this website.
import { createWorker, OEM, PSM, type Worker } from 'tesseract.js';
import workerUrl from 'tesseract.js/dist/worker.min.js?url';
import coreUrl from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url';
import { pdfjsLib, renderPage, type PDFDocumentProxy, type PDFPageProxy } from '../pdf/pdfjs.ts';
import type { LayerWord, Point } from '../pdf/textlayer';

export type OcrLang = 'deu' | 'eng';

export interface OcrPage {
  /** 'text' = the page already had text and was left alone. */
  kind: 'ocr' | 'text';
  text: string;
  words: LayerWord[];
}

export class CancelledError extends Error {}

const DPI = 300;
const MAX_PIXELS = 16e6;
/** Pages read with less certainty than this may lie on their side or upside down. */
const SURE = 60;
/** Below this it is noise or a picture. Real text scores around 90, noise below 40. */
const NOISE = 45;
const WORD_NOISE = 30;

/** Recognises all pages of a PDF that have no text yet. */
export async function recognizePdf(
  pdf: PDFDocumentProxy,
  opts: { langs: OcrLang[]; signal: AbortSignal; onPage: (done: number, total: number) => void },
): Promise<OcrPage[]> {
  const { signal } = opts;
  const out: OcrPage[] = [];
  const todo: number[] = [];
  for (let i = 0; i < pdf.numPages; i++) {
    if (signal.aborted) throw new CancelledError();
    const text = await existingText(await pdf.getPage(i + 1));
    if (text === null) todo.push(i);
    else out[i] = { kind: 'text', text, words: [] };
  }
  if (!todo.length) return out;

  let done = 0;
  const total = todo.length;
  const turns = [90, 270, 180];
  opts.onPage(0, total);
  const workers: Worker[] = [];
  const cancelled = new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(new CancelledError()), { once: true }));
  cancelled.catch(() => undefined);
  const lane = async () => {
    const worker = await startWorker(opts.langs);
    workers.push(worker);
    if (signal.aborted) throw new CancelledError();
    for (let i = todo.shift(); i !== undefined; i = todo.shift()) {
      const page = await pdf.getPage(i + 1);
      out[i] = await recognizePage(worker, page, turns);
      page.cleanup();
      if (signal.aborted) throw new CancelledError();
      opts.onPage(++done, total);
    }
  };
  const lanes = Array.from({ length: Math.min(todo.length, laneCount()) }, lane);
  try {
    await Promise.race([Promise.all(lanes), cancelled]);
  } finally {
    todo.length = 0;
    const stop = () => workers.splice(0).forEach((w) => void w.terminate());
    stop();
    void Promise.allSettled(lanes).then(stop); // one may still have been starting
  }
  return out;
}

/** Pages read at the same time. Each needs a few hundred MB, too much for phones. */
function laneCount(): number {
  if (matchMedia('(pointer: coarse)').matches) return 1;
  return Math.min(3, Math.max(1, Math.floor((navigator.hardwareConcurrency || 2) / 2)));
}

async function startWorker(langs: OcrLang[]): Promise<Worker> {
  const abs = (path: string) => new URL(path, document.baseURI).href;
  const worker = await createWorker(langs, OEM.LSTM_ONLY, {
    workerPath: abs(workerUrl),
    corePath: abs(coreUrl),
    langPath: abs('ocr'),
    workerBlobURL: false,
    cacheMethod: 'none', // the browser and the service worker already keep the files
    errorHandler: () => undefined, // errors also reject the promises
  });
  await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO, user_defined_dpi: String(DPI) });
  return worker;
}

/** Text of a page that needs no recognition, or null for scans. */
async function existingText(page: PDFPageProxy): Promise<string | null> {
  let text = '';
  for (const item of (await page.getTextContent()).items) {
    if ('str' in item) text += item.str + (item.hasEOL ? '\n' : '');
  }
  const length = text.replace(/\s/g, '').length;
  if (length === 0) return null;
  if (length >= 40) return text.trim();
  // A few characters over a picture: a scan with a stamped page number.
  const { OPS } = pdfjsLib;
  const pictures: number[] = [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject];
  return (await page.getOperatorList()).fnArray.some((fn) => pictures.includes(fn)) ? null : text.trim();
}

interface Reading {
  words: { text: string; from: Point; to: Point; size: number }[];
  text: string;
  /** Average certainty in percent. */
  confidence: number;
  /** Most of the text runs up or down the page. */
  sideways: boolean;
}

/** `turns` are the angles to try, the likeliest first; the one that fits moves to the front. */
async function recognizePage(worker: Worker, page: PDFPageProxy, turns: number[]): Promise<OcrPage> {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(DPI / 72, Math.sqrt(MAX_PIXELS / (base.width * base.height)));
  const canvas = await renderPage(page, scale);
  const { width: w, height: h } = canvas;
  let best = await read(worker, canvas);
  let turn = 0;
  if (best.sideways || best.confidence < SURE) {
    // Half the size is enough to see which way up the page is.
    for (const angle of turns.filter((a) => a !== 180 || !best.sideways)) {
      const trial = await readTurned(worker, canvas, angle, 0.5);
      if (trial.sideways || trial.confidence < SURE) continue;
      best = await readTurned(worker, canvas, angle, 1);
      turn = angle;
      break;
    }
  }
  if (turn) turns.sort((a, b) => Number(b === turn) - Number(a === turn));
  canvas.width = canvas.height = 0;
  if (best.confidence < NOISE) return { kind: 'ocr', text: '', words: [] };
  // From the (turned) picture back to the picture, then to the page.
  const viewport = page.getViewport({ scale });
  const toPage = ([x, y]: Point): Point => {
    if (turn === 90) [x, y] = [y, h - x];
    else if (turn === 180) [x, y] = [w - x, h - y];
    else if (turn === 270) [x, y] = [w - y, x];
    return viewport.convertToPdfPoint(x, y) as Point;
  };
  return {
    kind: 'ocr',
    text: best.text.trim(),
    words: best.words.map((word) => ({ text: word.text, from: toPage(word.from), to: toPage(word.to), size: word.size / scale })),
  };
}

async function read(worker: Worker, canvas: HTMLCanvasElement): Promise<Reading> {
  const { data } = await worker.recognize(canvas, {}, { text: true, blocks: true });
  const words: Reading['words'] = [];
  let [sum, letters, level] = [0, 0, 0];
  for (const line of (data.blocks ?? []).flatMap((b) => b.paragraphs).flatMap((p) => p.lines)) {
    // Tesseract also reads lines that run up or down the page.
    const { x0, y0, x1, y1 } = line.bbox;
    const upright = x1 - x0 >= y1 - y0 || line.text.trim().length < 3;
    // Level, even if the scan is slightly tilted: PDF readers mix up the
    // letters of neighbouring lines when the text itself is tilted.
    const y = (line.baseline.y0 + line.baseline.y1) / 2;
    for (const { text: raw, confidence, bbox } of line.words) {
      const text = raw.trim();
      if (!text) continue;
      sum += confidence * text.length;
      letters += text.length;
      if (upright) level += text.length;
      if (confidence < WORD_NOISE) continue;
      words.push(
        upright
          ? { text, from: [bbox.x0, y], to: [bbox.x1, y], size: line.rowAttributes.rowHeight || y1 - y0 }
          : { text, from: [x1, bbox.y1], to: [x1, bbox.y0], size: x1 - x0 },
      );
    }
  }
  return { words, text: data.text, confidence: letters ? sum / letters : 0, sideways: level * 2 < letters };
}

/** Reads a copy of the picture that is turned clockwise and scaled. */
async function readTurned(worker: Worker, src: HTMLCanvasElement, angle: number, scale: number): Promise<Reading> {
  const canvas = document.createElement('canvas');
  const [w, h] = angle % 180 ? [src.height, src.width] : [src.width, src.height];
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const g = canvas.getContext('2d', { alpha: false })!;
  g.imageSmoothingQuality = 'high';
  g.translate(canvas.width / 2, canvas.height / 2);
  g.rotate((angle * Math.PI) / 180);
  g.scale(scale, scale);
  g.drawImage(src, -src.width / 2, -src.height / 2);
  const reading = await read(worker, canvas);
  canvas.width = canvas.height = 0;
  return reading;
}
