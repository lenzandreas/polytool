import { h } from '../ui/dom.ts';

const el = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite', hidden: true });
let timer = 0;

export function toast(msg: string, error = false): void {
  if (!el.isConnected) document.body.append(el);
  el.textContent = msg;
  el.classList.toggle('error', error);
  el.hidden = false;
  clearTimeout(timer);
  timer = window.setTimeout(() => (el.hidden = true), 6000);
}
