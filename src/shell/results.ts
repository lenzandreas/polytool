import type { OutFile } from '../engines/types';
import { h } from '../ui/dom.ts';
import { st } from '../i18n/shell.ts';
import { icon } from './icons.ts';
import { canSaveToFolder, formatBytes, saveBlob, saveFiles, saveToFolder } from './save.ts';

/** The panel every tool ends with: save the result or keep working with it. */
export function resultPanel(
  files: OutFile[],
  opts: { note?: string; zipName?: string; onContinue: () => void; onStartOver: () => void },
): HTMLElement {
  const many = files.length > 1;
  const zipName = opts.zipName ?? 'polytool.zip';
  return h(
    'section',
    { class: 'result', tabindex: -1, 'aria-live': 'polite' },
    h('h2', {}, many ? st('resultMany', { n: files.length }) : st('resultOne')),
    opts.note ? h('p', { class: 'result-note' }, opts.note) : null,
    h(
      'ul',
      { class: 'result-files' },
      files.map((f) =>
        h(
          'li',
          {},
          h('span', { class: 'name', title: f.name }, f.name),
          h('span', { class: 'meta' }, formatBytes(f.blob.size)),
          many ? h('button', { type: 'button', class: 'btn small ghost', 'aria-label': `${st('save')}: ${f.name}`, onclick: () => saveBlob(f.blob, f.name) }, st('save')) : null,
        ),
      ),
    ),
    h(
      'div',
      { class: 'result-actions' },
      h('button', { type: 'button', class: 'btn primary big', onclick: () => void saveFiles(files, zipName) }, icon('save'), many ? st('saveZip') : st('save')),
      many && canSaveToFolder ? h('button', { type: 'button', class: 'btn', onclick: () => void saveToFolder(files) }, icon('folder'), st('saveFolder')) : null,
      h('button', { type: 'button', class: 'btn', onclick: opts.onContinue }, icon('next'), st('continue')),
      h('button', { type: 'button', class: 'btn ghost', onclick: opts.onStartOver }, st('startOver')),
    ),
  );
}
