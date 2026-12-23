// Does the calculations away from the page, so it stays usable meanwhile.
import type { Pixels } from '../ink';
import { packBits } from './bits.ts';
import { cleanPage, type Look } from './clean.ts';
import { findPage } from './find.ts';
import type { Quad } from './geometry.ts';
import { cutOut } from './warp.ts';

export type Job =
  | { kind: 'find'; photo: Pixels }
  | { kind: 'page'; photo: Pixels; quad: Quad; look: Look; maxPixels: number }
  | { kind: 'bits'; photo: Pixels; quad: Quad; maxPixels: number };

const worker = self as unknown as { onmessage: (e: MessageEvent<{ id: number; job: Job }>) => void; postMessage: (data: unknown, transfer?: Transferable[]) => void };

worker.onmessage = ({ data: { id, job } }) => {
  try {
    if (job.kind === 'find') return worker.postMessage({ id, value: findPage(job.photo) });
    const page = cutOut(job.photo, job.quad, job.maxPixels);
    cleanPage(page, job.kind === 'bits' ? 'bw' : job.look);
    if (job.kind === 'page') return worker.postMessage({ id, value: page }, [page.data.buffer]);
    const packed = packBits(page);
    worker.postMessage({ id, value: packed }, [packed.bits.buffer]);
  } catch (err) {
    worker.postMessage({ id, error: err instanceof Error ? err.message : String(err) });
  }
};
