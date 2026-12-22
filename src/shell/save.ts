// Saving results: one file, a ZIP, or straight into a folder.
import type { OutFile } from '../engines/types';
import { getLang } from '../i18n/index.ts';
import { st } from '../i18n/shell.ts';
import { toast } from './toast.ts';

export function formatBytes(n: number): string {
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i && n < 10 ? 1 : 0).replace('.', getLang() === 'de' ? ',' : '.')} ${units[i]}`;
}

/** Starts a download of in-memory data. Nothing is sent anywhere. */
export function saveBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  document.body.append(a);
  a.click();
  a.remove();
  // Large files can take a while to start, so keep the address valid for a bit.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Adds " (1)", " (2)", … before the extension until the name is free. */
async function freeName(name: string, taken: (n: string) => boolean | Promise<boolean>): Promise<string> {
  let candidate = name;
  for (let i = 1; await taken(candidate); i++) candidate = name.replace(/(\.[^.]+)?$/, ` (${i})$1`);
  return candidate;
}

async function zip(files: OutFile[]): Promise<Blob> {
  const { zip: fzip } = await import('fflate');
  const entries: Record<string, [Uint8Array, { level: 0 | 6 }]> = {};
  for (const f of files) {
    const name = await freeName(f.name, (n) => n in entries);
    // Already-compressed formats are stored as they are to save time.
    const compressible = /\.(txt|csv|tsv|json|xml|yaml|toml|html|md|svg|bmp|wav|tiff)$/i.test(name);
    entries[name] = [new Uint8Array(await f.blob.arrayBuffer()), { level: compressible ? 6 : 0 }];
  }
  return new Promise((resolve, reject) =>
    fzip(entries, (err, data) => (err ? reject(err) : resolve(new Blob([data as BlobPart], { type: 'application/zip' })))),
  );
}

/** Saves one file as it is and several as a ZIP. */
export async function saveFiles(files: OutFile[], zipName: string): Promise<void> {
  if (files.length === 1) saveBlob(files[0].blob, files[0].name);
  else if (files.length) saveBlob(await zip(files), zipName);
}

type DirPicker = (opts?: { mode?: 'read' | 'readwrite'; id?: string }) => Promise<FileSystemDirectoryHandle>;
const showDirectoryPicker = (globalThis as { showDirectoryPicker?: DirPicker }).showDirectoryPicker;

/** Chrome, Edge and Opera can write into a folder the user picks. */
export const canSaveToFolder = !!showDirectoryPicker;

export async function saveToFolder(files: OutFile[]): Promise<void> {
  if (!showDirectoryPicker || !files.length) return;
  try {
    const dir = await showDirectoryPicker({ mode: 'readwrite', id: 'polytool-output' });
    const exists = (n: string) => dir.getFileHandle(n).then(() => true, () => false);
    for (const out of files) {
      // Never overwrite existing files.
      const name = await freeName(out.name, exists);
      const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await writable.write(out.blob);
      await writable.close();
    }
    toast(st('savedToFolder', { n: files.length, dir: dir.name }));
  } catch (e) {
    if ((e as Error).name !== 'AbortError') toast(st('folderError', { msg: (e as Error).message }), true);
  }
}
