import { h } from '../../ui/dom.ts';
import { t } from '../../i18n/pdf.ts';
import { Status, busy, checkbox, field, moreOptions } from '../../ui/widgets.ts';
import { pdfFile, stem } from '../../ui/files.ts';
import { singlePdf, type LoadedPdf } from '../../ui/single.ts';
import { CheckFailedError, hasSignature, protectPdf, unlockPdf } from '../../engines/pdf/protect.ts';
import { passwordTooLong } from '../../engines/pdf/qpdf-args.ts';
import type { Mount } from '../types';

export const mountPassword: Mount = (root, ctx) => {
  const status = new Status();
  const body = h('div', { class: 'tool-body' }, status.el);
  const slot = singlePdf({ ctx, status, onLoad: (doc) => build(doc), onClear: () => body.replaceChildren(status.el) });
  root.append(slot.el, body);

  const build = async (doc: LoadedPdf) => {
    // Set for every encrypted file, also for those that open without a password.
    const encrypted = (await doc.pdf.getPermissions()) !== null;
    const pages = doc.pdf.numPages;

    const run = (button: HTMLButtonElement, suffix: string, work: () => Promise<Uint8Array>) =>
      busy(button, status, async () => {
        ctx.clearResult();
        try {
          const out = await work();
          status.clear();
          ctx.deliver([pdfFile(out, `${stem(doc.name)}-${suffix}.pdf`)], { note: t(button === remove ? 'pwRemoved' : 'pwSet') });
        } catch (err) {
          if (err instanceof CheckFailedError) return status.error(t('pwCheckFailed'));
          status.fail(err, doc.name);
        }
      });

    // --- set
    const input = h('input', { type: 'password', autocomplete: 'new-password', spellcheck: 'false', autocapitalize: 'off' });
    const repeat = h('input', { type: 'password', autocomplete: 'new-password', spellcheck: 'false', autocapitalize: 'off' });
    const repeatField = field(t('pwRepeat'), repeat);
    const show = checkbox(t('pwShow'));
    show.input.addEventListener('change', () => {
      input.type = show.input.checked ? 'text' : 'password';
      // Whoever can read it does not have to type it twice.
      repeatField.hidden = show.input.checked;
    });
    const [print, copy, change] = [checkbox(t('pwNoPrint')), checkbox(t('pwNoCopy')), checkbox(t('pwNoChange'))];
    const set = h('button', { type: 'submit', class: `btn ${encrypted ? '' : 'primary'}` }, t(encrypted ? 'pwChange' : 'pwProtect'));
    const form = h(
      'form',
      { class: 'pw-form' },
      h('div', { class: 'form-grid' }, field(t(encrypted ? 'pwNew' : 'pwPassword'), input), repeatField),
      show.el,
      h('p', { class: 'hint' }, t('pwHint')),
      moreOptions('password', h('p', { class: 'field-label' }, t('pwLimits')), print.el, copy.el, change.el, h('p', { class: 'hint' }, t('pwLimitsHint'))),
      h('div', { class: 'actions' }, set),
    );
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const password = input.value;
      const wrong = (key: 'pwEmpty' | 'pwTooLong' | 'pwDiffer', el: HTMLInputElement) => {
        ctx.clearResult();
        status.error(t(key));
        el.focus();
      };
      if (!password) return wrong('pwEmpty', input);
      if (passwordTooLong(password)) return wrong('pwTooLong', input);
      if (!show.input.checked && repeat.value !== password) return wrong('pwDiffer', repeat);
      const limits = { print: print.input.checked, copy: copy.input.checked, change: change.input.checked };
      void run(set, t('pwSuffixSet'), () => protectPdf(doc.bytes, password, limits, pages, doc.password));
    });
    form.addEventListener('input', () => ctx.clearResult());

    // --- remove
    const remove = h('button', { type: 'button', class: 'btn primary' }, t(doc.password === undefined ? 'pwRemoveLimits' : 'pwRemove'));
    remove.addEventListener('click', () => void run(remove, t('pwSuffixRemoved'), () => unlockPdf(doc.bytes, pages, doc.password)));

    body.replaceChildren(
      ...(hasSignature(doc.bytes) ? [h('p', { class: 'notice' }, t('fillSigned'))] : []),
      ...(encrypted
        ? [
            h('p', { class: 'pw-state' }, t(doc.password === undefined ? 'pwIsLimited' : 'pwIsProtected')),
            h('div', { class: 'actions' }, remove),
            status.el,
            h('details', { class: 'more-options' }, h('summary', {}, t('pwOther')), h('div', { class: 'more-body' }, form)),
          ]
        : [form, status.el]),
    );
  };
  return slot.destroy;
};
