import './styles/base.css';
import './styles/pdf.css';
import './styles/convert.css';
import { h } from './ui/dom.ts';
import { getLang, setLang, writeSetting, type Lang } from './i18n/index.ts';
import { st } from './i18n/shell.ts';
import { toolById } from './registry.ts';
import { homeView } from './shell/home.ts';
import { allToolsView } from './shell/all-tools.ts';
import { openTool, type OpenTool } from './shell/tool-page.ts';
import { addFiles, onFilesChanged } from './shell/store.ts';
import { icon } from './shell/icons.ts';
import { askPassword } from './shell/password.ts';
import { setPasswordAsker } from './engines/ask.ts';
import { offlineControl, registerOffline } from './shell/offline.ts';

const REPO = 'https://github.com/lenzandreas/polytool';
const app = document.getElementById('app')!;
const main = h('main', { class: 'wrap' });
let open: OpenTool | undefined;

const route = () => location.hash.replace(/^#\/?/, '');

function header(): HTMLElement {
  const lang = (id: Lang, label: string) =>
    h(
      'button',
      {
        type: 'button',
        'aria-pressed': String(id === getLang()),
        onclick: () => {
          if (id === getLang()) return;
          setLang(id);
          render();
        },
      },
      label,
    );
  return h(
    'header',
    { class: 'topbar' },
    h(
      'div',
      { class: 'wrap topbar-inner' },
      h('a', { class: 'brand', href: '#' }, h('img', { class: 'logo', src: './favicon.svg', alt: '' }), h('span', {}, 'PolyTool')),
      h(
        'div',
        { class: 'top-actions' },
        h('a', { class: 'btn ghost', href: '#tools', 'aria-current': route() === 'tools' ? 'page' : undefined, title: `${st('allTools')} (Ctrl+K)` }, icon('grid'), h('span', { class: 'wide-only' }, st('allTools'))),
        h('div', { class: 'seg', role: 'group', 'aria-label': st('language') }, lang('en', 'EN'), lang('de', 'DE')),
        h('button', { type: 'button', class: 'icon-btn', title: st('theme'), 'aria-label': st('theme'), onclick: toggleTheme }, icon('sun', 'i-sun'), icon('moon', 'i-moon')),
      ),
    ),
  );
}

function toggleTheme(): void {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  writeSetting('polytool.theme', next);
}

function footer(): HTMLElement {
  return h(
    'footer',
    { class: 'footer' },
    h('span', {}, st('footer')),
    offlineControl(),
    h('a', { href: REPO, rel: 'noopener noreferrer', target: '_blank' }, st('sourceCode')),
    h('a', { href: './licenses.txt', target: '_blank' }, st('licenses')),
  );
}

function render(): void {
  open?.close();
  open = undefined;
  const id = route();
  const tool = toolById(id);
  document.title = tool ? `${tool.title()} · PolyTool` : 'PolyTool';
  if (tool) {
    open = openTool(tool);
    main.replaceChildren(open.el);
  } else main.replaceChildren(id === 'tools' ? allToolsView() : homeView());
  app.replaceChildren(header(), main, footer());
}

setLang(getLang());
setPasswordAsker(askPassword);
window.addEventListener('hashchange', () => {
  render();
  window.scrollTo(0, 0);
});
onFilesChanged(() => {
  if (!open && route() !== 'tools') main.replaceChildren(homeView());
});

window.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k' && !document.querySelector('.editor, dialog[open]')) {
    e.preventDefault();
    location.hash = '#tools';
  }
});

// Files can be dropped or pasted anywhere; the open tool gets them first.
async function receive(files: File[]): Promise<void> {
  if (!files.length || document.querySelector('.editor, dialog[open]')) return;
  if (open) return open.receive(files);
  await addFiles(files);
  if (route() === 'tools') location.hash = '#';
}

const overlay = h('div', { class: 'drag-overlay', 'aria-hidden': 'true' }, h('div', {}));
document.body.append(overlay);
const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files');
let depth = 0;
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  depth++;
  overlay.firstElementChild!.textContent = st('dropTitle');
  overlay.classList.add('show');
});
window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  depth = Math.max(0, depth - 1);
  if (!depth) overlay.classList.remove('show');
});
window.addEventListener('dragover', (e) => {
  if (hasFiles(e)) e.preventDefault();
});
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  depth = 0;
  overlay.classList.remove('show');
  void receive([...(e.dataTransfer?.files ?? [])]);
});
window.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (!files.length) return;
  e.preventDefault();
  // Screenshots all arrive as "image.png"; give them distinct names.
  void receive(
    files.map((f, i) => (f.name && f.name !== 'image.png' ? f : new File([f], `pasted-${Date.now()}-${i + 1}.${f.type.split('/')[1] || 'bin'}`, { type: f.type }))),
  );
});

render();
registerOffline();
