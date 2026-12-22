import type { Category, FormatDef } from './types';
import { decide, readEnds } from './detect.ts';

const f = (id: string, label: string, category: Category, mime: string, ext: string[] = [id]): FormatDef => ({
  id, label, category, mime, ext,
});

export const FORMATS: FormatDef[] = [
  // Images
  f('png', 'PNG', 'image', 'image/png'),
  f('jpg', 'JPG', 'image', 'image/jpeg', ['jpg', 'jpeg', 'jfif', 'jpe']),
  f('webp', 'WebP', 'image', 'image/webp'),
  f('avif', 'AVIF', 'image', 'image/avif'),
  f('gif', 'GIF', 'image', 'image/gif'),
  f('bmp', 'BMP', 'image', 'image/bmp', ['bmp', 'dib']),
  f('ico', 'ICO', 'image', 'image/x-icon', ['ico', 'cur']),
  f('tiff', 'TIFF', 'image', 'image/tiff', ['tiff', 'tif']),
  f('svg', 'SVG', 'image', 'image/svg+xml'),
  f('heic', 'HEIC', 'image', 'image/heic', ['heic', 'heif']),
  // Documents
  f('pdf', 'PDF', 'document', 'application/pdf'),
  f('docx', 'DOCX', 'document', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
  f('html', 'HTML', 'document', 'text/html', ['html', 'htm', 'xhtml']),
  f('md', 'Markdown', 'document', 'text/markdown', ['md', 'markdown', 'mdown']),
  f('txt', 'TXT', 'document', 'text/plain', ['txt', 'text', 'log']),
  // Data
  f('csv', 'CSV', 'data', 'text/csv'),
  f('tsv', 'TSV', 'data', 'text/tab-separated-values', ['tsv', 'tab']),
  f('xlsx', 'XLSX', 'data', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ['xlsx', 'xlsm']),
  f('xls', 'XLS', 'data', 'application/vnd.ms-excel'),
  f('ods', 'ODS', 'data', 'application/vnd.oasis.opendocument.spreadsheet'),
  f('json', 'JSON', 'data', 'application/json'),
  f('xml', 'XML', 'data', 'application/xml'),
  f('yaml', 'YAML', 'data', 'application/yaml', ['yaml', 'yml']),
  f('toml', 'TOML', 'data', 'application/toml'),
  // Video
  f('mp4', 'MP4', 'video', 'video/mp4', ['mp4', 'm4v']),
  f('webm', 'WebM', 'video', 'video/webm'),
  f('mov', 'MOV', 'video', 'video/quicktime', ['mov', 'qt']),
  f('mkv', 'MKV', 'video', 'video/x-matroska'),
  f('avi', 'AVI', 'video', 'video/x-msvideo'),
  f('wmv', 'WMV', 'video', 'video/x-ms-wmv'),
  f('flv', 'FLV', 'video', 'video/x-flv'),
  f('mpeg', 'MPEG', 'video', 'video/mpeg', ['mpeg', 'mpg', 'ts', 'mts', 'm2ts', 'vob']),
  f('3gp', '3GP', 'video', 'video/3gpp', ['3gp', '3g2']),
  f('ogv', 'OGV', 'video', 'video/ogg'),
  // Audio
  f('mp3', 'MP3', 'audio', 'audio/mpeg'),
  f('wav', 'WAV', 'audio', 'audio/wav'),
  f('ogg', 'OGG', 'audio', 'audio/ogg', ['ogg', 'oga']),
  f('opus', 'Opus', 'audio', 'audio/opus'),
  f('flac', 'FLAC', 'audio', 'audio/flac'),
  f('m4a', 'M4A', 'audio', 'audio/mp4', ['m4a', 'm4b']),
  f('aac', 'AAC', 'audio', 'audio/aac'),
  f('wma', 'WMA', 'audio', 'audio/x-ms-wma'),
  f('aiff', 'AIFF', 'audio', 'audio/aiff', ['aiff', 'aif', 'aifc']),
  f('amr', 'AMR', 'audio', 'audio/amr'),
];

export const byId = new Map(FORMATS.map((x) => [x.id, x]));

const byExt = new Map<string, FormatDef>();
for (const fmt of FORMATS) for (const e of fmt.ext) byExt.set(e, fmt);

const byMime = new Map(FORMATS.map((x) => [x.mime, x]));

export function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
}

export function baseName(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

/** Format of a file, judged by its content first and its name second. */
export async function detectFormat(file: File): Promise<FormatDef | undefined> {
  const hint = byExt.get(extOf(file.name)) ?? byMime.get(file.type);
  try {
    const [head, tail] = await readEnds(file);
    const id = decide(head, tail, hint?.id);
    return id ? byId.get(id) : undefined;
  } catch {
    return hint; // unreadable now; the tool will report the real problem
  }
}

export function fmt(id: string): FormatDef {
  const d = byId.get(id);
  if (!d) throw new Error(`Unknown format ${id}`);
  return d;
}

export const CATEGORIES: Category[] = ['image', 'document', 'data', 'video', 'audio'];
