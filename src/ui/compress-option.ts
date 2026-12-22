import { h } from './dom.ts';
import { t } from '../i18n/pdf.ts';
import type { Status } from './widgets.ts';
import { PRESETS, compressPdf, type PresetName } from '../engines/pdf/compress.ts';

/**
 * "Compress images" checkbox with a level choice, for tools that save a
 * PDF. `apply` compresses the finished file if the box is ticked and
 * returns whichever version is smaller.
 */
export function compressOption(): { el: HTMLElement; apply: (bytes: Uint8Array, status: Status) => Promise<Uint8Array> } {
  const input = h('input', { type: 'checkbox' });
  const level = h(
    'select',
    { 'aria-label': t('compressLevel'), hidden: true },
    h('option', { value: 'light' }, t('compressLightShort')),
    h('option', { value: 'medium', selected: true }, t('compressMediumShort')),
    h('option', { value: 'strong' }, t('compressStrongShort')),
  );
  input.addEventListener('change', () => (level.hidden = !input.checked));
  const el = h(
    'div',
    { class: 'compress-option' },
    h('label', { class: 'choice' }, input, h('span', {}, t('compressOption'))),
    level,
  );

  const apply = async (bytes: Uint8Array, status: Status): Promise<Uint8Array> => {
    if (!input.checked) return bytes;
    const result = await compressPdf(bytes, {
      ...PRESETS[level.value as PresetName],
      grayscale: false,
      onProgress: (n, total) => {
        if (total > 0 && n < total) status.info(t('compressProgress', { n: n + 1, total }));
      },
    });
    return result.bytes.length < bytes.length ? result.bytes : bytes;
  };
  return { el, apply };
}
