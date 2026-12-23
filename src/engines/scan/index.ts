// Turns photos of paper into clean pages.
import type { Pixels } from '../ink';
import { decodeImage } from '../convert/image.ts';
import type { BitPage } from './bits.ts';
import type { Look } from './clean.ts';
import type { Quad } from './geometry.ts';
import type { Job } from './worker.ts';

/** 300 dpi on A4. */
export const PAGE_PIXELS = 2480 * 3508;
/** iPhones cannot handle larger canvases. */
const PHOTO_PIXELS = 16e6;

/** Reads a photo the right way up, at most `maxSide` pixels long. */
export async function readPhoto(file: File, format: string, maxSide = Infinity): Promise<Pixels> {
  const src = await decodeImage(file, format);
  const scale = Math.min(1, maxSide / Math.max(src.width, src.height), Math.sqrt(PHOTO_PIXELS / (src.width * src.height)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(src.width * scale));
  canvas.height = Math.max(1, Math.round(src.height * scale));
  const g = canvas.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high';
  g.fillStyle = '#fff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(src, 0, 0, canvas.width, canvas.height);
  if ('close' in src) src.close();
  const { data, width, height } = g.getImageData(0, 0, canvas.width, canvas.height);
  canvas.width = canvas.height = 0;
  return { data, width, height };
}

export function toCanvas({ data, width, height }: Pixels): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.getContext('2d')!.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  return canvas;
}

export class Scanner {
  private worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  private waiting = new Map<number, { resolve: (v: never) => void; reject: (e: Error) => void }>();
  private next = 0;

  constructor() {
    this.worker.onmessage = (e: MessageEvent<{ id: number; value?: never; error?: string }>) => {
      const { id, value, error } = e.data;
      const job = this.waiting.get(id);
      this.waiting.delete(id);
      if (error === undefined) job?.resolve(value as never);
      else job?.reject(new Error(error));
    };
    this.worker.onerror = (e) => {
      for (const job of this.waiting.values()) job.reject(new Error(e.message || 'scan worker'));
      this.waiting.clear();
    };
  }

  /** The corners of the page as fractions of the photo's size, or null if it is not clear where it is. */
  find(photo: Pixels): Promise<Quad | null> {
    return this.run({ kind: 'find', photo });
  }
  page(photo: Pixels, quad: Quad, look: Look, maxPixels: number): Promise<Pixels> {
    return this.run({ kind: 'page', photo, quad, look, maxPixels });
  }
  bits(photo: Pixels, quad: Quad, maxPixels: number): Promise<BitPage> {
    return this.run({ kind: 'bits', photo, quad, maxPixels });
  }
  close(): void {
    this.worker.terminate();
  }

  private run<T>(job: Job): Promise<T> {
    return new Promise((resolve, reject) => {
      const id = this.next++;
      this.waiting.set(id, { resolve, reject });
      this.worker.postMessage({ id, job });
    });
  }
}
