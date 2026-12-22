import { h } from '../../ui/dom.ts';
import { t } from '../../i18n/pdf.ts';
import { Status, busy, dropzone, field, iconButton, moreOptions } from '../../ui/widgets.ts';
import { ensurePdf, pdfFile, readBytes } from '../../ui/files.ts';
import { getPageCount, imagesToPdf, mergePdfs } from '../../engines/pdf/ops.ts';
import { prepareImage } from '../../engines/pdf/images.ts';
import { parsePageList } from '../../engines/pdf/ranges.ts';
import { compressOption } from '../../ui/compress-option.ts';
import type { Mount } from '../types';
import type { WorkFile } from '../../shell/store';

interface Entry {
  name: string;
  bytes: Uint8Array;
  pageCount: number;
  pages: string;
}

export const mountMerge: Mount = (root, ctx) => {
  const entries: Entry[] = [];
  const status = new Status();
  const list = h('ol', { class: 'file-list' });
  const nameInput = h('input', { type: 'text', value: 'merged.pdf' });
  const button = h('button', { type: 'button', class: 'btn primary' }, t('mergeButton'));
  const compress = compressOption();

  const render = () => {
    list.replaceChildren(
      ...entries.map((e, i) => {
        const pagesInput = h('input', {
          type: 'text',
          class: 'pages-input',
          placeholder: t('mergePagesPlaceholder'),
          value: e.pages,
          'aria-label': t('pages'),
        });
        pagesInput.addEventListener('input', () => (e.pages = pagesInput.value));
        return h(
          'li',
          { class: 'file-row' },
          h('span', { class: 'file-name', title: e.name }, e.name),
          h('span', { class: 'muted' }, `${e.pageCount} ${t('pages')}`),
          pagesInput,
          h(
            'span',
            { class: 'row-actions' },
            iconButton('↑', t('moveUp'), () => move(i, -1)),
            iconButton('↓', t('moveDown'), () => move(i, 1)),
            iconButton('✕', t('remove'), () => {
              entries.splice(i, 1);
              render();
            }),
          ),
        );
      }),
    );
    button.hidden = entries.length === 0;
  };
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= entries.length) return;
    [entries[i], entries[j]] = [entries[j], entries[i]];
    render();
  };

  const addFiles = async (files: WorkFile[]) => {
    status.clear();
    for (const { file, format } of files) {
      try {
        status.info(t('fileReading', { name: file.name }));
        // An image becomes an A4 page of its own.
        const bytes = format!.id === 'pdf' ? await readBytes(file) : await imagesToPdf([await prepareImage(file, format!.id)], 'a4');
        entries.push({ name: file.name, bytes, pageCount: await getPageCount(bytes), pages: '' });
        status.clear();
      } catch (err) {
        status.fail(err, file.name);
      }
      render();
    }
  };

  button.addEventListener('click', () =>
    busy(button, status, async () => {
      ctx.clearResult();
      if (entries.length < 2) return status.error(t('mergeNeedTwo'));
      let current = '';
      try {
        const files = entries.map((e) => {
          current = e.name;
          return { bytes: e.bytes, pages: e.pages.trim() ? parsePageList(e.pages, e.pageCount) : undefined };
        });
        current = '';
        const out = await compress.apply(await mergePdfs(files), status);
        status.clear();
        ctx.deliver([pdfFile(out, ensurePdf(nameInput.value))]);
      } catch (err) {
        status.fail(err, current);
      }
    }),
  );

  root.append(
    dropzone({ label: 'dropPdfOrImages', accept: 'application/pdf,.pdf,image/*,.heic,.heif', multiple: true, onFiles: (f) => void ctx.receive(f) }),
    h('p', { class: 'hint' }, t('mergeHint')),
    list,
    moreOptions('merge', field(t('outputName'), nameInput), compress.el),
    h('div', { class: 'actions' }, button),
    status.el,
  );
  render();
  ctx.onFiles((files) => void addFiles(files));
  if (ctx.initial.length) void addFiles(ctx.initial);
};
