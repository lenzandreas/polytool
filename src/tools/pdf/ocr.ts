import { h } from '../../ui/dom.ts';
import { getLang } from '../../i18n/index.ts';
import { t } from '../../i18n/pdf.ts';
import { Status, busy, dropzone, field, iconButton } from '../../ui/widgets.ts';
import { pdfFile, readBytes, stem } from '../../ui/files.ts';
import { imagesToPdf, type ImageInput } from '../../engines/pdf/ops.ts';
import { prepareImage } from '../../engines/pdf/images.ts';
import { parsePdf } from '../../engines/pdf/pdfdoc.ts';
import { openAskingPassword } from '../../engines/pdf/pdfjs.ts';
import { addTextLayer } from '../../engines/pdf/textlayer.ts';
import { CancelledError, recognizePdf, type OcrLang, type OcrPage } from '../../engines/ocr/recognize.ts';
import type { OutFile } from '../../engines/types';
import type { Mount } from '../types';
import type { WorkFile } from '../../shell/store';

export const mountOcr: Mount = (root, ctx) => {
  const entries: WorkFile[] = [];
  const status = new Status();
  let running: AbortController | undefined;
  const list = h('ol', { class: 'file-list' });
  const lang = h(
    'select',
    {},
    h('option', { value: 'deu+eng' }, t('ocrBoth')),
    h('option', { value: 'deu' }, t('ocrGerman')),
    h('option', { value: 'eng' }, t('ocrEnglish')),
  );
  if (getLang() === 'en') lang.append(lang.options[1]);
  const output = h('select', {}, h('option', { value: 'pdf' }, t('ocrAsPdf')), h('option', { value: 'txt' }, t('ocrAsText')));
  const button = h('button', { type: 'button', class: 'btn primary' }, t('ocrButton'));
  const cancel = h('button', { type: 'button', class: 'btn', hidden: true, onclick: () => running?.abort() }, t('cancel'));

  const render = () => {
    list.replaceChildren(
      ...entries.map((e, i) =>
        h(
          'li',
          { class: 'file-row' },
          h('span', { class: 'file-name', title: e.file.name }, e.file.name),
          h('span', { class: 'row-actions' }, iconButton('✕', t('remove'), () => {
            entries.splice(i, 1);
            render();
          })),
        ),
      ),
    );
    button.disabled = entries.length === 0;
  };

  /** Every PDF on its own; pictures together become the pages of one PDF. */
  const jobs = (): { name: string; bytes: () => Promise<Uint8Array> }[] => {
    const images = entries.filter((e) => e.format!.id !== 'pdf');
    const out = entries.filter((e) => e.format!.id === 'pdf').map(({ file }) => ({ name: file.name, bytes: () => readBytes(file) }));
    if (images.length) {
      out.push({
        name: images.length === 1 ? images[0].file.name : 'scan.pdf',
        bytes: async () => {
          const pages: ImageInput[] = [];
          for (const { file, format } of images) {
            try {
              pages.push(await prepareImage(file, format!.id));
            } catch {
              throw new Error(t('imagesUnsupported', { name: file.name }));
            }
          }
          return imagesToPdf(pages, 'a4', 0);
        },
      });
    }
    return out;
  };

  button.addEventListener('click', () =>
    busy(button, status, async () => {
      ctx.clearResult();
      const { signal } = (running = new AbortController());
      cancel.hidden = false;
      const files: OutFile[] = [];
      const notes = new Set<string>();
      let current = '';
      try {
        const all = jobs();
        const asText = output.value === 'txt';
        for (const [n, job] of all.entries()) {
          current = job.name;
          const prefix = all.length > 1 ? `${n + 1}/${all.length} ${job.name}: ` : '';
          const bytes = await job.bytes();
          const pdf = await openAskingPassword(bytes, job.name);
          let pages: OcrPage[];
          try {
            // Protected files cannot be changed; say so before the long part.
            if (!asText) await parsePdf(bytes);
            status.info(prefix + t('ocrLoading'));
            pages = await recognizePdf(pdf, {
              langs: lang.value.split('+') as OcrLang[],
              signal,
              onPage: (done, total) => status.info(prefix + (done ? t('ocrProgress', { n: done, total }) : t('ocrLoading'))),
            });
          } finally {
            void pdf.loadingTask.destroy();
          }
          const read = pages.filter((p) => p.kind === 'ocr');
          if (!asText && !read.length) {
            notes.add(t('ocrHadText', { name: job.name }));
            continue;
          }
          const empty = read.filter((p) => !p.words.length).length;
          if (empty) notes.add(t('ocrEmpty', { name: job.name, n: empty }));
          if (asText) {
            files.push({ name: `${stem(job.name)}.txt`, blob: new Blob([pages.map((p) => p.text).join('\n\n\f\n\n') + '\n'], { type: 'text/plain' }) });
          } else {
            files.push(pdfFile(await addTextLayer(bytes, pages.map((p) => p.words)), `${stem(job.name)}-${t('ocrSuffix')}.pdf`));
          }
        }
        const note = [...notes].join(' ');
        if (!files.length) return status.info(note);
        status.clear();
        ctx.deliver(files, { note: [note, t('ocrCheck')].filter(Boolean).join(' '), zipName: 'ocr.zip' });
      } catch (err) {
        if (err instanceof CancelledError) return status.info(t('ocrCancelled'));
        status.fail(err, current);
      } finally {
        running = undefined;
        cancel.hidden = true;
      }
    }),
  );

  root.append(
    dropzone({ label: 'dropPdfOrImages', accept: 'application/pdf,.pdf,image/*,.heic,.heif', multiple: true, onFiles: (f) => void ctx.receive(f) }),
    list,
    h('div', { class: 'form-grid' }, field(t('ocrLang'), lang), field(t('ocrOutput'), output)),
    h('div', { class: 'actions' }, button, cancel),
    status.el,
  );
  const add = (files: WorkFile[]) => {
    entries.push(...files);
    render();
  };
  ctx.onFiles(add);
  add(ctx.initial);
  return () => running?.abort();
};
