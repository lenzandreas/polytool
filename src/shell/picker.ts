import { h } from '../ui/dom.ts';
import { st } from '../i18n/shell.ts';
import { icon } from './icons.ts';
import { addFiles } from './store.ts';

/** The start page's drop area. Dropping itself is handled for the whole window in main.ts. */
export function filePicker(opts: { big: boolean }): HTMLElement {
  const input = h('input', { type: 'file', id: 'file-input', multiple: true, hidden: true });
  input.addEventListener('change', () => {
    if (input.files?.length) void addFiles([...input.files]);
    input.value = '';
  });
  const zone = h(
    'label',
    { class: `dropzone${opts.big ? ' big' : ' slim'}`, tabindex: 0, role: 'button' },
    input,
    h('span', { class: 'dz-icon' }, icon('upload')),
    opts.big
      ? [
          h('span', { class: 'dz-title' }, st('dropTitle'), ' ', h('span', { class: 'muted' }, st('dropOr')), ' ', h('span', { class: 'link' }, st('browse'))),
          h('span', { class: 'dz-hint' }, st('dropHint')),
        ]
      : h('span', { class: 'dz-title' }, st('addMore')),
  );
  zone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      input.click();
    }
  });
  return zone;
}
