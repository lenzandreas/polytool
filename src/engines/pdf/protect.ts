// Adds and removes PDF passwords with qpdf.
import { InvalidPdfError } from './errors.ts';
import { PasswordRequiredError, openWithPdfJs } from './pdfjs.ts';
import { decryptArgs, encryptArgs, passwordForms, type Limits } from './qpdf-args.ts';

/** Thrown if a result is not what it should be; it is not handed out then. */
export class CheckFailedError extends Error {}

function qpdf(bytes: Uint8Array, args: string[], password?: string): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./qpdf-worker.ts', import.meta.url), { type: 'module' });
    const done = (finish: () => void) => {
      worker.terminate();
      finish();
    };
    worker.onmessage = (e: MessageEvent<{ out?: Uint8Array; error?: string }>) =>
      done(() => (e.data.out ? resolve(e.data.out) : reject(new InvalidPdfError(e.data.error))));
    worker.onerror = (e) => done(() => reject(new Error(e.message || 'qpdf could not be loaded')));
    worker.postMessage({ bytes, args, passwords: password === undefined ? [] : passwordForms(password) });
  });
}

/** Number of pages, or undefined if the password does not open the file. */
async function pagesWith(bytes: Uint8Array, password?: string): Promise<number | undefined> {
  try {
    const pdf = await openWithPdfJs(bytes, password);
    const pages = pdf.numPages;
    await pdf.loadingTask.destroy();
    return pages;
  } catch (err) {
    if (err instanceof PasswordRequiredError) return undefined;
    throw err;
  }
}

/** Encrypts a PDF (AES-256). `current` is the password it has now, if any. */
export async function protectPdf(bytes: Uint8Array, password: string, limits: Limits, pages: number, current?: string): Promise<Uint8Array> {
  const out = await qpdf(bytes, encryptArgs(password, limits), current);
  if ((await pagesWith(out)) !== undefined || (await pagesWith(out, password)) !== pages) throw new CheckFailedError();
  return out;
}

/** Removes the password and all restrictions. */
export async function unlockPdf(bytes: Uint8Array, pages: number, current?: string): Promise<Uint8Array> {
  const out = await qpdf(bytes, decryptArgs, current);
  if ((await pagesWith(out)) !== pages) throw new CheckFailedError();
  return out;
}

/** True if the file carries a digital signature, which any change makes invalid. */
export function hasSignature(bytes: Uint8Array): boolean {
  const wanted = new TextEncoder().encode('/ByteRange');
  for (let i = bytes.indexOf(wanted[0]); i >= 0; i = bytes.indexOf(wanted[0], i + 1)) if (wanted.every((c, k) => bytes[i + k] === c)) return true;
  return false;
}
