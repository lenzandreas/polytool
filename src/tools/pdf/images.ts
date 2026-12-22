import { h } from '../../ui/dom.ts';
import { t } from '../../i18n/pdf.ts';
import { Status, busy, dropzone, field, iconButton, moreOptions } from '../../ui/widgets.ts';
import { ensurePdf, pdfFile } from '../../ui/files.ts';
import { imagesToPdf, type PageSize } from '../../engines/pdf/ops.ts';
import { prepareImage } from '../../engines/pdf/images.ts';
import { compressOption } from '../../ui/compress-option.ts';
import type { Mount } from '../types';
import type { WorkFile } from '../../shell/store';

interface Entry {
  file: File;
  format: string;
  url: string;
}

export const mountImages: Mount = (root, ctx) => {
  const entries: Entry[] = [];
  const status = new Status();
  const list = h('div', { class: 'thumb-grid' });
  const size = h(
    'select',
    {},
    h('option', { value: 'a4', selected: true }, t('sizeA4')),
    h('option', { value: 'letter' }, t('sizeLetter')),
    h('option', { value: 'fit' }, t('sizeFit')),
  );
  const nameInput = h('input', { type: 'text', value: 'images.pdf' });
  const button = h('button', { type: 'button', class: 'btn primary' }, t('imagesButton'));
  const compress = compressOption();

  const render = () => {
    list.replaceChildren(
      ...entries.map((e, i) =>
        h(
          'div',
          { class: 'thumb' },
          h('div', { class: 'thumb-frame' }, photo(e)),
          h('span', { class: 'thumb-label', title: e.file.name }, e.file.name),
          h(
            'div',
            { class: 'thumb-actions' },
            iconButton('◀', t('moveUp'), () => move(i, -1)),
            iconButton('✕', t('remove'), () => {
              URL.revokeObjectURL(e.url);
              entries.splice(i, 1);
              render();
            }, 'danger'),
            iconButton('▶', t('moveDown'), () => move(i, 1)),
          ),
        ),
      ),
    );
    button.disabled = entries.length === 0;
  };
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= entries.length) return;
    [entries[i], entries[j]] = [entries[j], entries[i]];
    render();
  };

  button.addEventListener('click', () =>
    busy(button, status, async () => {
      let current = '';
      ctx.clearResult();
      try {
        const images = [];
        for (const e of entries) {
          current = e.file.name;
          try {
            images.push(await prepareImage(e.file, e.format));
          } catch {
            return status.error(t('imagesUnsupported', { name: current }));
          }
        }
        const out = await compress.apply(await imagesToPdf(images, size.value as PageSize), status);
        status.clear();
        ctx.deliver([pdfFile(out, ensurePdf(nameInput.value))]);
      } catch (err) {
        status.fail(err, current);
      }
    }),
  );

  root.append(
    dropzone({
      label: 'dropImages',
      accept: 'image/*',
      multiple: true,
      onFiles: (files) => void ctx.receive(files),
    }),
    list,
    h('div', { class: 'form-grid' }, field(t('imagesPageSize'), size)),
    moreOptions('images', field(t('outputName'), nameInput), compress.el),
    h('div', { class: 'actions' }, button),
    status.el,
  );
  const add = (files: WorkFile[]) => {
    for (const { file, format } of files) entries.push({ file, format: format!.id, url: URL.createObjectURL(file) });
    render();
  };
  ctx.onFiles(add);
  add(ctx.initial);
  return () => entries.forEach((e) => URL.revokeObjectURL(e.url));
};

/** Picture of an entry, or its format name if the browser cannot show it (HEIC, TIFF). */
function photo(e: Entry): HTMLElement {
  const img = h('img', { src: e.url, alt: e.file.name, class: 'thumb-photo' });
  img.addEventListener('error', () => img.replaceWith(h('span', { class: 'thumb-format' }, e.format.toUpperCase())));
  return img;
}
