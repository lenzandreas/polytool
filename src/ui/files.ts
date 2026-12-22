import type { OutFile } from '../engines/types';

export async function readBytes(file: File): Promise<Uint8Array> {
  return new Uint8Array(await file.arrayBuffer());
}

/** File name without extension, safe to use in a file name. */
export function stem(name: string): string {
  return name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_') || 'document';
}

export function ensurePdf(name: string): string {
  const n = name.trim() || 'document.pdf';
  return /\.pdf$/i.test(n) ? n : `${n}.pdf`;
}

export function pdfFile(bytes: Uint8Array, name: string): OutFile {
  return { name, blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/pdf' }) };
}
