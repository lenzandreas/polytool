import { h } from '../ui/dom.ts';
import { t } from '../i18n.ts';
import { Status, busy, checkbox, radio } from '../ui/widgets.ts';
import { baseName, download, formatBytes } from '../ui/files.ts';
import { singlePdf, type LoadedPdf } from '../ui/single.ts';
import { PRESETS, compressPdf, type PresetName } from '../lib/compress.ts';
import type { Tool } from './types.ts';

export const compressTool: Tool = {
  id: 'compress',
  icon: '⇲',
  title: 'compressTitle',
  desc: 'compressDesc',
  mount(root) {
    const status = new Status();
    const body = h('div', { class: 'tool-body' }, status.el);
    const slot = singlePdf({ status, onLoad: (doc) => build(doc), onClear: () => body.replaceChildren(status.el) });
    root.append(slot.el, body);

    const build = (doc: LoadedPdf) => {
      const levels = h(
        'fieldset',
        { class: 'modes' },
        h('legend', {}, t('compressLevel')),
        radio('compress-level', 'light', t('compressLight')),
        radio('compress-level', 'medium', t('compressMedium'), true),
        radio('compress-level', 'strong', t('compressStrong')),
      );
      const gray = checkbox(t('compressGray'));
      const extra = h('p', { class: 'hint' });
      const button = h('button', { type: 'button', class: 'btn primary' }, t('compressButton'));
      button.addEventListener('click', () =>
        busy(button, status, async () => {
          extra.textContent = '';
          try {
            const level = (levels.querySelector<HTMLInputElement>('input:checked')?.value ?? 'medium') as PresetName;
            const result = await compressPdf(doc.bytes, {
              ...PRESETS[level],
              grayscale: gray.input.checked,
              onProgress: (n, total) => {
                if (total > 0 && n < total) status.info(t('compressProgress', { n: n + 1, total }));
              },
            });
            const before = doc.bytes.length;
            const after = result.bytes.length;
            if (result.unsupported > 0) extra.textContent = t('compressUnsupported', { n: result.unsupported });
            if (result.compressed === 0 || after >= before * 0.99) {
              status.info(t('compressNoGain', { before: formatBytes(before) }));
              return;
            }
            download(result.bytes, `${baseName(doc.name)}-compressed.pdf`);
            status.success(
              t('compressDone', {
                before: formatBytes(before),
                after: formatBytes(after),
                percent: Math.round((1 - after / before) * 100),
                count: result.compressed,
                total: result.images,
              }),
            );
          } catch (err) {
            status.fail(err, doc.name);
          }
        }),
      );
      body.replaceChildren(
        levels,
        gray.el,
        h('p', { class: 'hint' }, t('compressHint')),
        h('div', { class: 'actions' }, button),
        status.el,
        extra,
      );
    };
    return slot.destroy;
  },
};
