import { h } from './dom.ts';
import { t } from '../i18n/pdf.ts';
import { Status, dropzone } from './widgets.ts';
import { readBytes } from './files.ts';
import { formatBytes } from '../shell/save.ts';
import type { ToolContext } from '../tools/types';
import type { WorkFile } from '../shell/store';
import { PasswordRequiredError, openWithPdfJs, type PDFDocumentProxy } from '../engines/pdf/pdfjs.ts';
import { InvalidPdfError } from '../engines/pdf/errors.ts';

export interface LoadedPdf {
  name: string;
  bytes: Uint8Array;
  pdf: PDFDocumentProxy;
  password?: string;
}

/**
 * Input of tools that work on one PDF. Opens the first PDF of the shared
 * list right away (with a choice if there are several), or shows a drop area,
 * and hands the opened document to `onLoad`.
 */
export function singlePdf(opts: {
  ctx: ToolContext;
  status: Status;
  onLoad: (doc: LoadedPdf) => void | Promise<void>;
  onClear: () => void;
}): { el: HTMLElement; destroy: () => void } {
  const { ctx, status } = opts;
  const el = h('div', { class: 'single-pdf' });
  const files: WorkFile[] = [...ctx.initial];
  let current: LoadedPdf | undefined;
  /** Counts up with every file that is opened, so a slow one cannot replace a newer one. */
  let turn = 0;

  const close = () => {
    turn++;
    void current?.pdf.loadingTask.destroy();
    current = undefined;
    opts.onClear();
    ctx.clearResult();
  };

  const showDrop = () => {
    el.replaceChildren(dropzone({ label: 'dropOnePdf', accept: 'application/pdf,.pdf', multiple: false, onFiles: (f) => void ctx.receive(f) }));
  };

  const chip = (file: WorkFile, info: string): HTMLElement => {
    const choice = h(
      'select',
      { 'aria-label': t('chooseFile') },
      files.map((f, i) => h('option', { value: i, selected: f === file }, f.file.name)),
    );
    choice.addEventListener('change', () => void load(files[Number(choice.value)]));
    return h(
      'div',
      { class: 'file-chip' },
      files.length > 1 ? choice : h('span', { class: 'file-name', title: file.file.name }, file.file.name),
      h('span', { class: 'muted' }, info),
      h('button', { type: 'button', class: 'btn small', onclick: () => (close(), status.clear(), showDrop()) }, t('otherFile')),
    );
  };

  const open = async (file: WorkFile, bytes: Uint8Array, mine: number, password?: string): Promise<void> => {
    try {
      const pdf = await openWithPdfJs(bytes, password);
      if (mine !== turn) return void pdf.loadingTask.destroy();
      current = { name: file.file.name, bytes, pdf, password };
      status.clear();
      el.replaceChildren(chip(file, `${pdf.numPages} ${t('pages')} · ${formatBytes(bytes.length)}`));
      await opts.onLoad(current);
    } catch (err) {
      if (mine !== turn) return;
      if (err instanceof PasswordRequiredError) return askPassword(file, bytes, mine, err.wrongPassword);
      showDrop();
      status.fail(err instanceof Error && err.name === 'InvalidPDFException' ? new InvalidPdfError(err) : err, file.file.name);
    }
  };

  const askPassword = (file: WorkFile, bytes: Uint8Array, mine: number, wrong: boolean) => {
    status.clear();
    const input = h('input', { type: 'password', autocomplete: 'off', 'aria-label': t('redactPassword') });
    const form = h(
      'form',
      { class: 'password-form' },
      h('p', {}, `${file.file.name}: ${wrong ? t('redactPasswordWrong') : t('redactPassword')}`),
      input,
      h('button', { type: 'submit', class: 'btn primary' }, t('redactPasswordButton')),
      h('button', { type: 'button', class: 'btn', onclick: () => (close(), showDrop()) }, t('otherFile')),
    );
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void open(file, bytes, mine, input.value);
    });
    el.replaceChildren(form);
    input.focus();
  };

  const load = async (file: WorkFile) => {
    close();
    const mine = turn;
    status.info(t('fileReading', { name: file.file.name }));
    try {
      const bytes = await readBytes(file.file);
      if (mine === turn) await open(file, bytes, mine);
    } catch (err) {
      showDrop();
      status.fail(err, file.file.name);
    }
  };

  ctx.onFiles((added) => {
    files.push(...added);
    void load(added[0]);
  });
  // After the caller has put the interface on the page.
  if (files.length) queueMicrotask(() => void load(files[0]));
  else showDrop();
  return {
    el,
    destroy: () => {
      turn++;
      void current?.pdf.loadingTask.destroy();
    },
  };
}
