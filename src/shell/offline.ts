// Offline use. The service worker (see vite.config.ts) keeps every part of the
// app that was used once; "Make available offline" fetches the rest as well.
import { h } from '../ui/dom.ts';
import { readSetting, writeSetting } from '../i18n/index.ts';
import { st } from '../i18n/shell.ts';
import { formatBytes } from './save.ts';
import { toast } from './toast.ts';

export const CACHE = 'polytool-files';
const FLAG = 'polytool.offline';
interface FileList {
  files: { url: string; size: number }[];
}

const supported = import.meta.env.PROD && 'serviceWorker' in navigator && 'caches' in globalThis;
let state: 'unknown' | 'no' | 'busy' | 'ready' = 'unknown';
let percent = 0;
let missing: FileList['files'] = [];
const box = h('span', { class: 'offline' });

function render(): void {
  if (!supported || state === 'unknown') return box.replaceChildren();
  if (state === 'ready') return box.replaceChildren(st('offlineReady'));
  if (state === 'busy') return box.replaceChildren(st('offlineBusy', { p: percent }));
  const size = missing.reduce((a, f) => a + f.size, 0);
  box.replaceChildren(h('button', { type: 'button', class: 'link-btn', onclick: () => void download() }, `${st('offlineGet')} (${formatBytes(size)})`));
}

export function offlineControl(): HTMLElement {
  render();
  return box;
}

async function check(): Promise<void> {
  const cache = await caches.open(CACHE);
  const res = await fetch('./offline.json');
  if (!res.ok) throw new Error(`offline.json: ${res.status}`);
  await cache.put('./offline.json', res.clone()); // also needed when starting offline
  const list = (await res.json()) as FileList;
  const have = new Set((await cache.keys()).map((r) => r.url));
  missing = list.files.filter((f) => !have.has(new URL(f.url, document.baseURI).href));
  state = missing.length ? 'no' : 'ready';
}

async function download(): Promise<void> {
  state = 'busy';
  percent = 0;
  render();
  const total = missing.reduce((a, f) => a + f.size, 0);
  let done = 0;
  try {
    const cache = await caches.open(CACHE);
    for (const f of missing) {
      const res = await fetch(f.url);
      if (!res.ok) throw new Error(`${f.url}: ${res.status}`);
      await cache.put(f.url, res);
      done += f.size;
      percent = Math.round((done / total) * 100);
      render();
    }
    writeSetting(FLAG, '1');
    state = 'ready';
  } catch (e) {
    console.warn(e);
    toast(st('offlineFailed'), true);
    await check().catch(() => undefined);
  }
  render();
}

export function registerOffline(): void {
  if (!supported) return;
  window.addEventListener('load', async () => {
    try {
      await navigator.serviceWorker.register('./sw.js');
      await navigator.serviceWorker.ready;
      await check();
      render();
      // Asked for once: keep it complete after updates of the app.
      if (state === 'no' && readSetting(FLAG) === '1') await download();
    } catch (e) {
      console.info('Offline use is not available:', e);
    }
  });
}
