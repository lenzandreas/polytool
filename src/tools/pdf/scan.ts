import { h } from '../../ui/dom.ts';
import { t } from '../../i18n/pdf.ts';
import { Status, busy, checkbox, dropzone, field, iconButton, moreOptions } from '../../ui/widgets.ts';
import { ensurePdf, pdfFile, stem } from '../../ui/files.ts';
import { askEdges } from '../../ui/page-edges.ts';
import { ocrLanguage } from '../../ui/ocr-language.ts';
import { PAGE_PIXELS, Scanner, readPhoto, toCanvas } from '../../engines/scan/index.ts';
import { WHOLE, turned, type Quad } from '../../engines/scan/geometry.ts';
import { bitsToPng } from '../../engines/scan/bits.ts';
import type { Look } from '../../engines/scan/clean.ts';
import type { Pixels } from '../../engines/ink';
import { imagesToPdf, type ImageInput, type PageSize } from '../../engines/pdf/ops.ts';
import { openWithPdfJs } from '../../engines/pdf/pdfjs.ts';
import { addTextLayer } from '../../engines/pdf/textlayer.ts';
import { icon } from '../../shell/icons.ts';
import type { OutFile } from '../../engines/types';
import type { Mount } from '../types';
import type { WorkFile } from '../../shell/store';

interface Page {
  file: File;
  format: string;
  /** Small copy of the photo; missing until it has been read. */
  photo?: Pixels;
  /** The corners that were found, or null. */
  auto: Quad | null;
  quad: Quad;
  /** Quarter turns, clockwise. */
  turn: number;
  look: Look;
  thumb?: HTMLCanvasElement;
}

const PREVIEW = 1200;
const THUMB_PIXELS = 200_000;

class Cancelled extends Error {}

export const mountScan: Mount = (root, ctx) => {
  let pages: Page[] = [];
  let closed = false;
  let running: AbortController | undefined;
  const scanner = new Scanner();
  const status = new Status();
  const list = h('div', { class: 'thumb-grid scan-grid' });
  const hint = h('p', { class: 'hint', hidden: true }, t('scanHint'));

  const lookSelect = () =>
    h(
      'select',
      {},
      h('option', { value: 'color' }, t('scanColor')),
      h('option', { value: 'gray' }, t('scanGray')),
      h('option', { value: 'bw' }, t('scanBw')),
      h('option', { value: 'photo' }, t('scanPhoto')),
    );
  const look = lookSelect();
  const output = h('select', {}, h('option', { value: 'pdf' }, t('scanAsPdf')), h('option', { value: 'jpg' }, t('scanAsJpg')), h('option', { value: 'png' }, t('scanAsPng')));
  const size = h(
    'select',
    {},
    h('option', { value: 'a4' }, t('sizeA4')),
    h('option', { value: 'letter' }, t('sizeLetter')),
    h('option', { value: 'trim' }, t('scanSizeTrim')),
  );
  const ocr = checkbox(t('scanOcr'));
  const language = ocrLanguage();
  const languageField = field(t('ocrLang'), language.el);
  const sizeField = field(t('imagesPageSize'), size);
  const nameInput = h('input', { type: 'text', value: 'scan.pdf' });
  const more = moreOptions('scan', field(t('outputName'), nameInput));
  const button = h('button', { type: 'button', class: 'btn primary' }, t('scanButton'));
  const cancel = h('button', { type: 'button', class: 'btn', hidden: true, onclick: () => running?.abort() }, t('cancel'));

  const showOptions = () => {
    const pdf = output.value === 'pdf';
    sizeField.hidden = more.hidden = ocr.el.hidden = !pdf;
    languageField.hidden = !pdf || !ocr.input.checked;
  };
  output.addEventListener('change', showOptions);
  ocr.input.addEventListener('change', showOptions);

  // --- pages
  const render = () => {
    list.replaceChildren(
      ...pages.map((page, i) =>
        h(
          'div',
          { class: 'thumb' },
          h(
            'button',
            { type: 'button', class: 'thumb-frame', disabled: !page.photo, title: t('scanAdjust'), 'aria-label': `${t('scanAdjust')}: ${t('page')} ${i + 1}`, onclick: () => void adjust(page) },
            page.thumb ?? h('span', { class: 'muted' }, '…'),
          ),
          h('span', { class: 'thumb-label', title: page.file.name }, `${i + 1} · ${page.file.name}`),
          page.photo && !page.auto && page.quad === WHOLE ? h('span', { class: 'scan-none' }, t('scanNone')) : null,
          h(
            'div',
            { class: 'thumb-actions' },
            iconButton('◀', t('moveUp'), () => move(i, -1)),
            iconButton('⟳', t('rotateRight'), () => {
              page.turn = (page.turn + 1) % 4;
              void preview(page);
            }),
            iconButton('✕', t('remove'), () => {
              pages = pages.filter((p) => p !== page);
              render();
            }, 'danger'),
            iconButton('▶', t('moveDown'), () => move(i, 1)),
          ),
        ),
      ),
    );
    hint.hidden = !pages.length;
    button.disabled = !!running || !pages.length || pages.some((p) => !p.photo);
  };
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= pages.length) return;
    [pages[i], pages[j]] = [pages[j], pages[i]];
    render();
  };
  const preview = async (page: Page) => {
    const { photo, quad, turn, look: wanted } = page;
    if (!photo) return;
    try {
      const small = await scanner.page(photo, turned(quad, turn), wanted, THUMB_PIXELS);
      // It may have been changed again in the meantime.
      if (closed || page.quad !== quad || page.turn !== turn || page.look !== wanted) return;
      page.thumb = toCanvas(small);
      render();
    } catch (err) {
      status.fail(err, page.file.name);
    }
  };
  const adjust = async (page: Page) => {
    if (running) return;
    const own = lookSelect();
    own.value = page.look;
    const quad = await askEdges(page.photo!, page.quad, page.auto, h('label', { class: 'edges-look' }, h('span', {}, t('scanLook')), own));
    if (!quad) return;
    page.quad = quad;
    page.look = own.value as Look;
    void preview(page);
  };
  look.addEventListener('change', () => {
    for (const page of pages) {
      page.look = look.value as Look;
      void preview(page);
    }
  });

  // One after the other, because photos need a lot of memory while they are read.
  let reading = Promise.resolve();
  const add = (files: WorkFile[]) => {
    const added = files.map(({ file, format }): Page => ({ file, format: format!.id, auto: null, quad: WHOLE, turn: 0, look: look.value as Look }));
    pages.push(...added);
    render();
    reading = added.reduce((before, page) => before.then(() => read(page)), reading);
  };
  const read = async (page: Page) => {
    if (closed || !pages.includes(page)) return;
    try {
      const photo = await readPhoto(page.file, page.format, PREVIEW);
      page.auto = await scanner.find(photo);
      page.quad = page.auto ?? WHOLE;
      page.photo = photo;
      await preview(page);
    } catch (err) {
      console.warn(err);
      pages = pages.filter((p) => p !== page);
      if (closed) return;
      render();
      ctx.toast(t('imagesUnsupported', { name: page.file.name }), true);
    }
  };

  // --- saving
  const finish = async (page: Page, kind: 'pdf' | 'jpg' | 'png'): Promise<ImageInput> => {
    const photo = await readPhoto(page.file, page.format);
    const quad = turned(page.quad, page.turn);
    if (page.look === 'bw' && kind !== 'jpg') return { kind: 'bits', ...(await scanner.bits(photo, quad, PAGE_PIXELS)) };
    const canvas = toCanvas(await scanner.page(photo, quad, page.look, PAGE_PIXELS));
    const type = kind === 'png' ? 'png' : 'jpg';
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type === 'png' ? 'image/png' : 'image/jpeg', 0.85));
    canvas.width = canvas.height = 0;
    if (!blob) throw new Error('encode');
    return { kind: type, bytes: new Uint8Array(await blob.arrayBuffer()) };
  };

  button.addEventListener('click', () =>
    busy(button, status, async () => {
      ctx.clearResult();
      const { signal } = (running = new AbortController());
      cancel.hidden = false;
      const kind = output.value as 'pdf' | 'jpg' | 'png';
      const todo = [...pages];
      let current = '';
      try {
        const done: ImageInput[] = [];
        for (const [i, page] of todo.entries()) {
          current = page.file.name;
          status.info(t('pageOf', { n: i + 1, total: todo.length }));
          done.push(await finish(page, kind));
          if (signal.aborted) throw new Cancelled();
        }
        if (kind !== 'pdf') {
          const files = done.map((img, i): OutFile => ({
            name: `${stem(todo[i].file.name)}-scan.${kind}`,
            blob: new Blob([(img.kind === 'bits' ? bitsToPng(img) : img.bytes) as Uint8Array<ArrayBuffer>], { type: kind === 'png' ? 'image/png' : 'image/jpeg' }),
          }));
          status.clear();
          return ctx.deliver(files, { zipName: 'scan.zip' });
        }
        const name = ensurePdf(nameInput.value);
        let bytes = await imagesToPdf(done, size.value as PageSize, 0);
        const notes: string[] = [];
        if (ocr.input.checked) {
          status.info(t('ocrLoading'));
          const { CancelledError, recognizePdf } = await import('../../engines/ocr/recognize.ts');
          const pdf = await openWithPdfJs(bytes);
          try {
            const read = await recognizePdf(pdf, {
              langs: language.langs(),
              signal,
              onPage: (n, total) => status.info(n ? t('ocrProgress', { n, total }) : t('ocrLoading')),
            });
            const empty = read.filter((p) => !p.words.length).length;
            if (empty) notes.push(t('ocrEmpty', { name, n: empty }));
            notes.push(t('ocrCheck'));
            bytes = await addTextLayer(bytes, read.map((p) => p.words));
          } catch (err) {
            throw err instanceof CancelledError ? new Cancelled() : err;
          } finally {
            void pdf.loadingTask.destroy();
          }
        }
        status.clear();
        ctx.deliver([pdfFile(bytes, name)], { note: notes.join(' ') });
      } catch (err) {
        if (err instanceof Cancelled) return status.info(t('ocrCancelled'));
        status.fail(err, current);
      } finally {
        running = undefined;
        cancel.hidden = true;
      }
    }).then(render),
  );

  // --- adding photos
  const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
  camera.addEventListener('change', () => {
    if (camera.files?.length) void ctx.receive([...camera.files]);
    camera.value = '';
  });
  root.append(
    dropzone({ label: 'dropImages', accept: 'image/*,.heic,.heif', multiple: true, onFiles: (files) => void ctx.receive(files) }),
    ...(matchMedia('(pointer: coarse)').matches
      ? [h('button', { type: 'button', class: 'btn scan-camera', onclick: () => camera.click() }, icon('camera'), t('scanCamera')), camera]
      : []),
    hint,
    list,
    h('div', { class: 'form-grid' }, field(t('scanLook'), look), field(t('ocrOutput'), output), sizeField),
    h('div', { class: 'scan-ocr' }, ocr.el, languageField),
    more,
    h('div', { class: 'actions' }, button, cancel),
    status.el,
  );
  showOptions();
  ctx.onFiles(add);
  add(ctx.initial);
  return () => {
    closed = true;
    running?.abort();
    scanner.close();
  };
};
