import { h } from '../ui/dom.ts';
import { st } from '../i18n/shell.ts';
import type { ToolDef } from '../registry.ts';
import type { ToolContext } from '../tools/types';
import type { OutFile } from '../engines/types';
import { icon } from './icons.ts';
import { resultPanel } from './results.ts';
import { addFiles, clearFiles, getFiles, replaceFiles, type WorkFile } from './store.ts';
import { toast } from './toast.ts';

export interface OpenTool {
  el: HTMLElement;
  /** Files dropped or pasted anywhere on the page while the tool is open. */
  receive: (files: File[]) => Promise<void>;
  close: () => void;
}

const goHome = () => {
  location.hash = '#';
};

export function openTool(tool: ToolDef): OpenTool {
  const root = h('div', { class: `tool tool-${tool.id}` }, h('p', { class: 'muted' }, st('loading')));
  const result = h('div', {});
  let cleanup: (() => void) | void;
  let closed = false;
  let onFiles: ((files: WorkFile[]) => void) | undefined;

  const continueWith = async (files: OutFile[]) => {
    await replaceFiles(files.map((f) => new File([f.blob], f.name, { type: f.blob.type })));
    goHome();
  };

  const receive = async (files: File[]) => {
    const added = await addFiles(files);
    if (closed) return;
    const fits = added.filter((f) => f.format && tool.accepts(f.format.id));
    const skipped = added.filter((f) => !fits.includes(f));
    if (skipped.length) toast(st('skipped', { names: skipped.map((f) => f.file.name).join(', ') }), true);
    if (fits.length) onFiles?.(fits);
  };

  const ctx: ToolContext = {
    initial: getFiles().filter((f) => f.format && (tool.starts ?? tool.accepts)(f.format.id) && tool.accepts(f.format.id)),
    onFiles: (fn) => (onFiles = fn),
    receive,
    deliver(files, opts = {}) {
      if (closed) return;
      const panel = resultPanel(files, {
        ...opts,
        onContinue: () => void continueWith(files),
        onStartOver: () => {
          clearFiles();
          goHome();
        },
      });
      result.replaceChildren(panel);
      panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      panel.focus({ preventScroll: true });
    },
    clearResult: () => result.replaceChildren(),
    continueWith,
    toast,
  };

  tool.load().then(
    (mount) => {
      if (closed) return;
      root.replaceChildren();
      cleanup = mount(root, ctx);
    },
    (err) => {
      console.error(err);
      root.replaceChildren(h('p', { class: 'error-text' }, st('toolFailed', { msg: (err as Error).message })));
    },
  );

  const el = h(
    'div',
    { class: `tool-page view-${tool.group === 'pdf' ? 'pdf' : 'convert'}` },
    h('a', { class: 'back', href: '#' }, icon('back'), st('back')),
    h('h1', {}, tool.title()),
    h('p', { class: 'lead' }, tool.desc()),
    root,
    result,
  );
  return {
    el,
    receive,
    close() {
      closed = true;
      if (typeof cleanup === 'function') cleanup();
    },
  };
}
