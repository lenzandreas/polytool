import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import { askPassword } from '../ask.ts';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

export { pdfjsLib };
export type { PDFDocumentProxy, PDFPageProxy };

/** Absolute URL of a folder that ships next to index.html. */
function assetUrl(path: string): string {
  return new URL(path, document.baseURI).href;
}

export class PasswordRequiredError extends Error {
  constructor(public readonly wrongPassword: boolean) {
    super(wrongPassword ? 'Wrong password' : 'Password required');
  }
}

/**
 * Opens a PDF with pdf.js. The bytes are copied first because pdf.js
 * transfers the buffer to its worker.
 */
export async function openWithPdfJs(bytes: Uint8Array, password?: string): Promise<PDFDocumentProxy> {
  const task = pdfjsLib.getDocument({
    data: bytes.slice(),
    password,
    standardFontDataUrl: assetUrl('pdfjs/standard_fonts/'),
    cMapUrl: assetUrl('pdfjs/cmaps/'),
    cMapPacked: true,
    wasmUrl: assetUrl('pdfjs/wasm/'),
    iccUrl: assetUrl('pdfjs/iccs/'),
    enableXfa: false,
  });
  try {
    return await task.promise;
  } catch (err) {
    if (err && typeof err === 'object' && (err as { name?: string }).name === 'PasswordException') {
      const code = (err as { code?: number }).code;
      throw new PasswordRequiredError(code === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD);
    }
    throw err;
  }
}

/** Opens a PDF and asks for its password if it needs one. */
export async function openAskingPassword(bytes: Uint8Array, name: string): Promise<PDFDocumentProxy> {
  let password: string | undefined;
  for (;;) {
    try {
      return await openWithPdfJs(bytes, password);
    } catch (err) {
      if (!(err instanceof PasswordRequiredError)) throw err;
      const answer = await askPassword(name, err.wrongPassword);
      if (answer === null) throw err;
      password = answer;
    }
  }
}

/** Renders pages (all by default) to picture files, one per page. */
export async function pagesToImages(
  pdf: PDFDocumentProxy,
  opts: {
    pages?: number[];
    dpi: number;
    stem: string;
    ext: string;
    encode: (canvas: HTMLCanvasElement) => Promise<Blob>;
    onPage?: (done: number, total: number) => void;
  },
): Promise<{ name: string; blob: Blob }[]> {
  const indexes = opts.pages ?? [...Array(pdf.numPages).keys()];
  const digits = String(pdf.numPages).length;
  const out: { name: string; blob: Blob }[] = [];
  for (const [k, i] of indexes.entries()) {
    opts.onPage?.(k, indexes.length);
    const page = await pdf.getPage(i + 1);
    const canvas = await renderPage(page, opts.dpi / 72);
    page.cleanup();
    const suffix = pdf.numPages > 1 ? `-${String(i + 1).padStart(digits, '0')}` : '';
    out.push({ name: `${opts.stem}${suffix}.${opts.ext}`, blob: await opts.encode(canvas) });
    canvas.width = canvas.height = 0; // free the memory right away
  }
  opts.onPage?.(indexes.length, indexes.length);
  return out;
}

/**
 * Renders a page into a new canvas. `scale` is pixels per PDF point
 * (1 = 72 dpi). Page rotation is applied, so the canvas shows the page the
 * way a viewer shows it. Annotations with an appearance (including filled
 * form fields) are painted into the canvas too; `withoutFields` leaves out
 * the fields that can be filled in.
 */
export async function renderPage(page: PDFPageProxy, scale: number, opts: { withoutFields?: boolean } = {}): Promise<HTMLCanvasElement> {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Canvas not available');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({
    canvas,
    canvasContext: ctx,
    viewport,
    annotationMode: opts.withoutFields ? pdfjsLib.AnnotationMode.ENABLE_FORMS : pdfjsLib.AnnotationMode.ENABLE,
  }).promise;
  return canvas;
}

/** Renders a page so that it fits into `maxWidth` CSS pixels (sharp on HiDPI). */
export async function renderThumbnail(page: PDFPageProxy, maxWidth: number): Promise<HTMLCanvasElement> {
  const base = page.getViewport({ scale: 1 });
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const scale = (maxWidth / base.width) * ratio;
  const canvas = await renderPage(page, scale);
  canvas.style.width = `${Math.round(canvas.width / ratio)}px`;
  canvas.style.height = `${Math.round(canvas.height / ratio)}px`;
  return canvas;
}
