import './editor.css';
import type { Rect } from './recipe';
import { et, type EKey } from './strings';

/* ------------------------------------------------------------ dom */

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}, ...children: (Node | string | null | undefined | false)[]) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const c of children) if (c) e.append(c);
  return e;
}

const ICONS: Record<string, string> = {
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  rotL: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  rotR: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  flipH: '<path d="M12 3v18"/><path d="M8 7 3 12l5 5V7z"/><path d="M16 7l5 5-5 5V7z"/>',
  flipV: '<path d="M3 12h18"/><path d="M7 8l5-5 5 5H7z"/><path d="M7 16l5 5 5-5H7z"/>',
  play: '<path d="M7 4v16l13-8z" fill="currentColor"/>',
  pause: '<path d="M7 4h3v16H7zM14 4h3v16h-3z" fill="currentColor"/>',
  playSel: '<path d="M4 5v14"/><path d="M20 5v14"/><path d="M9 8v8l6-4z" fill="currentColor"/>',
  toStart: '<path d="M6 5v14"/><path d="M19 5 9 12l10 7z" fill="currentColor"/>',
  zoomIn: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3M8 11h6M11 8v6"/>',
  zoomOut: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3M8 11h6"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  scissors: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12"/>',
  trim: '<path d="M6 3v18M18 3v18"/><path d="M6 12h12"/>',
  split: '<path d="M12 3v18"/><path d="M5 8l-3 4 3 4M19 8l3 4-3 4"/>',
  splitSel: '<path d="M7 3v18M17 3v18"/><path d="M10 12h4"/>',
  magic: '<path d="m15 4 5 5L9 20H4v-5z"/><path d="M13 6l5 5"/>',
  frameBack: '<path d="M18 6 10 12l8 6z" fill="currentColor"/><path d="M6 6v12"/>',
  frameFwd: '<path d="M6 6l8 6-8 6z" fill="currentColor"/><path d="M18 6v12"/>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  in: '<path d="M8 4v16"/><path d="M8 12h10"/><path d="m14 8 4 4-4 4"/>',
  out: '<path d="M16 4v16"/><path d="M16 12H6"/><path d="m10 8-4 4 4 4"/>',
  compare: '<path d="M12 3v18"/><rect x="3" y="5" width="18" height="14" rx="2"/>',
  pen: '<path d="M4 20l4-1L19 8l-3-3L5 16z"/>',
  highlighter: '<path d="M4 20h7"/><path d="M8 16l-2-2 9-9 4 4-9 9z"/>',
  line: '<path d="M5 19 19 5"/>',
  arrow: '<path d="M5 19 19 5"/><path d="M10 5h9v9"/>',
  rect: '<rect x="4" y="6" width="16" height="12" rx="1"/>',
  ellipse: '<ellipse cx="12" cy="12" rx="9" ry="6.5"/>',
  text: '<path d="M5 6V4h14v2M12 4v16M9 20h6"/>',
  pixelate: '<path d="M4 4h5v5H4zM15 4h5v5h-5zM9.5 9.5h5v5h-5zM4 15h5v5H4zM15 15h5v5h-5z"/>',
  blur: '<path d="M12 3c4 5 6 8 6 11a6 6 0 0 1-12 0c0-3 2-6 6-11z"/>',
  eraser: '<path d="m7 20-4-4L14 5l6 6-9 9H7z"/><path d="M20 20H11"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  marker: '<path d="M12 2v20"/>',
};

export function icon(name: string): SVGSVGElement {
  const tmp = document.createElement('div');
  tmp.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] ?? ''}</svg>`;
  return tmp.firstChild as SVGSVGElement;
}

export function iconButton(name: string, label: string, onClick: () => void, extraClass = ''): HTMLButtonElement {
  const b = el('button', { type: 'button', class: `ed-icon ${extraClass}`.trim(), title: label, 'aria-label': label });
  b.append(icon(name));
  b.addEventListener('click', onClick);
  return b;
}

export function textButton(label: string, onClick: () => void, cls = 'btn small', iconName?: string): HTMLButtonElement {
  const b = el('button', { type: 'button', class: cls });
  if (iconName) b.append(icon(iconName));
  b.append(label);
  b.addEventListener('click', onClick);
  return b;
}

/* ------------------------------------------------------------ history */

/**
 * Snapshot history. The editor mutates its own working object for live previews and
 * calls commit() when a change is complete; undo/redo hand back a fresh copy.
 */
export class History<T> {
  private past: T[] = [];
  private future: T[] = [];
  private snap: T;
  constructor(initial: T, private restore: (state: T) => void, private changed: () => void = () => {}) {
    this.snap = structuredClone(initial);
  }
  commit(state: T) {
    const next = structuredClone(state);
    if (JSON.stringify(next) === JSON.stringify(this.snap)) return;
    this.past.push(this.snap);
    if (this.past.length > 200) this.past.shift();
    this.future = [];
    this.snap = next;
    this.changed();
  }
  undo() {
    const prev = this.past.pop();
    if (prev === undefined) return;
    this.future.push(this.snap);
    this.snap = prev;
    this.restore(structuredClone(prev));
    this.changed();
  }
  redo() {
    const next = this.future.pop();
    if (next === undefined) return;
    this.past.push(this.snap);
    this.snap = next;
    this.restore(structuredClone(next));
    this.changed();
  }
  get canUndo() {
    return this.past.length > 0;
  }
  get canRedo() {
    return this.future.length > 0;
  }
  get dirty() {
    return this.past.length > 0;
  }
}

/* ------------------------------------------------------------ controls */

export interface SliderOpts {
  label: EKey;
  min: number;
  max: number;
  step?: number;
  value: () => number;
  /** Live update while dragging. */
  input: (v: number) => void;
  /** Final value (pointer released): record undo state. */
  change: (v: number) => void;
  format?: (v: number) => string;
  reset?: number;
}

export interface Slider {
  root: HTMLElement;
  sync(): void;
}

export function slider(o: SliderOpts): Slider {
  const out = el('output');
  const input = el('input', { type: 'range', min: String(o.min), max: String(o.max), step: String(o.step ?? 1) });
  const fmt = o.format ?? ((v: number) => (v > 0 ? `+${v}` : String(v)));
  const label = el('label', { class: 'ed-slider-label' }, el('span', {}, et(o.label)), out);
  const root = el('div', { class: 'ed-slider' }, label, input);
  const sync = () => {
    input.value = String(o.value());
    out.textContent = fmt(o.value());
    root.classList.toggle('changed', o.value() !== (o.reset ?? 0));
  };
  input.addEventListener('input', () => {
    o.input(Number(input.value));
    out.textContent = fmt(Number(input.value));
  });
  input.addEventListener('change', () => o.change(Number(input.value)));
  input.addEventListener('dblclick', () => {
    o.input(o.reset ?? 0);
    o.change(o.reset ?? 0);
  });
  sync();
  return { root, sync };
}

export function checkbox(label: EKey, value: () => boolean, change: (v: boolean) => void) {
  const input = el('input', { type: 'checkbox' });
  const root = el('label', { class: 'ed-check' }, input, el('span', {}, et(label)));
  input.addEventListener('change', () => change(input.checked));
  return { root, sync: () => (input.checked = value()) };
}

export function section(title: EKey | null, ...children: (Node | null | false)[]) {
  return el('div', { class: 'ed-section' }, title ? el('h3', {}, et(title)) : null, ...children);
}

export function chips<T extends string>(options: { value: T; label: string }[], value: () => T, change: (v: T) => void) {
  const root = el('div', { class: 'ed-chips', role: 'radiogroup' });
  const buttons = options.map((opt) => {
    const b = el('button', { type: 'button', class: 'ed-chip', role: 'radio' }, opt.label);
    b.addEventListener('click', () => change(opt.value));
    root.append(b);
    return { b, v: opt.value };
  });
  return { root, sync: () => buttons.forEach(({ b, v }) => b.setAttribute('aria-checked', String(v === value()))) };
}

export function tabs(defs: { id: string; label: EKey; panel: HTMLElement }[], onChange: (id: string) => void) {
  const bar = el('div', { class: 'ed-tabs', role: 'tablist' });
  const panels = el('div', { class: 'ed-panels' });
  let current = defs[0].id;
  const btns = defs.map((d) => {
    const b = el('button', { type: 'button', role: 'tab', class: 'ed-tab' }, et(d.label));
    b.addEventListener('click', () => select(d.id));
    bar.append(b);
    d.panel.classList.add('ed-panel');
    panels.append(d.panel);
    return b;
  });
  const select = (id: string) => {
    current = id;
    defs.forEach((d, i) => {
      btns[i].setAttribute('aria-selected', String(d.id === id));
      d.panel.hidden = d.id !== id;
    });
    onChange(id);
  };
  return { bar, panels, select, get current() { return current; } };
}

/* ------------------------------------------------------------ time input */

export function parseClock(s: string): number | null {
  const t = s.trim().replace(',', '.');
  if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(t)) return null;
  return t.split(':').reduce((acc, part) => acc * 60 + Number(part), 0);
}

/* ------------------------------------------------------------ modal shell */

export interface Shell {
  root: HTMLElement;
  stage: HTMLElement;
  side: HTMLElement;
  footInfo: HTMLElement;
  undoBtn: HTMLButtonElement;
  redoBtn: HTMLButtonElement;
  close(): void;
}

export interface ShellOpts {
  title: string;
  onApply(): void;
  onReset(): void;
  onUndo(): void;
  onRedo(): void;
  isDirty(): boolean;
  onClose(): void;
  onKey?(e: KeyboardEvent): void;
}

export function openShell(o: ShellOpts): Shell {
  const undoBtn = iconButton('undo', `${et('undo')} (Ctrl+Z)`, o.onUndo);
  const redoBtn = iconButton('redo', `${et('redo')} (Ctrl+Shift+Z)`, o.onRedo);
  const tryClose = () => {
    if (o.isDirty() && !confirm(et('discardConfirm'))) return;
    close();
  };
  const closeBtn = iconButton('close', et('close'), tryClose);
  const stage = el('div', { class: 'ed-stage' });
  const side = el('aside', { class: 'ed-side' });
  const footInfo = el('div', { class: 'ed-foot-info' });
  const applyBtn = textButton(et('apply'), () => {
    o.onApply();
    close();
  }, 'btn primary');
  const dialog = el(
    'div',
    { class: 'editor', role: 'dialog', 'aria-modal': 'true', 'aria-label': o.title },
    el('header', { class: 'ed-head' }, el('h2', { title: o.title }, o.title), el('div', { class: 'ed-head-actions' }, undoBtn, redoBtn, closeBtn)),
    el('div', { class: 'ed-body' }, stage, side),
    el('footer', { class: 'ed-foot' }, footInfo, el('div', { class: 'ed-foot-actions' },
      textButton(et('resetAll'), o.onReset, 'btn ghost'),
      textButton(et('cancel'), tryClose, 'btn'),
      applyBtn)),
  );
  const root = el('div', { class: 'ed-backdrop' }, dialog);
  root.addEventListener('pointerdown', (e) => {
    if (e.target === root) tryClose();
  });
  const onKey = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement;
    const typing = target.matches('input[type="text"], input[type="number"], textarea, select');
    if (e.key === 'Escape' && !typing) {
      e.preventDefault();
      tryClose();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !typing && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) o.onRedo();
      else o.onUndo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !typing && e.key.toLowerCase() === 'y') {
      e.preventDefault();
      o.onRedo();
      return;
    }
    if (!typing) o.onKey?.(e);
  };
  document.addEventListener('keydown', onKey);
  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  document.body.append(root);
  dialog.tabIndex = -1;
  dialog.focus();
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    root.dispatchEvent(new Event('ed-closed'));
    document.removeEventListener('keydown', onKey);
    document.body.style.overflow = prevOverflow;
    root.remove();
    o.onClose();
  }
  return { root, stage, side, footInfo, undoBtn, redoBtn, close };
}

export function loadingView(stage: HTMLElement) {
  const v = el('div', { class: 'ed-loading' }, el('div', { class: 'ed-spinner' }), el('span', {}, et('loading')));
  stage.append(v);
  return v;
}

/* ------------------------------------------------------------ crop frame */

export type Aspect = 'free' | 'original' | `${number}:${number}`;

export const ASPECTS: Aspect[] = ['free', 'original', '1:1', '4:3', '3:2', '16:9', '9:16', '4:5', '2:3'];

export function aspectValue(a: Aspect, w: number, h: number): number | null {
  if (a === 'free') return null;
  if (a === 'original') return w / h;
  const [x, y] = a.split(':').map(Number);
  return x / y;
}

/** Largest centred rect with the given ratio inside w×h. */
export function fitAspect(w: number, h: number, ratio: number): Rect {
  let cw = w;
  let ch = w / ratio;
  if (ch > h) {
    ch = h;
    cw = h * ratio;
  }
  return { x: (w - cw) / 2, y: (h - ch) / 2, w: cw, h: ch };
}

/**
 * Interactive crop frame over an element. Works in "image" coordinates (fullW×fullH);
 * `target` is the element that shows the whole image.
 */
export class CropBox {
  readonly root: HTMLElement;
  private box: HTMLElement;
  private label: HTMLElement;
  rect: Rect;
  ratio: number | null = null;

  constructor(private target: HTMLElement, public fullW: number, public fullH: number, initial: Rect | null, private onChange: (r: Rect, final: boolean) => void) {
    this.rect = initial ?? { x: 0, y: 0, w: fullW, h: fullH };
    this.box = el('div', { class: 'crop-box' });
    for (const hnd of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']) this.box.append(el('div', { class: `crop-h crop-${hnd}`, 'data-h': hnd }));
    this.box.append(el('div', { class: 'crop-grid' }));
    this.label = el('div', { class: 'crop-label' });
    this.box.append(this.label);
    this.root = el('div', { class: 'crop-layer' }, this.box);
    this.bind();
  }

  private scale() {
    const r = this.target.getBoundingClientRect();
    return r.width / this.fullW;
  }

  layout() {
    const t = this.target.getBoundingClientRect();
    const p = (this.root.offsetParent ?? this.root.parentElement!) as HTMLElement;
    const pr = p.getBoundingClientRect();
    Object.assign(this.root.style, { left: `${t.left - pr.left}px`, top: `${t.top - pr.top}px`, width: `${t.width}px`, height: `${t.height}px` });
    const s = t.width / this.fullW;
    const r = this.rect;
    Object.assign(this.box.style, { left: `${r.x * s}px`, top: `${r.y * s}px`, width: `${r.w * s}px`, height: `${r.h * s}px` });
    this.label.textContent = `${Math.round(r.w)} × ${Math.round(r.h)}`;
  }

  set(r: Rect | null) {
    this.rect = r ?? { x: 0, y: 0, w: this.fullW, h: this.fullH };
    this.layout();
  }

  setRatio(ratio: number | null) {
    this.ratio = ratio;
    if (ratio) {
      const c = this.rect;
      const cx = c.x + c.w / 2;
      const cy = c.y + c.h / 2;
      let w = c.w;
      let h = w / ratio;
      if (h > c.h) {
        h = c.h;
        w = h * ratio;
      }
      const fit = fitAspect(this.fullW, this.fullH, ratio);
      if (w < 8 || h < 8) ({ w, h } = fit);
      this.rect = this.clamp({ x: cx - w / 2, y: cy - h / 2, w, h });
      this.layout();
      this.onChange(this.rect, true);
    }
  }

  private clamp(r: Rect): Rect {
    const w = Math.min(r.w, this.fullW);
    const h = Math.min(r.h, this.fullH);
    return { x: Math.min(Math.max(0, r.x), this.fullW - w), y: Math.min(Math.max(0, r.y), this.fullH - h), w, h };
  }

  private bind() {
    let start: { x: number; y: number; r: Rect; h: string } | null = null;
    this.box.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.box.setPointerCapture(e.pointerId);
      start = { x: e.clientX, y: e.clientY, r: { ...this.rect }, h: (e.target as HTMLElement).dataset.h ?? 'move' };
    });
    this.box.addEventListener('pointermove', (e) => {
      if (!start) return;
      const s = this.scale();
      const dx = (e.clientX - start.x) / s;
      const dy = (e.clientY - start.y) / s;
      const r0 = start.r;
      if (start.h === 'move') {
        this.rect = this.clamp({ ...r0, x: r0.x + dx, y: r0.y + dy });
      } else {
        let { x, y, w, h } = r0;
        let x2 = x + w;
        let y2 = y + h;
        const hd = start.h;
        if (hd.includes('w')) x = Math.min(x2 - 8, Math.max(0, x + dx));
        if (hd.includes('e')) x2 = Math.max(x + 8, Math.min(this.fullW, x2 + dx));
        if (hd.includes('n')) y = Math.min(y2 - 8, Math.max(0, y + dy));
        if (hd.includes('s')) y2 = Math.max(y + 8, Math.min(this.fullH, y2 + dy));
        w = x2 - x;
        h = y2 - y;
        const ratio = this.ratio ?? (e.shiftKey ? r0.w / r0.h : null);
        if (ratio) {
          // Keep the ratio, anchored at the opposite corner/edge.
          if (hd === 'n' || hd === 's') w = h * ratio;
          else if (hd === 'e' || hd === 'w') h = w / ratio;
          else if (w / h > ratio) w = h * ratio;
          else h = w / ratio;
          const maxW = hd.includes('w') ? r0.x + r0.w : hd.includes('e') ? this.fullW - r0.x : this.fullW;
          const maxH = hd.includes('n') ? r0.y + r0.h : hd.includes('s') ? this.fullH - r0.y : this.fullH;
          if (w > maxW) (w = maxW), (h = w / ratio);
          if (h > maxH) (h = maxH), (w = h * ratio);
          x = hd.includes('w') ? r0.x + r0.w - w : hd === 'n' || hd === 's' ? r0.x + (r0.w - w) / 2 : r0.x;
          y = hd.includes('n') ? r0.y + r0.h - h : hd === 'e' || hd === 'w' ? r0.y + (r0.h - h) / 2 : r0.y;
        }
        this.rect = this.clamp({ x, y, w, h });
      }
      this.layout();
      this.onChange(this.rect, false);
    });
    const end = () => {
      if (!start) return;
      start = null;
      this.onChange(this.rect, true);
    };
    this.box.addEventListener('pointerup', end);
    this.box.addEventListener('pointercancel', end);
  }
}

/** Transform a crop rect when the image is rotated by +90° (clockwise) or flipped. */
export function rotateRectCW(r: Rect, h: number): Rect {
  return { x: h - (r.y + r.h), y: r.x, w: r.h, h: r.w };
}
export function flipRectH(r: Rect, w: number): Rect {
  return { ...r, x: w - r.x - r.w };
}
export function flipRectV(r: Rect, h: number): Rect {
  return { ...r, y: h - r.y - r.h };
}

/** Audio routing with gain above 100 % (HTMLMediaElement.volume caps at 1). */
export class MediaGain {
  private ctx: AudioContext | null = null;
  private gain: GainNode | null = null;
  constructor(private media: HTMLMediaElement) {}
  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    try {
      this.ctx = new AudioContext();
      const src = this.ctx.createMediaElementSource(this.media);
      this.gain = this.ctx.createGain();
      src.connect(this.gain).connect(this.ctx.destination);
    } catch {
      this.ctx = null;
    }
  }
  set(linear: number) {
    if (this.gain && this.ctx) this.gain.gain.setTargetAtTime(linear, this.ctx.currentTime, 0.015);
    else this.media.volume = Math.max(0, Math.min(1, linear));
  }
  dispose() {
    void this.ctx?.close();
  }
}

export const dbToGain = (db: number) => Math.pow(10, db / 20);
