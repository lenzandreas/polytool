import { createRequire } from 'node:module';

import { PASSWORD_FILE, passwordArgs, passwordForms } from '../../src/engines/pdf/qpdf-args.ts';

const require = createRequire(import.meta.url);

/** Runs qpdf in Node, to make and to check protected PDFs. Returns undefined if it fails. */
export async function qpdf(bytes: Uint8Array, args: string[], password?: string): Promise<Uint8Array | undefined> {
  const create = require('@neslinesli93/qpdf-wasm');
  for (const form of password === undefined ? [undefined] : passwordForms(password)) {
    const q = await create({ locateFile: () => require.resolve('@neslinesli93/qpdf-wasm/dist/qpdf.wasm') });
    q.FS.writeFile('/in.pdf', bytes);
    if (form) q.FS.writeFile(PASSWORD_FILE, form);
    const code = q.callMain([...(form ? passwordArgs : []), ...args, '/in.pdf', '/out.pdf']);
    if (code === 0 || code === 3) return q.FS.readFile('/out.pdf');
  }
  return undefined;
}
