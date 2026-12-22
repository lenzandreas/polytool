import { h } from '../ui/dom.ts';
import { st } from '../i18n/shell.ts';

/** Asks for the password of a protected file. Resolves to null if the user cancels. */
export function askPassword(name: string, wrong: boolean): Promise<string | null> {
  return new Promise((resolve) => {
    const input = h('input', { type: 'password', autocomplete: 'off', 'aria-label': st('passwordTitle') });
    const dialog = h(
      'dialog',
      { class: 'dialog' },
      h(
        'form',
        { method: 'dialog' },
        h('h2', {}, st('passwordTitle')),
        h('p', { class: wrong ? 'error-text' : '' }, st(wrong ? 'passwordWrong' : 'passwordText', { name })),
        input,
        h(
          'div',
          { class: 'dialog-actions' },
          h('button', { type: 'button', class: 'btn', onclick: () => dialog.close('') }, st('cancel')),
          h('button', { type: 'submit', class: 'btn primary', value: 'ok' }, st('open')),
        ),
      ),
    );
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'ok' ? input.value : null);
    });
    document.body.append(dialog);
    dialog.showModal();
    input.focus();
  });
}
