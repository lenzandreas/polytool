// The batch converter. Also the home of the image, audio and video editors:
// edits are stored with a file and applied when it is converted.
import type { FormatDef, OutFile, Options } from '../engines/types';
import { defaultOptions } from '../engines/types';
import { CATEGORIES, FORMATS, extOf, fmt } from '../engines/formats.ts';
import { converterFor, usesMediaEngine } from '../engines/convert';
import { targetsFor } from '../engines/convert/targets.ts';
import { setEngineDownloadListener } from '../engines/convert/media';
import { getLang, readSetting, writeSetting } from '../i18n/index.ts';
import { t, type Key } from '../i18n/convert.ts';
import type { EditRecipe } from '../editor/recipe';
import { audioParts } from '../editor/recipe';
import { editorKind, openEditor } from '../editor';
import { et } from '../editor/strings';
import { h } from '../ui/dom.ts';
import { dropzone, moreOptions } from '../ui/widgets.ts';
import { icon } from '../shell/icons.ts';
import { canSaveToFolder, formatBytes, saveFiles, saveToFolder } from '../shell/save.ts';
import { getFiles, removeFile, type WorkFile } from '../shell/store.ts';
import type { Preset } from '../registry.ts';
import type { ToolContext } from './types';

type Status = 'idle' | 'queued' | 'working' | 'done' | 'error';
interface Item {
  source: WorkFile;
  file: File;
  from: FormatDef;
  to: string;
  status: Status;
  progress: number;
  note: string;
  outputs: OutFile[];
  error: string;
  row: HTMLLIElement;
  thumbUrl?: string;
  /** Settings at the time the conversion was started. */
  options?: Options;
  edit?: EditRecipe;
  editThumbUrl?: string;
}

/* ------------------------------------------------------------ state that outlives the page */

/** Edits, targets and results stay with a file when the user looks at another tool and comes back. */
const known = new WeakMap<WorkFile, Item>();
const queue: Item[] = [];
let running = false;
let view: View | undefined;

const OPTIONS = 'polytool.options';
function savedOptions(): Options {
  try {
    return { ...defaultOptions, ...JSON.parse(readSetting(OPTIONS) ?? '{}'), trimStart: '', trimEnd: '' };
  } catch {
    return { ...defaultOptions };
  }
}

/** Formats every browser can show in an <img>. */
const PREVIEWABLE = new Set(['png', 'jpg', 'webp', 'gif', 'bmp', 'svg', 'avif', 'ico']);

const DEFAULT_TARGET: Record<string, string> = {
  png: 'jpg', jpg: 'png', webp: 'png', avif: 'png', gif: 'png', bmp: 'png', ico: 'png', tiff: 'png', svg: 'png', heic: 'jpg',
  pdf: 'png', docx: 'pdf', html: 'pdf', md: 'html', txt: 'pdf',
  csv: 'xlsx', tsv: 'xlsx', xlsx: 'csv', xls: 'xlsx', ods: 'xlsx', json: 'csv', xml: 'json', yaml: 'json', toml: 'json',
  mp4: 'mp3', webm: 'mp4', mov: 'mp4', mkv: 'mp4', avi: 'mp4', wmv: 'mp4', flv: 'mp4', mpeg: 'mp4', '3gp': 'mp4', ogv: 'mp4',
  mp3: 'wav', wav: 'mp3', ogg: 'mp3', opus: 'mp3', flac: 'mp3', m4a: 'mp3', aac: 'mp3', wma: 'mp3', aiff: 'mp3', amr: 'mp3',
};

/** Best target: the one asked for, else (for "keep the format") the closest, else the usual one. */
function pickTarget(from: string, wanted?: string): string {
  const targets = targetsFor(from);
  if (wanted && targets.includes(wanted)) return wanted;
  return targets.includes(DEFAULT_TARGET[from]) ? DEFAULT_TARGET[from] : targets[0] ?? '';
}

/* ------------------------------------------------------------ running */

function resetItem(item: Item): void {
  item.status = 'idle';
  item.outputs = [];
  item.error = '';
  item.progress = 0;
  item.note = '';
}

function enqueue(list: Item[]): void {
  for (const item of list) {
    if (!item.to || item.status === 'working' || item.status === 'queued') continue;
    resetItem(item);
    item.status = 'queued';
    item.options = { ...options };
    queue.push(item);
    updateRow(item);
  }
  view?.refresh();
  void pump();
}

async function pump(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const item = queue.shift()!;
      if (!getFiles().includes(item.source)) continue; // removed in the meantime
      await runItem(item);
      view?.refresh();
    }
  } finally {
    running = false;
  }
}

let engineItem: Item | null = null;
setEngineDownloadListener((loaded, total) => {
  if (!engineItem) return;
  engineItem.note = `${t('loadingEngine')} ${total ? `${Math.round((loaded / total) * 100)}%` : formatBytes(loaded)}`;
  updateRow(engineItem);
});

let options = savedOptions();

async function runItem(item: Item): Promise<void> {
  const from = item.from.id;
  const converter = converterFor(from, item.to);
  if (!converter) return;
  item.status = 'working';
  item.progress = 0;
  item.note = usesMediaEngine(from, item.to) ? t('loadingEngine') : '';
  engineItem = item;
  updateRow(item);
  let lastPaint = 0;
  try {
    item.outputs = await converter.convert(
      item.file,
      from,
      item.to,
      item.options ?? options,
      (p, msg) => {
        if (msg !== 'engine') item.note = '';
        item.progress = Math.max(0, Math.min(1, p));
        const now = performance.now();
        if (now - lastPaint > 80) {
          lastPaint = now;
          updateRow(item);
        }
      },
      item.edit,
    );
    item.status = 'done';
    item.progress = 1;
  } catch (e) {
    console.error(e);
    item.status = 'error';
    item.error = (e as Error)?.message || String(e);
  } finally {
    engineItem = null;
    item.note = '';
  }
  updateRow(item);
}

/* ------------------------------------------------------------ rows */

function fillTargets(sel: HTMLSelectElement, targets: string[], from: string | undefined, selected: string, placeholder?: string): void {
  sel.replaceChildren();
  if (placeholder) sel.append(h('option', { value: '' }, placeholder));
  // HTML/Markdown produced from data inputs are tables, so list them with the data formats.
  const fromData = !!from && fmt(from).category === 'data';
  const isTable = (id: string) => fromData && (id === 'html' || id === 'md');
  for (const cat of CATEGORIES) {
    const list = targets.filter((id) => (isTable(id) ? 'data' : fmt(id).category) === cat);
    if (!list.length) continue;
    sel.append(
      h(
        'optgroup',
        { label: t(`cat_${cat}` as Key) },
        list.map((id) => {
          let label = fmt(id).label;
          if (isTable(id)) label += getLang() === 'de' ? '-Tabelle' : ' table';
          if (id === from) label += ` ${t('sameFormatHint')}`;
          return h('option', { value: id, selected: id === selected }, label);
        }),
      ),
    );
  }
  sel.value = selected;
}

function itemFor(source: WorkFile, wanted?: string): Item {
  let item = known.get(source);
  if (!item) {
    const from = source.format!;
    item = { source, file: source.file, from, to: pickTarget(from.id, wanted), status: 'idle', progress: 0, note: '', outputs: [], error: '', row: null! };
    item.row = buildRow(item);
    known.set(source, item);
  } else if (wanted && item.to !== wanted && item.status !== 'working' && item.status !== 'queued') {
    const to = pickTarget(item.from.id, wanted);
    if (to !== item.to) resetItem(item);
    item.to = to;
  }
  updateRow(item);
  return item;
}

const badge = (item: Item) => (extOf(item.file.name) || item.from.id).slice(0, 4).toUpperCase();

function buildRow(item: Item): HTMLLIElement {
  const thumb = h('div', { class: 'thumb' });
  if (PREVIEWABLE.has(item.from.id)) {
    item.thumbUrl = URL.createObjectURL(item.file);
    const img = h('img', { src: item.thumbUrl, alt: '', loading: 'lazy' });
    img.addEventListener('error', () => img.replaceWith(h('span', {}, badge(item))));
    thumb.append(img);
  } else thumb.append(h('span', {}, badge(item)));

  const sel = h('select', { class: 'target' });
  sel.addEventListener('change', () => {
    item.to = sel.value;
    if (item.status === 'done' || item.status === 'error') resetItem(item);
    updateRow(item);
    view?.refresh();
  });
  const edit = h('button', { type: 'button', class: 'btn small edit-btn', onclick: () => void editItem(item) }, icon('edit'), h('span', { class: 'edit-label' }));
  edit.hidden = !editorKind(item.from.category);
  return h(
    'li',
    { class: `file cat-${item.from.category}` },
    thumb,
    h('div', { class: 'info' }, h('div', { class: 'name', title: item.file.name }, item.file.name), h('div', { class: 'meta' })),
    edit,
    h('span', { class: 'arrow', 'aria-hidden': 'true' }, '→'),
    sel,
    h('div', { class: 'action' }),
    h('button', { type: 'button', class: 'icon-btn small remove', onclick: () => view?.remove(item) }, icon('close')),
    h('div', { class: 'progress' }, h('div', { class: 'bar' })),
  );
}

function updateRow(item: Item): void {
  const li = item.row;
  li.dataset.status = item.status;
  const find = <T extends HTMLElement>(q: string) => li.querySelector<T>(q)!;

  let info = `${formatBytes(item.file.size)} · ${item.from.label}`;
  if (item.status === 'done' && item.outputs.length) {
    const size = item.outputs.reduce((a, o) => a + o.blob.size, 0);
    info += `  →  ${item.outputs.length > 1 ? t('outputs', { n: item.outputs.length }) + ' · ' : ''}${formatBytes(size)}`;
    if (item.outputs.length === 1 && item.file.size > 0) {
      const diff = Math.round((1 - size / item.file.size) * 100);
      if (Math.abs(diff) >= 1 && diff > -1000) info += ` (${diff > 0 ? t('smaller', { p: diff }) : t('larger', { p: -diff })})`;
    }
  }
  const meta = find('.meta');
  meta.replaceChildren(info);
  if (item.outputs.some((o) => o.dataLost)) meta.append(h('span', { class: 'data-lost', title: t('hiddenLostHint') }, t('hiddenLost')));
  if (item.edit) {
    const parts = item.edit.kind === 'audio' ? audioParts(item.edit).filter((p) => !p.skip).length : 1;
    meta.prepend(h('span', { class: 'edited-badge' }, parts > 1 ? `${et('edited')} · ${t('outputs', { n: parts })}` : et('edited')), ' ');
  }
  const busy = item.status === 'working' || item.status === 'queued';
  const edit = find<HTMLButtonElement>('.edit-btn');
  edit.disabled = busy;
  edit.title = et('edit');
  find('.edit-label').textContent = et('edit');
  li.classList.toggle('edited', !!item.edit);
  const remove = find('.remove');
  remove.title = t('remove');
  remove.setAttribute('aria-label', `${t('remove')}: ${item.file.name}`);

  const sel = find<HTMLSelectElement>('select.target');
  if (sel.dataset.lang !== getLang() || sel.dataset.value !== item.to) fillTargets(sel, targetsFor(item.from.id), item.from.id, item.to);
  sel.dataset.lang = getLang();
  sel.dataset.value = item.to;
  sel.disabled = busy;
  sel.setAttribute('aria-label', `${item.file.name}: ${t('to')}`);

  find('.bar').style.width = `${Math.round(item.progress * 100)}%`;
  find('.action').replaceChildren(...actionFor(item));
}

function actionFor(item: Item): HTMLElement[] {
  switch (item.status) {
    case 'idle':
      return [h('button', { type: 'button', class: 'btn small', disabled: !item.to, onclick: () => enqueue([item]) }, runLabel(item))];
    case 'queued':
      return [h('span', { class: 'status muted' }, t('queued'))];
    case 'working':
      return [h('span', { class: 'status' }, item.note || `${t('converting')} ${Math.round(item.progress * 100)}%`)];
    case 'done':
      return [h('button', { type: 'button', class: 'btn small success', onclick: () => void saveFiles(item.outputs, zipNameFor(item)) }, icon('save'), t('download'))];
    case 'error':
      return [
        h('span', { class: 'status error', title: item.error }, `${t('failed')}: ${item.error}`),
        h('button', { type: 'button', class: 'btn small', onclick: () => enqueue([item]) }, t('retry')),
      ];
  }
}

/** Nothing is "converted" when the format stays the same. */
const runLabel = (item: Item) => t(item.to === item.from.id ? 'apply' : 'convert');
const zipNameFor = (item: Item) => `${item.file.name.replace(/\.[^.]+$/, '')}-${item.to}.zip`;

/* ------------------------------------------------------------ editing */

let editorOpen = false;
async function editItem(item: Item, runAfterwards = false): Promise<void> {
  const kind = editorKind(item.from.category);
  if (!kind || editorOpen || !view) return;
  const { ctx } = view;
  editorOpen = true;
  try {
    await openEditor(kind, {
      file: item.file,
      from: item.from.id,
      edit: item.edit,
      apply(edit, thumb) {
        item.edit = edit;
        if (item.status === 'done' || item.status === 'error') resetItem(item);
        setEditThumb(item, edit ? thumb : undefined);
        updateRow(item);
        view?.refresh();
        // Videos can take minutes, so those wait for the button.
        if (runAfterwards && edit && kind !== 'video') enqueue([item]);
      },
      addFile: (f) => void ctx.receive([f]),
      toast: (msg) => ctx.toast(msg),
    });
  } catch (e) {
    console.error(e);
    ctx.toast(et('loadFailed', { msg: (e as Error).message }), true);
  } finally {
    editorOpen = false;
  }
}

function setEditThumb(item: Item, thumb: Blob | undefined): void {
  if (item.editThumbUrl) URL.revokeObjectURL(item.editThumbUrl);
  item.editThumbUrl = thumb ? URL.createObjectURL(thumb) : undefined;
  const box = item.row.querySelector<HTMLElement>('.thumb')!;
  const url = item.editThumbUrl ?? item.thumbUrl;
  box.replaceChildren(url ? h('img', { alt: '', src: url }) : h('span', {}, badge(item)));
}

/* ------------------------------------------------------------ the page */

interface View {
  ctx: ToolContext;
  refresh(): void;
  remove(item: Item): void;
}

export function mountConvert(root: HTMLElement, ctx: ToolContext, preset: Preset): () => void {
  let items: Item[] = [];
  options = { ...savedOptions(), ...preset.options };

  const list = h('ul', { class: 'file-list' });
  const bulk = h('select', { 'aria-label': t('convertAllTo') });
  const bulkBox = h('label', { class: 'inline-select' }, h('span', {}, t('convertAllTo')), bulk);
  const button = (label: string, onclick: () => void, cls = '') => h('button', { type: 'button', class: `btn ${cls}`, onclick }, label);
  const outputs = () => items.filter((i) => i.status === 'done').flatMap((i) => i.outputs);
  const run = button(t('convertAll'), () => enqueue(items.filter((i) => i.status === 'idle' || i.status === 'error')), 'primary');
  const save = button(t('downloadAll'), () => void saveFiles(outputs(), `polytool-${new Date().toISOString().slice(0, 10)}.zip`), 'primary');
  const folder = button(t('saveToFolder'), () => void saveToFolder(outputs()));
  const next = button(t('continueWith'), () => void ctx.continueWith(outputs()));
  const settings = buildSettings(!!preset.options, () => {
    // Results made with other settings are out of date.
    for (const item of items) {
      if (item.status !== 'done') continue;
      resetItem(item);
      updateRow(item);
    }
    refresh();
  });
  const more = moreOptions('convert', settings.el);
  const panel = h('section', { class: 'panel' }, h('div', { class: 'toolbar' }, bulkBox), list);
  const bar = h('div', { class: 'actions' }, run, save, folder, next);

  const refresh = () => {
    const has = items.length > 0;
    for (const el of [panel, more, bar]) el.hidden = !has;
    const waiting = items.some((i) => i.status === 'idle' || i.status === 'error');
    const busy = items.some((i) => i.status === 'queued' || i.status === 'working');
    const done = outputs().length;
    run.hidden = !waiting && !busy;
    run.disabled = !waiting;
    run.textContent = items.length > 1 ? t('convertAll') : items[0] ? runLabel(items[0]) : '';
    save.hidden = next.hidden = !done;
    save.textContent = done > 1 ? t('downloadAll') : t('download');
    // Only one button should call for attention.
    save.classList.toggle('primary', !waiting && !busy);
    folder.hidden = done < 2 || !canSaveToFolder;
    list.classList.toggle('single', items.length === 1);

    // Union of everything the files can become.
    bulkBox.parentElement!.hidden = items.length < 2;
    const union = new Set(items.flatMap((i) => targetsFor(i.from.id)));
    const shared = items.every((i) => i.to === items[0].to) ? items[0]?.to ?? '' : '';
    fillTargets(bulk, FORMATS.map((f) => f.id).filter((id) => union.has(id)), undefined, shared, t('choose'));
    settings.refresh(items);
  };

  const add = (files: WorkFile[]) => {
    for (const f of files) {
      const item = itemFor(f, preset.to?.(f.format!.id));
      items.push(item);
      list.append(item.row);
    }
    refresh();
    if (preset.edit && items.length === 1 && files.length && editorKind(items[0].from.category) && !items[0].edit) void editItem(items[0], true);
  };

  bulk.addEventListener('change', () => {
    for (const item of items) {
      if (!bulk.value || item.to === bulk.value || item.status === 'working' || item.status === 'queued') continue;
      if (!targetsFor(item.from.id).includes(bulk.value)) continue;
      item.to = bulk.value;
      resetItem(item);
      updateRow(item);
    }
    refresh();
  });

  view = {
    ctx,
    refresh,
    remove(item) {
      items = items.filter((i) => i !== item);
      const waiting = queue.indexOf(item);
      if (waiting >= 0) queue.splice(waiting, 1);
      item.row.remove();
      for (const url of [item.thumbUrl, item.editThumbUrl]) if (url) URL.revokeObjectURL(url);
      known.delete(item.source);
      removeFile(item.source);
      refresh();
    },
  };
  root.append(dropzone({ label: 'dropAny', accept: '', multiple: true, onFiles: (f) => void ctx.receive(f) }), panel, more, bar);
  ctx.onFiles(add);
  add(ctx.initial);

  const mine = view;
  return () => {
    if (view === mine) view = undefined;
  };
}

/* ------------------------------------------------------------ settings */

function buildSettings(temporary: boolean, onChange: () => void): { el: HTMLElement; refresh: (items: Item[]) => void } {
  /** Which conversions a setting matters for. */
  type Need = (from: FormatDef, to: FormatDef) => boolean;
  const settings: { el: HTMLElement; need: Need }[] = [];
  const number = (v: string) => Number(v) || null;
  const changed = () => {
    sync();
    // Values a preset came with are for this one job only.
    if (!temporary) {
      const { trimStart: _a, trimEnd: _b, ...keep } = options;
      writeSetting(OPTIONS, JSON.stringify(keep));
    }
    onChange();
  };
  const bind = <T extends HTMLInputElement | HTMLSelectElement>(el: T, value: string, set: (v: string) => void): T => {
    el.value = value;
    el.addEventListener('input', () => {
      set(el.value);
      changed();
    });
    return el;
  };
  const select = (id: string, choices: [string, string][], value: string, set: (v: string) => void) =>
    bind(h('select', { id }, choices.map(([v, label]) => h('option', { value: v }, label))), value, set);
  const setting = (id: string, label: string, need: Need, value: Node | null, ...body: (Node | null)[]) =>
    settings.push({ need, el: h('div', { class: 'setting' }, h('label', { for: id }, h('span', {}, label), value), body) });
  const hint = (key: Key) => h('p', { class: 'hint' }, t(key));

  const qualityOut = h('output', {});
  const isMedia: Need = (from, to) => usesMediaEngine(from.id, to.id);
  setting(
    'opt-quality', t('quality'),
    (from, to) => ['jpg', 'webp', 'avif'].includes(to.id) || (to.id === 'pdf' && from.category === 'image'),
    qualityOut,
    bind(h('input', { type: 'range', id: 'opt-quality', min: 10, max: 100, step: 1 }), String(options.quality), (v) => (options.quality = Number(v))),
    hint('qualityHint'),
  );

  const percentOut = h('output', {});
  const percentBox = h('div', { class: 'sub' }, bind(h('input', { type: 'range', min: 5, max: 200, step: 5, 'aria-label': t('resizePercent') }), String(options.percent), (v) => (options.percent = Number(v))), percentOut);
  const size = (key: 'width' | 'height') =>
    h('label', {}, h('span', {}, t(key)), bind(h('input', { type: 'number', min: 1, placeholder: 'auto' }), options[key] ? String(options[key]) : '', (v) => (options[key] = number(v))));
  const dimsBox = h('div', { class: 'sub two' }, size('width'), h('span', { class: 'times' }, '×'), size('height'), hint('dimsHint'));
  setting(
    'opt-resize', t('resize'),
    (from, to) => (from.category === 'image' && to.category === 'image') || to.category === 'video' || (to.id === 'gif' && from.category === 'video'),
    null,
    select('opt-resize', [['none', t('resizeNone')], ['percent', t('resizePercent')], ['dims', t('resizeDims')]], options.resizeMode, (v) => (options.resizeMode = v as Options['resizeMode'])),
    percentBox,
    dimsBox,
  );
  setting(
    'opt-vq', t('videoQuality'),
    (_from, to) => to.category === 'video',
    null,
    select('opt-vq', [['high', t('vqHigh')], ['medium', t('vqMedium')], ['low', t('vqLow')]], options.videoQuality, (v) => (options.videoQuality = v as Options['videoQuality'])),
  );
  setting(
    'opt-ab', t('audioBitrate'),
    (from, to) => ['mp3', 'ogg', 'opus', 'm4a', 'aac'].includes(to.id) || (to.category === 'video' && from.category === 'video'),
    null,
    select('opt-ab', [64, 96, 128, 160, 192, 256, 320].map((n) => [String(n), `${n} kbps`]), String(options.audioBitrate), (v) => (options.audioBitrate = Number(v))),
  );
  const time = (key: 'trimStart' | 'trimEnd', placeholder: string) =>
    h('label', {}, h('span', {}, t(key)), bind(h('input', { type: 'text', id: `opt-${key}`, inputmode: 'decimal', placeholder }), '', (v) => (options[key] = v)));
  setting('opt-trimStart', t('trim'), isMedia, null, h('div', { class: 'sub two' }, time('trimStart', '0:00'), h('span', { class: 'times' }, '→'), time('trimEnd', '')), hint('trimHint'));
  setting(
    'opt-dpi', t('pdfDpi'),
    (from, to) => from.id === 'pdf' && to.category === 'image',
    null,
    select('opt-dpi', [72, 96, 150, 200, 300].map((n) => [String(n), `${n} dpi`]), String(options.pdfDpi), (v) => (options.pdfDpi = Number(v))),
  );

  const strip = h('input', { type: 'checkbox', id: 'opt-hidden', checked: options.removeHidden });
  strip.addEventListener('change', () => {
    options.removeHidden = strip.checked;
    changed();
  });
  settings.push({
    need: (from, to) => ['jpg', 'png', 'webp', 'heic', 'avif'].includes(from.id) && ['jpg', 'png', 'webp'].includes(to.id),
    el: h('div', { class: 'setting' }, h('span', { class: 'setting-title' }, t('hidden')), h('label', { class: 'tick', for: 'opt-hidden' }, strip, h('span', {}, t('hiddenRemove'))), hint('hiddenHint')),
  });

  const none = h('p', { class: 'muted small' }, t('noSettings'));
  const engine = h('p', { class: 'hint engine-note' }, t('engineNote'));
  const sync = () => {
    qualityOut.textContent = String(options.quality);
    percentOut.textContent = `${options.percent}%`;
    percentBox.hidden = options.resizeMode !== 'percent';
    dimsBox.hidden = options.resizeMode !== 'dims';
  };
  sync();
  return {
    el: h('div', { class: 'settings' }, settings.map((s) => s.el), none, engine),
    refresh(items) {
      const pairs = items.filter((i) => i.to).map((i) => [i.from, fmt(i.to)] as const);
      const needed = (need: Need) => pairs.some(([from, to]) => need(from, to));
      for (const s of settings) s.el.hidden = !needed(s.need);
      none.hidden = settings.some((s) => !s.el.hidden);
      engine.hidden = !needed(isMedia);
    },
  };
}
