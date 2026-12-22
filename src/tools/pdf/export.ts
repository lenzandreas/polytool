import { h } from '../../ui/dom.ts';
import { t } from '../../i18n/pdf.ts';
import { Status, busy, field, moreOptions } from '../../ui/widgets.ts';
import { stem } from '../../ui/files.ts';
import { singlePdf, type LoadedPdf } from '../../ui/single.ts';
import { pagesToImages } from '../../engines/pdf/pdfjs.ts';
import { encodeCanvas } from '../../engines/convert/image';
import { defaultOptions } from '../../engines/types';
import { parsePageList } from '../../engines/pdf/ranges.ts';
import type { Mount } from '../types';

export const mountExport: Mount = (root, ctx) => {
  const status = new Status();
  const body = h('div', { class: 'tool-body' }, status.el);
  const slot = singlePdf({ ctx, status, onLoad: (doc) => build(doc), onClear: () => body.replaceChildren(status.el) });
  root.append(slot.el, body);

  const build = (doc: LoadedPdf) => {
    const format = h('select', {}, h('option', { value: 'png' }, 'PNG'), h('option', { value: 'jpg' }, 'JPG'), h('option', { value: 'webp' }, 'WebP'));
    const dpi = h(
      'select',
      {},
      h('option', { value: '72' }, '72 dpi'),
      h('option', { value: '150', selected: true }, '150 dpi'),
      h('option', { value: '300' }, '300 dpi'),
    );
    const pages = h('input', { type: 'text', placeholder: '1-3, 5' });
    const button = h('button', { type: 'button', class: 'btn primary' }, t('exportButton'));
    button.addEventListener('click', () =>
      busy(button, status, async () => {
        try {
          ctx.clearResult();
          const count = doc.pdf.numPages;
          const files = await pagesToImages(doc.pdf, {
            pages: pages.value.trim() ? parsePageList(pages.value, count) : undefined,
            dpi: Number(dpi.value),
            stem: stem(doc.name),
            ext: format.value,
            encode: (canvas) => encodeCanvas(canvas, format.value, { ...defaultOptions, quality: 92 }),
            onPage: (done, total) => status.info(t('pageOf', { n: Math.min(done + 1, total), total })),
          });
          status.clear();
          ctx.deliver(files, { zipName: `${stem(doc.name)}-images.zip` });
        } catch (err) {
          status.fail(err, doc.name);
        }
      }),
    );
    body.replaceChildren(
      h('div', { class: 'form-grid' }, field(t('exportFormat'), format), field(t('exportPagesLabel'), pages)),
      moreOptions('export', field(t('exportDpi'), dpi)),
      h('div', { class: 'actions' }, button),
      status.el,
    );
  };
  return slot.destroy;
};
