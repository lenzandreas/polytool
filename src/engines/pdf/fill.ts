import { LineCapStyle, PDFAcroSignature, PDFName, StandardFonts, degrees, rgb, type PDFDocument, type PDFFont } from 'pdf-lib';
import { parsePdf, saveOutput } from './pdfdoc.ts';

export type InkColor = 'black' | 'blue';
export const INK: Record<InkColor, [number, number, number]> = { black: [0.07, 0.07, 0.09], blue: [0.06, 0.18, 0.55] };

/**
 * Where something sits on a page: its top left corner as the reader sees it,
 * in the page's own coordinates, the direction of its lines (degrees) and
 * how many page units one unit of its own size is.
 */
export interface Frame {
  x: number;
  y: number;
  angle: number;
  unit: number;
}

export type Placed = { page: number; frame: Frame } & (
  | { kind: 'text'; text: string; size: number; color: InkColor }
  | { kind: 'mark'; shape: MarkShape; size: number; color: InkColor }
  | { kind: 'image'; png: Uint8Array; width: number; height: number }
);

export type MarkShape = 'check' | 'cross';
/** Lines of the marks in a square with the side 1, y down. */
export const MARKS: Record<MarkShape, [number, number][][]> = {
  check: [[[0.12, 0.55], [0.4, 0.84], [0.9, 0.14]]],
  cross: [[[0.14, 0.14], [0.86, 0.86]], [[0.86, 0.14], [0.14, 0.86]]],
};
export const MARK_STROKE = 0.12;

export const LINE_HEIGHT = 1.2;
/** Distance from the top of a line to its baseline, as browsers lay out Arial and Helvetica. */
export const BASELINE = 0.947;

/** Loads the font for letters that the built-in PDF fonts do not have. */
export type FontLoader = () => Promise<Uint8Array>;

/**
 * Draws text, marks and pictures onto pages. `fields` are the values of text
 * fields that were just filled in; their looks are renewed if they contain
 * letters the usual form fonts do not have.
 */
export async function placeOnPdf(bytes: Uint8Array, placed: Placed[], loadFont: FontLoader, fields: ReadonlyMap<string, string> = new Map()): Promise<Uint8Array> {
  const doc = await parsePdf(bytes);
  const fonts = fontPicker(doc, loadFont);
  const pages = doc.getPages();
  const pictures = new Map<Uint8Array, Awaited<ReturnType<PDFDocument['embedPng']>>>();

  for (const item of placed) {
    const page = pages[item.page];
    const { x, y, angle, unit } = item.frame;
    const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
    /** From the item's own coordinates (right, down) to the page. */
    const at = (right: number, down: number) => ({ x: x + (right * cos + down * sin) * unit, y: y + (right * sin - down * cos) * unit });
    if (item.kind === 'text') {
      const color = rgb(...INK[item.color]);
      for (const [i, raw] of item.text.split('\n').entries()) {
        const line = raw.replace(/\t/g, '    ').normalize('NFC');
        if (!line.trim()) continue;
        const { font, text } = await fonts(line);
        page.drawText(text, { ...at(0, (i * LINE_HEIGHT + BASELINE) * item.size), size: item.size * unit, font, color, rotate: degrees(angle) });
      }
    } else if (item.kind === 'mark') {
      for (const line of MARKS[item.shape]) {
        for (let i = 1; i < line.length; i++) {
          const [a, b] = [line[i - 1], line[i]].map(([r, d]) => at(r * item.size, d * item.size));
          page.drawLine({ start: a, end: b, thickness: MARK_STROKE * item.size * unit, color: rgb(...INK[item.color]), lineCap: LineCapStyle.Round });
        }
      }
    } else {
      const image = pictures.get(item.png) ?? (await doc.embedPng(item.png));
      pictures.set(item.png, image);
      page.drawImage(image, { ...at(0, item.height), width: item.width * unit, height: item.height * unit, rotate: degrees(angle) });
    }
  }

  for (const [name, value] of fields) {
    const { font, special } = await fonts(value.replace(/\s+/g, ' '));
    if (!special) continue;
    doc.getForm().getTextField(name).updateAppearances(font);
    // Every field has its looks now. This flag would make readers draw them
    // again, with fonts that lack the letters.
    doc.catalog.getAcroForm()?.dict.delete(PDFName.of('NeedAppearances'));
  }
  return saveOutput(doc);
}

/** Helvetica where it has all letters, else a font that is embedded into the file. */
function fontPicker(doc: PDFDocument, loadFont: FontLoader): (text: string) => Promise<{ font: PDFFont; text: string; special: boolean }> {
  const cache = new Map<string, Promise<{ font: PDFFont; known: Set<number> }>>();
  const get = (key: string, make: () => Promise<PDFFont>) => {
    if (!cache.has(key)) cache.set(key, make().then((font) => ({ font, known: new Set(font.getCharacterSet()) })));
    return cache.get(key)!;
  };
  return async (text) => {
    const has = (known: Set<number>) => [...text].every((c) => known.has(c.codePointAt(0)!));
    const plain = await get('plain', () => doc.embedFont(StandardFonts.Helvetica));
    if (has(plain.known)) return { font: plain.font, text, special: false };
    const wide = await get('wide', async () => {
      const [{ default: fontkit }, data] = await Promise.all([import('@pdf-lib/fontkit'), loadFont()]);
      doc.registerFontkit(fontkit);
      return doc.embedFont(data);
    });
    if (!has(wide.known)) throw new MissingLettersError([...new Set([...text].filter((c) => !wide.known.has(c.codePointAt(0)!)))].join(' '));
    return { font: wide.font, text, special: true };
  };
}

/** The text has letters that none of the fonts can show, e.g. Chinese or emoji. */
export class MissingLettersError extends Error {}

export interface FormInfo {
  /** The file carries a digital signature, which any change makes invalid. */
  signed: boolean;
  /** Names of signature fields that are still empty. */
  unsigned: Set<string>;
}

/** Looks at the signature fields. Throws if the file cannot be changed at all. */
export async function readFormInfo(bytes: Uint8Array): Promise<FormInfo> {
  const doc = await parsePdf(bytes);
  const info: FormInfo = { signed: false, unsigned: new Set() };
  if (!doc.catalog.getAcroForm()) return info;
  for (const [field] of doc.catalog.getAcroForm()!.getAllFields()) {
    if (!(field instanceof PDFAcroSignature)) continue;
    if (field.V()) info.signed = true;
    else info.unsigned.add(field.getFullyQualifiedName() ?? '');
  }
  return info;
}
