import { PDFOperator, PDFOperatorNames, StandardFonts, type PDFFont } from 'pdf-lib';
import { parsePdf, saveOutput } from './pdfdoc.ts';

export type Point = [number, number];

/** A recognised word. Positions are in the page's own coordinates (points, y up). */
export interface LayerWord {
  text: string;
  /** Start and end of the word on its baseline, in reading direction. */
  from: Point;
  to: Point;
  /** Font size, roughly the height of the line. */
  size: number;
}

/**
 * Puts invisible text over pages, so scans can be searched and copied from.
 * `pages[i]` belongs to page i; pages without words are not touched, and
 * everything else in the file stays as it is.
 */
export async function addTextLayer(bytes: Uint8Array, pages: (LayerWord[] | undefined)[]): Promise<Uint8Array> {
  const doc = await parsePdf(bytes);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const clean = cleaner(font);
  const ctx = doc.context;
  doc.getPages().forEach((page, i) => {
    const ops: PDFOperator[] = [];
    for (const word of pages[i] ?? []) {
      const text = clean(word.text);
      const [dx, dy] = [word.to[0] - word.from[0], word.to[1] - word.from[1]];
      const length = Math.hypot(dx, dy);
      if (!text || !(length > 0) || !(word.size > 0)) continue;
      const stretch = 1 / font.widthOfTextAtSize(text, 1);
      const up = word.size / length;
      const matrix = [dx * stretch, dy * stretch, -dy * up, dx * up, ...word.from].map((n) => String(Math.round(n * 1e4) / 1e4));
      ops.push(
        PDFOperator.of(PDFOperatorNames.SetTextMatrix, matrix),
        // The space keeps words apart when they are copied.
        PDFOperator.of(PDFOperatorNames.ShowText, [font.encodeText(`${text} `)]),
      );
    }
    if (!ops.length) return;
    const key = page.node.newFontDictionary('PolyToolOCR', font.ref);
    const stream = ctx.contentStream([
      PDFOperator.of(PDFOperatorNames.BeginText),
      PDFOperator.of(PDFOperatorNames.SetTextRenderingMode, ['3']),
      PDFOperator.of(PDFOperatorNames.SetFontAndSize, [key, '1']),
      ...ops,
      PDFOperator.of(PDFOperatorNames.EndText),
    ]);
    // Undo whatever the page's own content does to the coordinates.
    page.node.wrapContentStreams(ctx.getPushGraphicsStateContentStream(), ctx.getPopGraphicsStateContentStream());
    page.node.addContentStream(ctx.register(stream));
  });
  return saveOutput(doc);
}

/** Keeps the characters the font has; they cover German and English. */
function cleaner(font: PDFFont): (text: string) => string {
  const known = new Set(font.getCharacterSet());
  return (text) =>
    [...text.normalize('NFC')]
      .flatMap((c) => (known.has(c.codePointAt(0)!) ? [c] : [...c.normalize('NFKC')].filter((d) => known.has(d.codePointAt(0)!))))
      .join('')
      .trim();
}
