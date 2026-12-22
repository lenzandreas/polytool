import { PDFArray, PDFDict, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, decodePDFRawStream, type PDFDocument } from 'pdf-lib';

/** Transformation matrix [a b c d e f] as used in PDF content streams. */
export type Matrix = [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** m × n: first apply m, then n. */
export function multiply(m: Matrix, n: Matrix): Matrix {
  return [
    m[0] * n[0] + m[1] * n[2],
    m[0] * n[1] + m[1] * n[3],
    m[2] * n[0] + m[3] * n[2],
    m[2] * n[1] + m[3] * n[3],
    m[4] * n[0] + m[5] * n[2] + n[4],
    m[4] * n[1] + m[5] * n[3] + n[5],
  ];
}

/** Largest size, in points, at which an image is drawn anywhere in the document. */
export interface Placement {
  width: number;
  height: number;
}

/**
 * Finds out how large every image XObject is drawn, by following the
 * `cm`, `q`, `Q` and `Do` operators of every page, including nested form
 * XObjects. Images used in several places get the largest size. Images
 * that are drawn only from places this does not look at (patterns,
 * annotation appearances, soft masks) are missing from the result.
 */
export function findPlacements(doc: PDFDocument): Map<PDFRef, Placement> {
  const result = new Map<PDFRef, Placement>();
  for (const page of doc.getPages()) {
    const node = page.node;
    const resources = node.Resources();
    const contents = node.Contents();
    let data: Uint8Array[] = [];
    if (contents instanceof PDFStream) data = [streamBytes(contents)];
    else if (contents instanceof PDFArray)
      data = contents.asArray().map((ref) => {
        const s = doc.context.lookup(ref);
        return s instanceof PDFStream ? streamBytes(s) : new Uint8Array();
      });
    const joined = concat(data);
    walk(doc, joined, resources, IDENTITY, result, new Set(), 0);
  }
  return result;
}

function walk(
  doc: PDFDocument,
  content: Uint8Array,
  resources: PDFDict | undefined,
  start: Matrix,
  result: Map<PDFRef, Placement>,
  active: Set<PDFRef>,
  depth: number,
): void {
  if (depth > 12) return;
  const xobjects = resources?.lookupMaybe(PDFName.of('XObject'), PDFDict);
  let ctm = start;
  const stack: Matrix[] = [];
  const operands: (number | string)[] = [];
  for (const tok of tokenize(content)) {
    if (tok.kind === 'num') operands.push(tok.value);
    else if (tok.kind === 'name') operands.push(tok.value);
    else if (tok.kind === 'other') operands.push(NaN);
    else {
      const op = tok.value;
      if (op === 'q') stack.push(ctm);
      else if (op === 'Q') ctm = stack.pop() ?? ctm;
      else if (op === 'cm' && operands.length >= 6) {
        const m = operands.slice(-6).map(Number) as Matrix;
        if (m.every(Number.isFinite)) ctm = multiply(m, ctm);
      } else if (op === 'Do' && typeof operands[operands.length - 1] === 'string' && xobjects) {
        const name = operands[operands.length - 1] as string;
        const ref = xobjects.get(PDFName.of(name));
        const obj = ref instanceof PDFRef ? doc.context.lookup(ref) : undefined;
        if (ref instanceof PDFRef && obj instanceof PDFStream) {
          const subtype = obj.dict.get(PDFName.of('Subtype'));
          if (subtype === PDFName.of('Image')) {
            const width = Math.hypot(ctm[0], ctm[1]);
            const height = Math.hypot(ctm[2], ctm[3]);
            const prev = result.get(ref);
            result.set(ref, { width: Math.max(width, prev?.width ?? 0), height: Math.max(height, prev?.height ?? 0) });
          } else if (subtype === PDFName.of('Form') && !active.has(ref)) {
            const matrix = readMatrix(obj.dict.lookupMaybe(PDFName.of('Matrix'), PDFArray));
            const inner = obj.dict.lookupMaybe(PDFName.of('Resources'), PDFDict) ?? resources;
            active.add(ref);
            try {
              walk(doc, streamBytes(obj), inner, multiply(matrix, ctm), result, active, depth + 1);
            } catch {
              /* unreadable form: ignore */
            }
            active.delete(ref);
          }
        }
      }
      operands.length = 0;
    }
  }
}

function readMatrix(arr: PDFArray | undefined): Matrix {
  if (!arr || arr.size() !== 6) return IDENTITY;
  const m = arr.asArray().map((x) => (x instanceof PDFNumber ? x.asNumber() : NaN));
  return m.every(Number.isFinite) ? (m as Matrix) : IDENTITY;
}

function streamBytes(stream: PDFStream): Uint8Array {
  if (stream instanceof PDFRawStream) {
    try {
      return decodePDFRawStream(stream).decode();
    } catch {
      return new Uint8Array();
    }
  }
  return stream.getContents();
}

function concat(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length + 1, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
    out[offset++] = 0x0a;
  }
  return out;
}

type Token = { kind: 'num'; value: number } | { kind: 'name'; value: string } | { kind: 'op'; value: string } | { kind: 'other' };

const isWhite = (c: number) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09 || c === 0x0c || c === 0x00;
const isDelim = (c: number) =>
  c === 0x28 || c === 0x29 || c === 0x3c || c === 0x3e || c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x2f || c === 0x25;

/** A small tokenizer for content streams: enough to follow operators and their operands. */
export function* tokenize(s: Uint8Array): Generator<Token> {
  let i = 0;
  const n = s.length;
  while (i < n) {
    const c = s[i];
    if (isWhite(c)) {
      i++;
    } else if (c === 0x25 /* % */) {
      while (i < n && s[i] !== 0x0a && s[i] !== 0x0d) i++;
    } else if (c === 0x28 /* ( */) {
      let level = 0;
      for (; i < n; i++) {
        if (s[i] === 0x5c /* \ */) i++;
        else if (s[i] === 0x28) level++;
        else if (s[i] === 0x29 && --level === 0) break;
      }
      i++;
      yield { kind: 'other' };
    } else if (c === 0x3c /* < */ && s[i + 1] === 0x3c) {
      i += 2;
      yield { kind: 'other' };
    } else if (c === 0x3e /* > */ && s[i + 1] === 0x3e) {
      i += 2;
      yield { kind: 'other' };
    } else if (c === 0x3c) {
      while (i < n && s[i] !== 0x3e) i++;
      i++;
      yield { kind: 'other' };
    } else if (c === 0x5b || c === 0x5d || c === 0x7b || c === 0x7d || c === 0x29 || c === 0x3e) {
      i++;
      yield { kind: 'other' };
    } else if (c === 0x2f /* / */) {
      let j = i + 1;
      while (j < n && !isWhite(s[j]) && !isDelim(s[j])) j++;
      yield { kind: 'name', value: decodeName(s.subarray(i + 1, j)) };
      i = j;
    } else {
      let j = i;
      while (j < n && !isWhite(s[j]) && !isDelim(s[j])) j++;
      const word = String.fromCharCode(...s.subarray(i, j));
      i = j;
      if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) {
        yield { kind: 'num', value: Number(word) };
      } else if (word === 'ID') {
        // Inline image data: skip binary bytes up to "EI" between white space.
        i++;
        while (i < n && !(isWhite(s[i - 1]) && s[i] === 0x45 && s[i + 1] === 0x49 && (i + 2 >= n || isWhite(s[i + 2])))) i++;
        i += 2;
        yield { kind: 'op', value: 'EI' };
      } else {
        yield { kind: 'op', value: word };
      }
    }
  }
}

function decodeName(bytes: Uint8Array): string {
  const raw = String.fromCharCode(...bytes);
  return raw.replace(/#([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}
