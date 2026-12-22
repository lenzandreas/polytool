import './style.css';
import type { FormatDef, OutFile, Options } from './types';
import { defaultOptions } from './types';
import { CATEGORIES, FORMATS, detectFormat, fmt, extOf } from './formats';
import { converterFor, targetsFor, usesMediaEngine } from './converters';
import { setEngineDownloadListener } from './converters/media';
import { getLang, setLang, t, type Key, type Lang } from './i18n';
import type { EditRecipe } from './editor/recipe';
import { audioParts } from './editor/recipe';
import { editorKind, openEditor } from './editor';
import { et } from './editor/strings';

/* ------------------------------------------------------------ state */

type Status = 'idle' | 'queued' | 'working' | 'done' | 'error';
interface Item {
  id: number;
  file: File;
  from?: FormatDef;
  to: string;
  status: Status;
  progress: number;
  note: string;
  outputs: OutFile[];
  error: string;
  row: HTMLLIElement;
  thumbUrl?: string;
  edit?: EditRecipe;
  editThumbUrl?: string;
}

const items: Item[] = [];
let nextId = 1;
const queue: Item[] = [];
let running = false;

const opts: Options = { ...defaultOptions, ...JSON.parse(localStorage.getItem('options') ?? '{}') };
opts.trimStart = '';
opts.trimEnd = '';
const saveOpts = () => {
  const { trimStart: _a, trimEnd: _b, ...rest } = opts;
  localStorage.setItem('options', JSON.stringify(rest));
};

/* ------------------------------------------------------------ dom helpers */

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: (Node | string)[]) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  el.append(...children);
  return el;
}

const fileList = $<HTMLUListElement>('#file-list');
const workspace = $('#workspace');
const bulkSelect = $<HTMLSelectElement>('#bulk-target');

function formatBytes(n: number) {
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) (n /= 1024), i++;
  return `${n.toFixed(i && n < 10 ? 1 : 0).replace('.', getLang() === 'de' ? ',' : '.')} ${u[i]}`;
}

const PREVIEWABLE = new Set(['png', 'jpg', 'webp', 'gif', 'bmp', 'svg', 'avif', 'ico']);

/* ------------------------------------------------------------ default targets */

const DEFAULT_TARGET: Record<string, string> = {
  png: 'jpg', jpg: 'png', webp: 'png', avif: 'png', gif: 'png', bmp: 'png', ico: 'png', tiff: 'png', svg: 'png', heic: 'jpg',
  pdf: 'png', docx: 'pdf', html: 'pdf', md: 'html', txt: 'pdf',
  csv: 'xlsx', tsv: 'xlsx', xlsx: 'csv', xls: 'xlsx', ods: 'xlsx', json: 'csv', xml: 'json', yaml: 'json', toml: 'json',
  mp4: 'mp3', webm: 'mp4', mov: 'mp4', mkv: 'mp4', avi: 'mp4', wmv: 'mp4', flv: 'mp4', mpeg: 'mp4', '3gp': 'mp4', ogv: 'mp4',
  mp3: 'wav', wav: 'mp3', ogg: 'mp3', opus: 'mp3', flac: 'mp3', m4a: 'mp3', aac: 'mp3', wma: 'mp3', aiff: 'mp3', amr: 'mp3',
};

/* ------------------------------------------------------------ target select */

function fillTargetSelect(sel: HTMLSelectElement, targets: string[], from: string | undefined, selected: string, placeholder?: string) {
  sel.replaceChildren();
  if (placeholder) sel.append(h('option', { value: '' }, placeholder));
  // HTML/Markdown produced from data inputs are tables, so list them with the data formats.
  const fromData = !!from && fmt(from).category === 'data';
  const groupOf = (id: string) => (fromData && (id === 'html' || id === 'md') ? 'data' : fmt(id).category);
  for (const cat of CATEGORIES) {
    const list = targets.filter((id) => groupOf(id) === cat);
    if (!list.length) continue;
    const group = h('optgroup', { label: t(`cat_${cat}` as Key) });
    for (const id of list) {
      let label = fmt(id).label;
      if (fromData && cat === 'data' && (id === 'html' || id === 'md')) label += getLang() === 'de' ? '-Tabelle' : ' table';
      if (id === from) label += ` ${t('sameFormatHint')}`;
      const o = h('option', { value: id }, label);
      if (id === selected) o.selected = true;
      group.append(o);
    }
    sel.append(group);
  }
}

/* ------------------------------------------------------------ rows */

function categoryOf(item: Item) {
  return item.from?.category ?? 'unknown';
}

function buildRow(item: Item): HTMLLIElement {
  const li = h('li', { class: `file cat-${categoryOf(item)}` });
  const ext = (item.from ? extOf(item.file.name) || item.from.ext[0] : extOf(item.file.name) || '?').slice(0, 4).toUpperCase();
  const thumb = h('div', { class: 'thumb' });
  if (item.from && PREVIEWABLE.has(item.from.id)) {
    item.thumbUrl = URL.createObjectURL(item.file);
    const img = h('img', { src: item.thumbUrl, alt: '', loading: 'lazy' });
    img.onerror = () => img.replaceWith(h('span', {}, ext));
    thumb.append(img);
  } else thumb.append(h('span', {}, ext));

  const info = h(
    'div',
    { class: 'info' },
    h('div', { class: 'name', title: item.file.name }, item.file.name),
    h('div', { class: 'meta' }),
  );

  const sel = h('select', { class: 'target', 'aria-label': t('to') });
  const action = h('div', { class: 'action' });
  const remove = h('button', { type: 'button', class: 'icon-btn small remove', title: t('remove'), 'aria-label': t('remove') });
  remove.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>';
  remove.onclick = () => removeItem(item);

  sel.onchange = () => {
    item.to = sel.value;
    if (item.status === 'done' || item.status === 'error') resetItem(item);
    updateRow(item);
    refreshChrome();
  };

  const arrow = h('span', { class: 'arrow', 'aria-hidden': 'true' }, '→');
  const progress = h('div', { class: 'progress' }, h('div', { class: 'bar' }));
  const editBtn = h('button', { type: 'button', class: 'btn small ghost edit-btn' });
  editBtn.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20l4-1L19 8l-3-3L5 16z"/><path d="m14 7 3 3"/></svg>';
  editBtn.append(h('span', { class: 'edit-label' }));
  editBtn.onclick = () => void editItem(item);
  if (!editorKind(item.from?.category)) editBtn.hidden = true;
  li.append(thumb, info, editBtn, arrow, sel, action, remove, progress);
  return li;
}

function resetItem(item: Item) {
  item.status = 'idle';
  item.outputs = [];
  item.error = '';
  item.progress = 0;
  item.note = '';
}

function updateRow(item: Item) {
  const li = item.row;
  li.dataset.status = item.status;
  const meta = li.querySelector('.meta')!;
  const sel = li.querySelector<HTMLSelectElement>('select.target')!;
  const action = li.querySelector<HTMLDivElement>('.action')!;
  const bar = li.querySelector<HTMLDivElement>('.bar')!;

  // meta line
  let metaText = `${formatBytes(item.file.size)} · ${item.from?.label ?? t('unsupported')}`;
  if (item.status === 'done' && item.outputs.length) {
    const outSize = item.outputs.reduce((a, o) => a + o.blob.size, 0);
    metaText += `  →  ${item.outputs.length > 1 ? t('outputs', { n: item.outputs.length }) + ' · ' : ''}${formatBytes(outSize)}`;
    if (item.outputs.length === 1 && item.file.size > 0) {
      const diff = Math.round((1 - outSize / item.file.size) * 100);
      if (Math.abs(diff) >= 1 && diff > -1000) metaText += ` (${diff > 0 ? t('smaller', { p: diff }) : t('larger', { p: -diff })})`;
    }
  }
  meta.replaceChildren(metaText);
  if (item.edit) {
    const parts = item.edit.kind === 'audio' ? audioParts(item.edit).filter((p) => !p.skip).length : 1;
    meta.prepend(h('span', { class: 'edited-badge' }, parts > 1 ? `${et('edited')} · ${t('outputs', { n: parts })}` : et('edited')), ' ');
  }
  const editBtn = li.querySelector<HTMLButtonElement>('.edit-btn')!;
  editBtn.disabled = item.status === 'working' || item.status === 'queued';
  editBtn.title = et('edit');
  editBtn.querySelector('.edit-label')!.textContent = et('edit');
  li.classList.toggle('edited', !!item.edit);

  // target select
  const targets = item.from ? targetsFor(item.from.id) : [];
  if (!targets.length) {
    sel.replaceChildren(h('option', {}, t('noTargets')));
    sel.disabled = true;
  } else if (sel.dataset.lang !== getLang() || sel.dataset.value !== item.to) {
    fillTargetSelect(sel, targets, item.from?.id, item.to);
    sel.disabled = false;
  }
  sel.dataset.lang = getLang();
  sel.dataset.value = item.to;
  sel.disabled = !targets.length || item.status === 'working' || item.status === 'queued';

  // progress bar
  bar.style.width = `${Math.round(item.progress * 100)}%`;

  // action area
  action.replaceChildren();
  switch (item.status) {
    case 'idle': {
      const b = h('button', { type: 'button', class: 'btn small' }, t('convert'));
      b.disabled = !item.to || !targets.length;
      b.onclick = () => enqueue([item]);
      action.append(b);
      break;
    }
    case 'queued':
      action.append(h('span', { class: 'status muted' }, t('queued')));
      break;
    case 'working':
      action.append(h('span', { class: 'status' }, item.note || `${t('converting')} ${Math.round(item.progress * 100)}%`));
      break;
    case 'done': {
      const b = h('button', { type: 'button', class: 'btn small success' });
      b.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 4v12m0 0-4-4m4 4 4-4M5 20h14"/></svg>';
      b.append(t('download'));
      b.onclick = () => downloadItem(item);
      action.append(b);
      break;
    }
    case 'error': {
      const msg = h('span', { class: 'status error', title: item.error }, `${t('failed')}: ${item.error}`);
      const b = h('button', { type: 'button', class: 'btn small' }, t('retry'));
      b.onclick = () => enqueue([item]);
      action.append(msg, b);
      break;
    }
  }
}

/* ------------------------------------------------------------ editing */

let editorOpen = false;
async function editItem(item: Item) {
  const kind = editorKind(item.from?.category);
  if (!kind || !item.from || editorOpen) return;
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
        refreshChrome();
      },
      addFile: (f) => addFiles([f], false),
      toast: (msg) => toast(msg),
    });
  } catch (e) {
    console.error(e);
    toast(et('loadFailed', { msg: (e as Error).message }), true);
  } finally {
    editorOpen = false;
  }
}

function setEditThumb(item: Item, thumb: Blob | undefined) {
  if (item.editThumbUrl) URL.revokeObjectURL(item.editThumbUrl);
  item.editThumbUrl = thumb ? URL.createObjectURL(thumb) : undefined;
  const box = item.row.querySelector<HTMLElement>('.thumb')!;
  let img = box.querySelector('img');
  if (!img && item.editThumbUrl) {
    img = h('img', { alt: '' });
    box.replaceChildren(img);
  }
  if (img) {
    if (item.editThumbUrl || item.thumbUrl) img.src = item.editThumbUrl ?? item.thumbUrl!;
    else box.replaceChildren(h('span', {}, (extOf(item.file.name) || '?').slice(0, 4).toUpperCase()));
  }
}

/* ------------------------------------------------------------ add / remove */

function addFiles(files: FileList | File[], scroll = true) {
  const arr = Array.from(files).filter((f) => f.size > 0 || f.type);
  if (!arr.length) return;
  const bulk = bulkSelect.value;
  for (const file of arr) {
    const from = detectFormat(file);
    const targets = from ? targetsFor(from.id) : [];
    const to = bulk && targets.includes(bulk) ? bulk : from && targets.includes(DEFAULT_TARGET[from.id]) ? DEFAULT_TARGET[from.id] : targets[0] ?? '';
    const item: Item = { id: nextId++, file, from, to, status: 'idle', progress: 0, note: '', outputs: [], error: '', row: null! };
    item.row = buildRow(item);
    items.push(item);
    fileList.append(item.row);
    updateRow(item);
  }
  refreshChrome();
  if (scroll) workspace.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function removeItem(item: Item) {
  const i = items.indexOf(item);
  if (i < 0) return;
  items.splice(i, 1);
  const qi = queue.indexOf(item);
  if (qi >= 0) queue.splice(qi, 1);
  item.row.remove();
  if (item.thumbUrl) URL.revokeObjectURL(item.thumbUrl);
  if (item.editThumbUrl) URL.revokeObjectURL(item.editThumbUrl);
  refreshChrome();
}

/* ------------------------------------------------------------ queue */

function enqueue(list: Item[]) {
  for (const item of list) {
    if (!item.from || !item.to || item.status === 'working' || item.status === 'queued') continue;
    resetItem(item);
    item.status = 'queued';
    queue.push(item);
    updateRow(item);
  }
  refreshChrome();
  void pump();
}

async function pump() {
  if (running) return;
  running = true;
  try {
    while (queue.length) {
      const item = queue.shift()!;
      if (!items.includes(item)) continue;
      await runItem(item);
      refreshChrome();
    }
  } finally {
    running = false;
  }
}

let engineItem: Item | null = null;
setEngineDownloadListener((loaded, total) => {
  if (!engineItem) return;
  const pct = total ? Math.round((loaded / total) * 100) : 0;
  engineItem.note = `${t('loadingEngine')} ${total ? `${pct}%` : formatBytes(loaded)}`;
  updateRow(engineItem);
});

async function runItem(item: Item) {
  const from = item.from!.id;
  const conv = converterFor(from, item.to);
  if (!conv) return;
  item.status = 'working';
  item.progress = 0;
  item.note = usesMediaEngine(from, item.to) ? t('loadingEngine') : '';
  engineItem = item;
  updateRow(item);
  let lastPaint = 0;
  try {
    item.outputs = await conv.convert(item.file, from, item.to, { ...opts }, (p, msg) => {
      if (msg !== 'engine') item.note = '';
      item.progress = Math.max(0, Math.min(1, p));
      const now = performance.now();
      if (now - lastPaint > 80) {
        lastPaint = now;
        updateRow(item);
      }
    }, item.edit);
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

/* ------------------------------------------------------------ saving */

let toastTimer = 0;
function toast(msg: string, error = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.toggle('error', error);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (el.hidden = true), 5000);
}

/** File System Access API (Chrome, Edge, Opera): write outputs straight into a folder the user picks. */
type DirPicker = (opts?: { mode?: 'read' | 'readwrite'; id?: string }) => Promise<FileSystemDirectoryHandle>;
const showDirectoryPicker = (window as unknown as { showDirectoryPicker?: DirPicker }).showDirectoryPicker;

async function uniqueName(dir: FileSystemDirectoryHandle, name: string, taken: Set<string>) {
  const exists = async (n: string) => {
    if (taken.has(n)) return true;
    try {
      await dir.getFileHandle(n);
      return true;
    } catch {
      return false;
    }
  };
  let candidate = name;
  for (let i = 1; await exists(candidate); i++) candidate = name.replace(/(\.[^.]+)?$/, ` (${i})$1`);
  taken.add(candidate);
  return candidate;
}

async function saveAllToFolder() {
  if (!showDirectoryPicker) return;
  const outputs = items.filter((i) => i.status === 'done').flatMap((i) => i.outputs);
  if (!outputs.length) return;
  let dir: FileSystemDirectoryHandle;
  try {
    dir = await showDirectoryPicker({ mode: 'readwrite', id: 'polyconvert-output' });
  } catch (e) {
    if ((e as Error).name !== 'AbortError') toast(t('folderError', { msg: (e as Error).message }), true);
    return;
  }
  const btn = $<HTMLButtonElement>('#save-folder');
  btn.disabled = true;
  try {
    const taken = new Set<string>();
    for (const out of outputs) {
      // Never overwrite existing files: add " (1)", " (2)", … instead.
      const name = await uniqueName(dir, out.name, taken);
      const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
      await writable.write(out.blob);
      await writable.close();
    }
    toast(dir.name ? t('savedToFolder', { n: outputs.length, dir: dir.name }) : t('savedFiles', { n: outputs.length }));
  } catch (e) {
    toast(t('folderError', { msg: (e as Error).message }), true);
  } finally {
    btn.disabled = false;
  }
}


function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

async function zip(files: OutFile[]): Promise<Blob> {
  const { zip: fzip } = await import('fflate');
  const used = new Map<string, number>();
  const entries: Record<string, [Uint8Array, { level: 0 | 6 }]> = {};
  for (const f of files) {
    let name = f.name;
    const n = used.get(name) ?? 0;
    used.set(f.name, n + 1);
    if (n) name = name.replace(/(\.[^.]+)?$/, ` (${n})$1`);
    // Already-compressed formats are stored as-is to save time.
    const compressible = /\.(txt|csv|tsv|json|xml|yaml|toml|html|md|svg|bmp|wav|tiff)$/i.test(name);
    entries[name] = [new Uint8Array(await f.blob.arrayBuffer()), { level: compressible ? 6 : 0 }];
  }
  return new Promise((resolve, reject) =>
    fzip(entries, (err, data) => (err ? reject(err) : resolve(new Blob([data as BlobPart], { type: 'application/zip' })))),
  );
}

async function downloadItem(item: Item) {
  if (item.outputs.length === 1) saveBlob(item.outputs[0].blob, item.outputs[0].name);
  else saveBlob(await zip(item.outputs), item.file.name.replace(/\.[^.]+$/, '') + `-${item.to}.zip`);
}

async function downloadAll() {
  const done = items.filter((i) => i.status === 'done').flatMap((i) => i.outputs);
  if (!done.length) return;
  if (done.length === 1) return saveBlob(done[0].blob, done[0].name);
  const btn = $<HTMLButtonElement>('#download-all');
  btn.disabled = true;
  try {
    saveBlob(await zip(done), `polyconvert-${new Date().toISOString().slice(0, 10)}.zip`);
  } finally {
    btn.disabled = false;
  }
}

/* ------------------------------------------------------------ chrome: toolbar + settings */

function refreshChrome() {
  workspace.hidden = items.length === 0;
  document.body.classList.toggle('has-files', items.length > 0);
  $('#file-count').textContent = items.length ? `(${items.length})` : '';
  const anyDone = items.some((i) => i.status === 'done');
  $<HTMLButtonElement>('#download-all').disabled = !anyDone;
  $<HTMLButtonElement>('#save-folder').disabled = !anyDone;
  $('#save-folder').hidden = !showDirectoryPicker;
  $('#edit-hint').hidden = !items.some((i) => editorKind(i.from?.category)) || items.some((i) => i.edit);
  $<HTMLButtonElement>('#convert-all').disabled = !items.some((i) => i.to && (i.status === 'idle' || i.status === 'error'));

  // bulk target: union of all reachable targets
  const union = new Set<string>();
  for (const i of items) if (i.from) targetsFor(i.from.id).forEach((x) => union.add(x));
  const ordered = FORMATS.map((f) => f.id).filter((id) => union.has(id));
  const current = bulkSelect.value;
  fillTargetSelect(bulkSelect, ordered, undefined, current, t('choose'));

  refreshSettings();
}

function refreshSettings() {
  const pairs = items.filter((i) => i.from && i.to).map((i) => ({ from: i.from!, to: fmt(i.to) }));
  const need = {
    quality: pairs.some((p) => ['jpg', 'webp', 'avif'].includes(p.to.id) || (p.to.id === 'pdf' && p.from.category === 'image')),
    resize: pairs.some((p) => (p.from.category === 'image' && p.to.category === 'image') || p.to.category === 'video' || (p.to.id === 'gif' && p.from.category === 'video')),
    video: pairs.some((p) => p.to.category === 'video' && p.to.id !== 'gif' || (p.from.id === 'gif' && p.to.category === 'video')),
    audio: pairs.some((p) => ['mp3', 'ogg', 'opus', 'm4a', 'aac'].includes(p.to.id) || (p.to.category === 'video' && p.from.category === 'video')),
    trim: pairs.some((p) => usesMediaEngine(p.from.id, p.to.id)),
    pdf: pairs.some((p) => p.from.id === 'pdf' && p.to.category === 'image'),
  };
  let any = false;
  document.querySelectorAll<HTMLElement>('.setting').forEach((el) => {
    const show = need[el.dataset.for as keyof typeof need];
    el.hidden = !show;
    any ||= show;
  });
  $('#no-settings').hidden = any;
  $('#engine-note').hidden = !need.trim;
}

function bindSettings() {
  const q = $<HTMLInputElement>('#opt-quality');
  const qOut = $('#quality-out');
  const resize = $<HTMLSelectElement>('#opt-resize');
  const pct = $<HTMLInputElement>('#opt-percent');
  const pctOut = $('#percent-out');
  const w = $<HTMLInputElement>('#opt-width');
  const hgt = $<HTMLInputElement>('#opt-height');
  const vq = $<HTMLSelectElement>('#opt-vq');
  const ab = $<HTMLSelectElement>('#opt-ab');
  const ts = $<HTMLInputElement>('#opt-trim-start');
  const te = $<HTMLInputElement>('#opt-trim-end');
  const dpi = $<HTMLSelectElement>('#opt-dpi');

  const sync = () => {
    qOut.textContent = `${opts.quality}`;
    pctOut.textContent = `${opts.percent}%`;
    $('#resize-percent').hidden = opts.resizeMode !== 'percent';
    $('#resize-dims').hidden = opts.resizeMode !== 'dims';
  };
  q.value = String(opts.quality);
  resize.value = opts.resizeMode;
  pct.value = String(opts.percent);
  w.value = opts.width ? String(opts.width) : '';
  hgt.value = opts.height ? String(opts.height) : '';
  vq.value = opts.videoQuality;
  ab.value = String(opts.audioBitrate);
  dpi.value = String(opts.pdfDpi);
  sync();

  const changed = () => {
    opts.quality = Number(q.value);
    opts.resizeMode = resize.value as Options['resizeMode'];
    opts.percent = Number(pct.value);
    opts.width = Number(w.value) || null;
    opts.height = Number(hgt.value) || null;
    opts.videoQuality = vq.value as Options['videoQuality'];
    opts.audioBitrate = Number(ab.value);
    opts.trimStart = ts.value;
    opts.trimEnd = te.value;
    opts.pdfDpi = Number(dpi.value);
    saveOpts();
    sync();
  };
  for (const el of [q, resize, pct, w, hgt, vq, ab, ts, te, dpi]) el.addEventListener('input', changed);
}

/* ------------------------------------------------------------ format overview */

function renderFormatGrid() {
  const grid = $('#format-grid');
  grid.replaceChildren();
  for (const cat of CATEGORIES) {
    const ins = FORMATS.filter((f) => f.category === cat && targetsFor(f.id).length);
    const outs = new Set<string>();
    ins.forEach((f) => targetsFor(f.id).forEach((x) => outs.add(x)));
    const chips = (ids: string[]) => h('div', { class: 'chips' }, ...ids.map((id) => h('span', { class: 'chip' }, fmt(id).label)));
    grid.append(
      h(
        'div',
        { class: `format-card cat-${cat}` },
        h('h3', {}, t(`cat_${cat}` as Key)),
        h('div', { class: 'label' }, t('from')),
        chips(ins.map((f) => f.id)),
        h('div', { class: 'label' }, t('into')),
        chips(FORMATS.map((f) => f.id).filter((id) => outs.has(id))),
      ),
    );
  }
}

/* ------------------------------------------------------------ i18n + theme */

function applyLang() {
  document.documentElement.lang = getLang();
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => (el.textContent = t(el.dataset.i18n as Key)));
  document.querySelectorAll<HTMLButtonElement>('#lang-switch button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === getLang())));
  $('#theme-toggle').title = t('theme');
  $('#theme-toggle').setAttribute('aria-label', t('theme'));
  $('#lang-switch').setAttribute('aria-label', t('language'));
  renderFormatGrid();
  items.forEach(updateRow);
  refreshChrome();
}

function bindChrome() {
  document.querySelectorAll<HTMLButtonElement>('#lang-switch button').forEach((b) =>
    b.addEventListener('click', () => {
      setLang(b.dataset.lang as Lang);
      applyLang();
    }),
  );
  $('#theme-toggle').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('theme', next);
  });

  const input = $<HTMLInputElement>('#file-input');
  input.addEventListener('change', () => {
    if (input.files) addFiles(input.files);
    input.value = '';
  });
  const dz = $('#dropzone');
  dz.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      input.click();
    }
  });

  // Whole-window drag & drop
  const overlay = $('#drag-overlay');
  let depth = 0;
  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth++;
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
    if (e.dataTransfer?.files.length) addFiles(e.dataTransfer.files);
  });
  // Paste files (e.g. screenshots) from the clipboard
  window.addEventListener('paste', (e) => {
    const files = Array.from(e.clipboardData?.files ?? []);
    if (!files.length) return;
    const named = files.map((f, i) =>
      f.name && f.name !== 'image.png' ? f : new File([f], `pasted-${Date.now()}-${i + 1}.${f.type.split('/')[1] || 'bin'}`, { type: f.type }),
    );
    addFiles(named);
  });

  bulkSelect.addEventListener('change', () => {
    const to = bulkSelect.value;
    if (!to) return;
    for (const item of items) {
      if (!item.from || item.status === 'working' || item.status === 'queued') continue;
      if (targetsFor(item.from.id).includes(to) && item.to !== to) {
        item.to = to;
        resetItem(item);
        updateRow(item);
      }
    }
    refreshChrome();
  });
  $('#convert-all').addEventListener('click', () => enqueue(items.filter((i) => i.status === 'idle' || i.status === 'error')));
  $('#download-all').addEventListener('click', () => void downloadAll());
  $('#save-folder').addEventListener('click', () => void saveAllToFolder());
  $('#clear-all').addEventListener('click', () => {
    [...items].forEach((i) => {
      if (i.status !== 'working') removeItem(i);
    });
  });
}

setLang(getLang());
bindSettings();
bindChrome();
applyLang();
