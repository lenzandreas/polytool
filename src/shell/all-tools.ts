import { h } from '../ui/dom.ts';
import { st, type Key } from '../i18n/shell.ts';
import { t as ct, type Key as CKey } from '../i18n/convert.ts';
import { CATEGORIES, FORMATS, fmt } from '../engines/formats.ts';
import { targetsFor } from '../engines/convert/targets.ts';
import { GROUPS, TOOLS, searchTools } from '../registry.ts';
import { toolCard } from './home.ts';

export function allToolsView(): HTMLElement {
  const input = h('input', { type: 'search', class: 'tool-search', placeholder: st('searchTools'), 'aria-label': st('searchTools') });
  const list = h('div', {});
  const render = () => {
    const found = input.value.trim() ? searchTools(input.value) : TOOLS;
    list.replaceChildren(
      ...GROUPS.map((g) => ({ g, tools: found.filter((x) => x.group === g) }))
        .filter((x) => x.tools.length)
        .map(({ g, tools }) => h('section', { class: 'tool-group' }, h('h2', {}, st(`group_${g}` as Key)), h('div', { class: 'cards' }, tools.map((x) => toolCard(x))))),
    );
    if (!found.length) list.append(h('p', { class: 'muted' }, st('noTools', { q: input.value })));
  };
  input.addEventListener('input', render);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') list.querySelector<HTMLAnchorElement>('a.card')?.click();
  });
  render();
  queueMicrotask(() => matchMedia('(pointer: fine)').matches && input.focus({ preventScroll: true }));
  return h(
    'div',
    { class: 'all-tools' },
    h('h1', {}, st('allTools')),
    h('p', { class: 'lead' }, st('allToolsLead')),
    input,
    list,
    h('details', { class: 'more formats' }, h('summary', {}, st('formats')), formatGrid()),
  );
}

function formatGrid(): HTMLElement {
  const chips = (ids: string[]) => h('div', { class: 'chips' }, ids.map((id) => h('span', { class: 'chip' }, fmt(id).label)));
  return h(
    'div',
    { class: 'format-grid' },
    CATEGORIES.map((c) => {
      const from = FORMATS.filter((f) => f.category === c && targetsFor(f.id).length).map((f) => f.id);
      const into = new Set(from.flatMap(targetsFor));
      return h(
        'div',
        { class: `format-card cat-${c}` },
        h('h3', {}, ct(`cat_${c}` as CKey)),
        h('div', { class: 'label' }, ct('from')),
        chips(from),
        h('div', { class: 'label' }, ct('into')),
        chips(FORMATS.map((f) => f.id).filter((id) => into.has(id))),
      );
    }),
  );
}
