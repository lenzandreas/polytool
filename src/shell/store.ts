// The files the user is working with, shared by all tools.
import type { FormatDef } from '../engines/types';
import { detectFormat } from '../engines/formats';

export interface WorkFile {
  id: number;
  file: File;
  format?: FormatDef;
}

let files: WorkFile[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((fn) => fn());

export const getFiles = (): readonly WorkFile[] => files;

export function onFilesChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export async function addFiles(list: Iterable<File>): Promise<WorkFile[]> {
  // Folders dropped onto the page show up as empty files without a type.
  const usable = [...list].filter((f) => f.size > 0 || f.type);
  const added = await Promise.all(usable.map(async (file) => ({ id: nextId++, file, format: await detectFormat(file) })));
  if (added.length) {
    files = [...files, ...added];
    changed();
  }
  return added;
}

export function removeFile(file: WorkFile): void {
  files = files.filter((f) => f !== file);
  changed();
}

export function clearFiles(): void {
  files = [];
  changed();
}

/** Swaps the whole list, e.g. for the results of a tool. */
export async function replaceFiles(list: File[]): Promise<void> {
  files = [];
  await addFiles(list);
}
