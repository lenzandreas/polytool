import type { EditRecipe } from '../editor/recipe';

export type Category = 'image' | 'document' | 'data' | 'video' | 'audio';

export interface FormatDef {
  id: string;
  label: string;
  ext: string[];
  mime: string;
  category: Category;
}

export interface Options {
  quality: number; // 1..100 for lossy image codecs
  resizeMode: 'none' | 'percent' | 'dims';
  percent: number;
  width: number | null;
  height: number | null;
  audioBitrate: number; // kbps
  videoQuality: 'high' | 'medium' | 'low';
  trimStart: string; // "" or seconds / hh:mm:ss
  trimEnd: string;
  pdfDpi: number;
  /** Leave out location, date, camera and so on when saving photos. */
  removeHidden: boolean;
}

export const defaultOptions: Options = {
  quality: 85,
  resizeMode: 'none',
  percent: 50,
  width: null,
  height: null,
  audioBitrate: 192,
  videoQuality: 'medium',
  trimStart: '',
  trimEnd: '',
  pdfDpi: 150,
  removeHidden: false,
};

export interface OutFile {
  name: string;
  blob: Blob;
  /** Hidden data of the photo (date, location…) could not be taken over. */
  dataLost?: boolean;
}

export type Progress = (fraction: number, message?: string) => void;

export interface Converter {
  /** Target format ids reachable from the given input format id. */
  targets(from: string): string[];
  convert(file: File, from: string, to: string, opts: Options, progress: Progress, edit?: EditRecipe): Promise<OutFile[]>;
}

export class ConvertError extends Error {}
