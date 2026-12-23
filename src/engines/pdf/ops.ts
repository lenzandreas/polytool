import { PDFDocument, StandardFonts, concatTransformationMatrix, degrees, drawObject, popGraphicsState, pushGraphicsState, rgb, type PDFDict, type PDFPage } from 'pdf-lib';
import type { BitPage } from '../scan/bits';
import { assemble, createOutput, loadPdf, saveOutput, type PageRef } from './pdfdoc.ts';

/** Merges whole documents (or selected pages of them) in order. */
export async function mergePdfs(files: { bytes: Uint8Array; pages?: number[] }[]): Promise<Uint8Array> {
  const docs = await Promise.all(files.map((f) => loadPdf(f.bytes)));
  const pages: PageRef[] = [];
  docs.forEach((doc, source) => {
    const indexes = files[source].pages ?? doc.getPageIndices();
    for (const page of indexes) pages.push({ source, page });
  });
  return saveOutput(await assemble(docs, pages));
}

/** Creates one PDF per group of zero-based page indexes. */
export async function splitPdf(bytes: Uint8Array, groups: number[][]): Promise<Uint8Array[]> {
  const out: Uint8Array[] = [];
  for (const group of groups) {
    // Load a fresh copy per part, so nothing is shared between the parts.
    const doc = await loadPdf(bytes);
    out.push(await saveOutput(await assemble([doc], group.map((page) => ({ source: 0, page })))));
  }
  return out;
}

/** Builds a PDF from an arbitrary page list taken from several sources. */
export async function buildPdf(sources: Uint8Array[], pages: PageRef[]): Promise<Uint8Array> {
  const docs = await Promise.all(sources.map((b) => loadPdf(b)));
  return saveOutput(await assemble(docs, pages));
}

export async function getPageCount(bytes: Uint8Array): Promise<number> {
  return (await loadPdf(bytes)).getPageCount();
}

// ---------------------------------------------------------------- images

export type PageSize = 'fit' | 'trim' | 'a4' | 'letter';

export type ImageInput = { bytes: Uint8Array; kind: 'png' | 'jpg' } | (BitPage & { kind: 'bits' });

const SIZES: Record<'a4' | 'letter', [number, number]> = {
  a4: [595.28, 841.89],
  letter: [612, 792],
};

/**
 * Puts each image on its own page. With 'fit' the page has the image's
 * size (at 96 dpi), with 'trim' it has the image's shape and is as large as
 * an A4 page allows; otherwise the image is scaled into the page with a
 * margin, and the page turns landscape for wide images.
 */
export async function imagesToPdf(images: ImageInput[], size: PageSize, marginPt = 28): Promise<Uint8Array> {
  const out = await createOutput();
  for (const img of images) {
    const { width, height, draw } = await embed(out, img);
    const w = (width * 72) / 96;
    const h = (height * 72) / 96;
    if (size === 'fit') {
      draw(out.addPage([w, h]), 0, 0, w, h);
      continue;
    }
    let [pw, ph] = SIZES[size === 'trim' ? 'a4' : size];
    if (w > h) [pw, ph] = [ph, pw];
    if (size === 'trim') {
      const scale = Math.min(pw / w, ph / h);
      draw(out.addPage([w * scale, h * scale]), 0, 0, w * scale, h * scale);
      continue;
    }
    const scale = Math.min((pw - 2 * marginPt) / w, (ph - 2 * marginPt) / h, 1e9);
    const dw = w * scale;
    const dh = h * scale;
    draw(out.addPage([pw, ph]), (pw - dw) / 2, (ph - dh) / 2, dw, dh);
  }
  return saveOutput(out);
}

interface Embedded {
  width: number;
  height: number;
  draw: (page: PDFPage, x: number, y: number, width: number, height: number) => void;
}

async function embed(doc: PDFDocument, img: ImageInput): Promise<Embedded> {
  if (img.kind !== 'bits') {
    const image = img.kind === 'png' ? await doc.embedPng(img.bytes) : await doc.embedJpg(img.bytes);
    return { width: image.width, height: image.height, draw: (page, x, y, width, height) => page.drawImage(image, { x, y, width, height }) };
  }
  // pdf-lib would store every pixel as three bytes.
  const ref = doc.context.register(
    doc.context.stream(img.bits, {
      Type: 'XObject',
      Subtype: 'Image',
      Width: img.width,
      Height: img.height,
      ColorSpace: 'DeviceGray',
      BitsPerComponent: 1,
      Filter: 'FlateDecode',
      DecodeParms: { Predictor: 15, Colors: 1, Columns: img.width, BitsPerComponent: 1 },
    }),
  );
  return {
    width: img.width,
    height: img.height,
    draw: (page, x, y, width, height) =>
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(width, 0, 0, height, x, y), drawObject(page.node.newXObject('Image', ref)), popGraphicsState()),
  };
}

// ---------------------------------------------------------- page numbers

export type NumberPosition = 'bottom-center' | 'bottom-right' | 'bottom-left' | 'top-center' | 'top-right' | 'top-left';

export interface PageNumberOptions {
  position: NumberPosition;
  /** Text pattern, {n} is the page number and {total} the page count. */
  pattern: string;
  startAt: number;
  fontSize: number;
  /** Zero-based indexes of pages that get a number; all if omitted. */
  pages?: number[];
}

/** Adds page numbers that read upright however a page is rotated. */
export async function addPageNumbers(bytes: Uint8Array, opts: PageNumberOptions): Promise<Uint8Array> {
  const src = await loadPdf(bytes);
  const out = await assemble([src], src.getPageIndices().map((page) => ({ source: 0, page })));
  const font = await out.embedFont(StandardFonts.Helvetica);
  const pages = out.getPages();
  const targets = new Set(opts.pages ?? pages.map((_, i) => i));
  const total = targets.size;
  let n = opts.startAt;
  pages.forEach((page, i) => {
    if (!targets.has(i)) return;
    const text = opts.pattern.replaceAll('{n}', String(n)).replaceAll('{total}', String(opts.startAt + total - 1));
    n++;
    const box = page.getCropBox();
    const rot = page.getRotation().angle % 360;
    // Size of the page as the reader sees it.
    const vw = rot === 90 || rot === 270 ? box.height : box.width;
    const vh = rot === 90 || rot === 270 ? box.width : box.height;
    const tw = font.widthOfTextAtSize(text, opts.fontSize);
    const margin = Math.max(18, opts.fontSize * 1.5);
    const [hpos] = opts.position.split('-').slice(1);
    const top = opts.position.startsWith('top');
    const vx = hpos === 'left' ? margin : hpos === 'right' ? vw - margin - tw : (vw - tw) / 2;
    const vy = top ? vh - margin - opts.fontSize * 0.75 : margin;
    // Map the visual point back to the page's own coordinate system.
    let x: number;
    let y: number;
    if (rot === 90) [x, y] = [box.width - vy, vx];
    else if (rot === 180) [x, y] = [box.width - vx, box.height - vy];
    else if (rot === 270) [x, y] = [vy, box.height - vx];
    else [x, y] = [vx, vy];
    page.drawText(text, {
      x: box.x + x,
      y: box.y + y,
      size: opts.fontSize,
      font,
      color: rgb(0.1, 0.1, 0.1),
      rotate: degrees(rot),
    });
  });
  return saveOutput(out);
}

// --------------------------------------------------------------- metadata

export interface Metadata {
  title: string;
  author: string;
  subject: string;
  keywords: string;
  creator: string;
  producer: string;
  created?: Date;
  modified?: Date;
}

export async function readMetadata(bytes: Uint8Array): Promise<Metadata> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  return {
    title: doc.getTitle() ?? '',
    author: doc.getAuthor() ?? '',
    subject: doc.getSubject() ?? '',
    keywords: doc.getKeywords() ?? '',
    creator: doc.getCreator() ?? '',
    producer: doc.getProducer() ?? '',
    created: doc.getCreationDate(),
    modified: doc.getModificationDate(),
  };
}

/**
 * Writes a fresh copy with only the given document properties. Hidden
 * XMP metadata, bookmarks, attachments and earlier revisions are dropped.
 * Empty fields are left out entirely.
 */
export async function writeMetadata(bytes: Uint8Array, meta: Partial<Metadata>): Promise<Uint8Array> {
  const src = await loadPdf(bytes);
  const out = await assemble([src], src.getPageIndices().map((page) => ({ source: 0, page })));
  // pdf-lib has no public API to empty the info dictionary.
  const info = (out as unknown as { getInfoDict(): PDFDict }).getInfoDict();
  for (const key of info.keys()) info.delete(key);
  if (meta.title) out.setTitle(meta.title);
  if (meta.author) out.setAuthor(meta.author);
  if (meta.subject) out.setSubject(meta.subject);
  if (meta.keywords) out.setKeywords(meta.keywords.split(/\s*[,;]\s*/).filter(Boolean));
  if (meta.creator) out.setCreator(meta.creator);
  if (meta.producer) out.setProducer(meta.producer);
  if (meta.created) out.setCreationDate(meta.created);
  if (meta.modified) out.setModificationDate(meta.modified);
  return saveOutput(out);
}
