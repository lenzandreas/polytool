import { h } from '../ui/dom.ts';
import { st } from '../i18n/shell.ts';
import { extOf } from '../engines/formats.ts';
import { POPULAR, selectionOf, suggest, toolById, type Suggestion, type ToolDef } from '../registry.ts';
import { icon } from './icons.ts';
import { formatBytes } from './save.ts';
import { clearFiles, getFiles, removeFile, type WorkFile } from './store.ts';
import { filePicker } from './picker.ts';

/** Formats every browser can show in an <img>. */
const PREVIEWABLE = new Set(['png', 'jpg', 'webp', 'gif', 'bmp', 'svg', 'avif', 'ico']);

const thumbs = new WeakMap<WorkFile, HTMLElement>();
function thumb(f: WorkFile): HTMLElement {
  let el = thumbs.get(f);
  if (el) return el;
  const label = (extOf(f.file.name) || f.format?.id || '?').slice(0, 4).toUpperCase();
  el = h('div', { class: `thumb cat-${f.format?.category ?? 'unknown'}` }, h('span', {}, label));
  if (f.format && PREVIEWABLE.has(f.format.id)) {
    const url = URL.createObjectURL(f.file);
    const img = h('img', { alt: '', src: url });
    const box = el;
    img.addEventListener('load', () => {
      box.replaceChildren(img);
      URL.revokeObjectURL(url);
    });
    img.addEventListener('error', () => URL.revokeObjectURL(url));
  }
  thumbs.set(f, el);
  return el;
}

function fileRow(f: WorkFile): HTMLElement {
  return h(
    'li',
    { class: f.format ? '' : 'unsupported' },
    thumb(f),
    h(
      'div',
      { class: 'info' },
      h('div', { class: 'name', title: f.file.name }, f.file.name),
      h('div', { class: 'meta' }, `${formatBytes(f.file.size)} · ${f.format?.label ?? st('unsupported')}`),
    ),
    h('button', { type: 'button', class: 'icon-btn small', title: st('removeFile', { name: f.file.name }), 'aria-label': st('removeFile', { name: f.file.name }), onclick: () => removeFile(f) }, icon('close')),
  );
}

export function toolCard(tool: ToolDef, opts: { title?: string; hint?: string; main?: boolean } = {}): HTMLElement {
  return h(
    'a',
    { href: `#${tool.id}`, class: `card group-${tool.group}${opts.main ? ' main' : ''}`, 'data-tool': tool.id },
    h('span', { class: 'card-icon' }, icon(tool.icon)),
    h('span', { class: 'card-text' }, h('strong', {}, opts.title ?? tool.title()), h('span', {}, tool.desc()), opts.hint ? h('span', { class: 'card-hint' }, opts.hint) : null),
  );
}

export function homeView(): HTMLElement {
  const files = getFiles();
  if (!files.length) {
    return h(
      'div',
      { class: 'home' },
      h(
        'section',
        { class: 'hero' },
        h('h1', {}, st('tagline')),
        h('p', { class: 'privacy' }, icon('shield'), h('span', {}, st('privacy'))),
      ),
      filePicker({ big: true }),
      h(
        'section',
        { class: 'popular' },
        h('p', { class: 'muted' }, st('popular')),
        h(
          'div',
          { class: 'popular-list' },
          POPULAR.map((id) => toolById(id)!).map((x) => h('a', { class: `pill group-${x.group}`, href: `#${x.id}` }, icon(x.icon), x.title())),
          h('a', { class: 'pill', href: '#tools' }, icon('grid'), st('allTools')),
        ),
      ),
    );
  }

  const formats = files.map((f) => f.format?.id);
  const { top, more } = suggest(formats);
  const selection = selectionOf(formats);
  const card = (s: Suggestion, main = false) =>
    toolCard(s.tool, {
      title: s.tool.suggestTitle?.(selection),
      hint: s.uses < files.length ? st('usesSome', { n: s.uses, total: files.length }) : undefined,
      main,
    });
  // If nothing fits all files at once, the general list is the suggestion.
  const shown = top.length ? top : more;
  const rest = top.length ? more : [];

  return h(
    'div',
    { class: 'home has-files' },
    h(
      'section',
      { class: 'panel' },
      h(
        'div',
        { class: 'panel-head' },
        h('h2', {}, st('files'), h('span', { class: 'count' }, ` (${files.length})`)),
        h('button', { type: 'button', class: 'btn ghost small', onclick: clearFiles }, st('clearFiles')),
      ),
      h('ul', { class: 'work-files' }, files.map(fileRow)),
      filePicker({ big: false }),
    ),
    h(
      'section',
      { class: 'suggestions' },
      h('h1', {}, shown.length ? st('suggestions') : st('nothingFits')),
      h('div', { class: 'cards' }, shown.map((s, i) => card(s, i === 0 && top.length > 0))),
      rest.length
        ? h('details', { class: 'more' }, h('summary', {}, st('moreForFiles', { n: rest.length })), h('div', { class: 'cards' }, rest.map((s) => card(s))))
        : null,
    ),
  );
}
