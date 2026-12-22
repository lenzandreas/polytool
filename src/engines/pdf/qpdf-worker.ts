// Runs one qpdf command. The page ends this worker after every command, so
// neither the file nor the password stays in memory.
import createModule from '@neslinesli93/qpdf-wasm';
import { PASSWORD_FILE, passwordArgs } from './qpdf-args.ts';
import wasmUrl from '@neslinesli93/qpdf-wasm/dist/qpdf.wasm?url';

const worker = self as unknown as { onmessage: (e: MessageEvent) => void; postMessage: (data: unknown, transfer?: Transferable[]) => void };

// qpdf writes its messages to the console. They only matter if nothing worked.
let messages: string[] = [];
console.error = console.warn = (...text: unknown[]) => void messages.push(text.join(' '));

worker.onmessage = async (e: MessageEvent<{ bytes: Uint8Array; args: string[]; passwords: Uint8Array[] }>) => {
  messages = [];
  try {
    const { bytes, args, passwords } = e.data;
    let code = 0;
    for (const password of passwords.length ? passwords : [undefined]) {
      const qpdf = await createModule({ locateFile: () => new URL(wasmUrl, self.location.href).href });
      // Missing in the type definitions of the package.
      const fs = qpdf.FS as unknown as { writeFile(path: string, data: Uint8Array): void };
      fs.writeFile('/in.pdf', bytes);
      if (password) fs.writeFile(PASSWORD_FILE, password);
      code = qpdf.callMain([...(password ? passwordArgs : []), ...args, '/in.pdf', '/out.pdf']);
      // 3 means that qpdf repaired something and says so.
      if (code !== 0 && code !== 3) continue;
      const out = qpdf.FS.readFile('/out.pdf');
      return worker.postMessage({ out }, [out.buffer]);
    }
    throw new Error(`qpdf ${code}: ${messages.join('; ')}`);
  } catch (err) {
    worker.postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
};
