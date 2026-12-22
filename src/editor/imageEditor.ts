import type { EditorHost } from './host';
import type { ImageEdit, Rect, Shape, ShapeType } from './recipe';
import { clone, isNoop, newImageEdit } from './recipe';
import { PRESETS, applyColor } from './color';
import { applyPixelEffects, canvas, cropCanvas, drawShape, fitCanvas, normRect, orient, orientedSize, type Drawable } from './imageOps';
import { decodeImage } from '../engines/convert/image';
import { et, type EKey } from './strings';
import {
  ASPECTS, CropBox, History, aspectValue, checkbox, chips, el, flipRectH, flipRectV, icon, iconButton, loadingView, openShell,
  rotateRectCW, section, slider, tabs, textButton, type Aspect,
} from './ui';

const TOOLS: (ShapeType | 'eraser')[] = ['pen', 'highlighter', 'arrow', 'line', 'rect', 'ellipse', 'text', 'pixelate', 'blur', 'eraser'];
const SWATCHES = ['#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#0a84ff', '#5e5ce6', '#ffffff', '#111111'];

export async function openImageEditor(host: EditorHost) {
  let e: ImageEdit = host.edit?.kind === 'image' ? clone(host.edit) : newImageEdit();
  let tab = 'crop';
  let src: Drawable | null = null;
  let previewScale = 1;
  let OW = 0;
  let OH = 0;
  let oriented: HTMLCanvasElement | null = null;
  let orientKey = '';
  let effected: HTMLCanvasElement | null = null;
  let effectKey = '';
  let draft: Shape | null = null;
  let comparing = false;
  let aspect: Aspect = 'free';
  let tool: ShapeType | 'eraser' = 'arrow';
  let color = '#ff3b30';
  let size = 4;
  let fill = false;
  let rafId = 0;
  let drawing = false;
  let textAt: [number, number] | null = null;

  const history = new History<ImageEdit>(e, (s) => {
    e = s;
    afterRestore();
  }, () => updateUndo());

  const shell = openShell({
    title: et('editTitle', { name: host.file.name }),
    isDirty: () => history.dirty,
    onUndo: () => history.undo(),
    onRedo: () => history.redo(),
    onReset: () => {
      e = newImageEdit();
      aspect = 'free';
      commit();
      afterRestore();
    },
    onApply: () => {
      void (async () => host.apply(isNoop(e) ? undefined : clone(e), isNoop(e) ? undefined : await thumbnail()))();
    },
    onClose: () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      if (src && 'close' in src && typeof src.close === 'function') src.close();
    },
  });
  shell.root.classList.add('ed-image');

  const commit = () => history.commit(e);
  const updateUndo = () => {
    shell.undoBtn.disabled = !history.canUndo;
    shell.redoBtn.disabled = !history.canRedo;
  };
  updateUndo();

  /* ---------------------------------------------------------- stage */

  const view = el('canvas', { class: 'ed-canvas' });
  const wrap = el('div', { class: 'ed-canvas-wrap' }, view);
  const textInput = el('textarea', { class: 'ed-text-input', rows: '1', placeholder: et('textPlaceholder') });
  textInput.hidden = true;
  wrap.append(textInput);
  const compareBtn = el('button', { type: 'button', class: 'ed-float-btn', title: et('compare'), 'aria-label': et('compare') }, icon('compare'));
  const loading = loadingView(shell.stage);

  try {
    src = await decodeImage(host.file, host.from);
  } catch (err) {
    loading.replaceChildren(el('span', { class: 'error' }, et('loadFailed', { msg: (err as Error).message })));
    return;
  }
  loading.remove();
  shell.stage.append(wrap, compareBtn);
  const MAXP = Math.min(2200, Math.round(1300 * Math.min(2, devicePixelRatio || 1)));
  previewScale = Math.min(1, MAXP / Math.max(src.width, src.height));

  let crop: CropBox;
  const ro = new ResizeObserver(() => {
    fitCanvas(view, wrap);
    crop?.layout();
  });
  ro.observe(shell.stage);

  /* ---------------------------------------------------------- render */

  const orientState = () => JSON.stringify([e.rotate, e.flipH, e.flipV, e.straighten]);
  const effectState = () => JSON.stringify([e.color, e.blur, e.sharpen, e.vignette]);

  function render() {
    rafId = 0;
    if (!src) return;
    [OW, OH] = orientedSize(src.width, src.height, e.rotate);
    if (orientKey !== orientState() || !oriented) {
      oriented = orient(src, e, previewScale);
      orientKey = orientState();
      effectKey = '';
    }
    if (effectKey !== effectState() || !effected) {
      effected = canvas(oriented.width, oriented.height);
      effected.getContext('2d')!.drawImage(oriented, 0, 0);
      applyPixelEffects(effected, e);
      effectKey = effectState();
    }
    const composed = canvas(effected.width, effected.height);
    const cx = composed.getContext('2d', { willReadFrequently: true })!;
    cx.drawImage(effected, 0, 0);
    for (const s of e.shapes) drawShape(cx, s, previewScale);
    if (draft) drawShape(cx, draft, previewScale);

    let shown: HTMLCanvasElement = tab === 'crop' ? composed : cropCanvas(composed, e.crop, previewScale);
    if (comparing) {
      const orig = canvas(src.width * previewScale, src.height * previewScale);
      orig.getContext('2d')!.drawImage(src, 0, 0, orig.width, orig.height);
      shown = orig;
    }
    if (view.width !== shown.width || view.height !== shown.height) {
      view.width = shown.width;
      view.height = shown.height;
    }
    view.getContext('2d')!.clearRect(0, 0, view.width, view.height);
    view.getContext('2d')!.drawImage(shown, 0, 0);
    fitCanvas(view, wrap);

    if (crop) {
      crop.fullW = OW;
      crop.fullH = OH;
      crop.root.hidden = tab !== 'crop' || comparing;
      if (tab === 'crop') crop.set(e.crop);
    }
    const out = e.crop ? [e.crop.w, e.crop.h] : [OW, OH];
    shell.footInfo.textContent = `${et('output')}: ${Math.round(out[0])} × ${Math.round(out[1])} px`;
  }
  const requestRender = () => {
    if (!rafId) rafId = requestAnimationFrame(render);
  };

  async function thumbnail(): Promise<Blob | undefined> {
    if (!effected) return;
    const composed = canvas(effected.width, effected.height);
    const cx = composed.getContext('2d')!;
    cx.drawImage(effected, 0, 0);
    for (const s of e.shapes) drawShape(cx, s, previewScale);
    const c = cropCanvas(composed, e.crop, previewScale);
    const k = 96 / Math.max(c.width, c.height);
    const t = canvas(c.width * k, c.height * k);
    t.getContext('2d')!.drawImage(c, 0, 0, t.width, t.height);
    return new Promise((r) => t.toBlob((b) => r(b ?? undefined), 'image/png'));
  }

  /* ---------------------------------------------------------- crop & rotate */

  [OW, OH] = orientedSize(src.width, src.height, e.rotate);
  crop = new CropBox(view, OW, OH, e.crop, (r, final) => {
    const full = r.x < 0.5 && r.y < 0.5 && Math.abs(r.w - OW) < 1 && Math.abs(r.h - OH) < 1;
    e.crop = full ? null : roundRect(r);
    shell.footInfo.textContent = `${et('output')}: ${Math.round(r.w)} × ${Math.round(r.h)} px`;
    if (final) commit();
  });
  wrap.append(crop.root);

  const aspectChips = chips(
    ASPECTS.map((a) => ({ value: a, label: a === 'free' ? et('aspectFree') : a === 'original' ? et('aspectOriginal') : a })),
    () => aspect,
    (a) => {
      aspect = a;
      aspectChips.sync();
      crop.setRatio(aspectValue(a, OW, OH));
    },
  );

  const rotate = (dir: 1 | -1) => {
    const steps = dir === 1 ? 1 : 3;
    for (let i = 0; i < steps; i++) {
      const [, h] = orientedSize(src!.width, src!.height, e.rotate);
      if (e.crop) e.crop = rotateRectCW(e.crop, h);
      e.rotate = ((e.rotate + 90) % 360) as ImageEdit['rotate'];
      // Shapes live in oriented coordinates: rotate them too.
      e.shapes = e.shapes.map((s) => ({ ...s, points: s.points.map(([x, y]) => [h - y, x] as [number, number]) }));
    }
    commit();
    requestRender();
  };
  const flip = (axis: 'h' | 'v') => {
    if (axis === 'h') {
      e.flipH = !e.flipH;
      if (e.crop) e.crop = flipRectH(e.crop, OW);
      e.shapes = e.shapes.map((s) => ({ ...s, points: s.points.map(([x, y]) => [OW - x, y] as [number, number]) }));
    } else {
      e.flipV = !e.flipV;
      if (e.crop) e.crop = flipRectV(e.crop, OH);
      e.shapes = e.shapes.map((s) => ({ ...s, points: s.points.map(([x, y]) => [x, OH - y] as [number, number]) }));
    }
    commit();
    requestRender();
  };

  const straighten = slider({
    label: 'straighten', min: -45, max: 45, step: 0.5, value: () => e.straighten, format: (v) => `${v}°`,
    input: (v) => ((e.straighten = v), requestRender()), change: (v) => ((e.straighten = v), commit()),
  });

  const cropPanel = el('div', {},
    section('aspect', aspectChips.root),
    section(null, el('div', { class: 'ed-row' },
      textButton(et('rotateLeft'), () => rotate(-1), 'btn small', 'rotL'),
      textButton(et('rotateRight'), () => rotate(1), 'btn small', 'rotR')),
    el('div', { class: 'ed-row' },
      textButton(et('flipH'), () => flip('h'), 'btn small', 'flipH'),
      textButton(et('flipV'), () => flip('v'), 'btn small', 'flipV'))),
    section(null, straighten.root),
    section(null, textButton(et('resetCrop'), () => {
      e.crop = null;
      aspect = 'free';
      crop.setRatio(null);
      aspectChips.sync();
      commit();
      requestRender();
    }, 'btn small ghost'), el('p', { class: 'hint' }, et('cropHint'))),
  );

  /* ---------------------------------------------------------- adjust */

  const colorSlider = (key: 'exposure' | 'brightness' | 'contrast' | 'saturation' | 'warmth' | 'hue') =>
    slider({
      label: key, min: key === 'hue' ? -180 : -100, max: key === 'hue' ? 180 : 100, value: () => e.color[key],
      format: key === 'hue' ? (v) => `${v}°` : undefined,
      input: (v) => ((e.color[key] = v), requestRender()),
      change: (v) => ((e.color[key] = v), commit(), requestRender()),
    });
  const fxSlider = (key: 'blur' | 'sharpen' | 'vignette') =>
    slider({
      label: key, min: 0, max: 100, value: () => e[key], format: (v) => String(v),
      input: (v) => ((e[key] = v), requestRender()),
      change: (v) => ((e[key] = v), commit(), requestRender()),
    });
  const adjustSliders = [
    colorSlider('exposure'), colorSlider('brightness'), colorSlider('contrast'), colorSlider('saturation'),
    colorSlider('warmth'), colorSlider('hue'), fxSlider('sharpen'), fxSlider('blur'), fxSlider('vignette'),
  ];
  const adjustPanel = el('div', {},
    section(null, ...adjustSliders.slice(0, 6).map((s) => s.root)),
    section(null, ...adjustSliders.slice(6).map((s) => s.root)),
    el('p', { class: 'hint' }, et('sliderHint')),
  );

  /* ---------------------------------------------------------- filters */

  const presetGrid = el('div', { class: 'ed-presets' });
  const thumbSrc = (() => {
    const k = 120 / Math.max(src.width, src.height);
    const c = canvas(src.width * k, src.height * k);
    c.getContext('2d')!.drawImage(src, 0, 0, c.width, c.height);
    return c;
  })();
  const presetBtns = PRESETS.map((p) => {
    const c = canvas(thumbSrc.width, thumbSrc.height);
    const x = c.getContext('2d', { willReadFrequently: true })!;
    x.drawImage(thumbSrc, 0, 0);
    const d = x.getImageData(0, 0, c.width, c.height);
    applyColor(d.data, { brightness: 0, contrast: 0, saturation: 0, hue: 0, warmth: 0, exposure: 0, preset: p.id });
    x.putImageData(d, 0, 0);
    const b = el('button', { type: 'button', class: 'ed-preset', role: 'radio' }, c, el('span', {}, et(`preset_${p.id}` as EKey)));
    b.addEventListener('click', () => {
      e.color.preset = p.id;
      commit();
      syncControls();
      requestRender();
    });
    presetGrid.append(b);
    return { b, id: p.id };
  });
  const filtersPanel = el('div', {}, section(null, presetGrid));

  /* ---------------------------------------------------------- draw */

  const toolGrid = el('div', { class: 'ed-tools', role: 'radiogroup' });
  const toolBtns = TOOLS.map((tl) => {
    const b = iconButton(tl, et(`tool_${tl}` as EKey), () => {
      tool = tl;
      syncControls();
    }, 'ed-tool');
    b.setAttribute('role', 'radio');
    b.append(el('span', {}, et(`tool_${tl}` as EKey)));
    toolGrid.append(b);
    return { b, tl };
  });
  const swatchRow = el('div', { class: 'ed-swatches' });
  const customColor = el('input', { type: 'color', value: color, title: et('color'), 'aria-label': et('color') });
  const swatchBtns = SWATCHES.map((c) => {
    const b = el('button', { type: 'button', class: 'ed-swatch', title: c, 'aria-label': c, style: `--sw:${c}` });
    b.addEventListener('click', () => {
      color = c;
      customColor.value = c;
      syncControls();
    });
    swatchRow.append(b);
    return { b, c };
  });
  customColor.addEventListener('input', () => {
    color = customColor.value;
    syncControls();
  });
  swatchRow.append(customColor);
  const sizeSlider = slider({ label: 'size', min: 1, max: 40, value: () => size, format: (v) => String(v), input: (v) => (size = v), change: (v) => (size = v), reset: 4 });
  const fillBox = checkbox('fill', () => fill, (v) => (fill = v));
  const fillLabel = fillBox.root.querySelector('span')!;
  const drawPanel = el('div', {},
    section(null, toolGrid),
    section('color', swatchRow),
    section(null, sizeSlider.root, fillBox.root),
    section(null, textButton(et('clearDrawing'), () => {
      if (!e.shapes.length) return;
      e.shapes = [];
      commit();
      requestRender();
    }, 'btn small ghost', 'trash'), el('p', { class: 'hint' }, et('drawHint'))),
  );

  /* ---------------------------------------------------------- tabs */

  const t = tabs([
    { id: 'crop', label: 'tabCrop', panel: cropPanel },
    { id: 'adjust', label: 'tabAdjust', panel: adjustPanel },
    { id: 'filters', label: 'tabFilters', panel: filtersPanel },
    { id: 'draw', label: 'tabDraw', panel: drawPanel },
  ], (id) => {
    tab = id;
    shell.root.dataset.tab = id;
    cancelText();
    requestRender();
  });
  shell.side.append(t.bar, t.panels);
  t.select('crop');

  function syncControls() {
    aspectChips.sync();
    straighten.sync();
    adjustSliders.forEach((s) => s.sync());
    presetBtns.forEach(({ b, id }) => b.setAttribute('aria-checked', String(e.color.preset === id)));
    toolBtns.forEach(({ b, tl }) => b.setAttribute('aria-checked', String(tl === tool)));
    swatchBtns.forEach(({ b, c }) => b.setAttribute('aria-checked', String(c === color)));
    sizeSlider.sync();
    fillBox.sync();
    fillLabel.textContent = et(tool === 'text' ? 'textBg' : 'fill');
    fillBox.root.hidden = !['rect', 'ellipse', 'text'].includes(tool);
    view.style.cursor = tab === 'draw' ? (tool === 'eraser' ? 'pointer' : tool === 'text' ? 'text' : 'crosshair') : '';
  }
  function afterRestore() {
    oriented = null;
    syncControls();
    requestRender();
  }
  syncControls();
  render();

  /* ---------------------------------------------------------- compare */

  const startCompare = (ev: Event) => {
    ev.preventDefault();
    comparing = true;
    requestRender();
  };
  const stopCompare = () => {
    if (!comparing) return;
    comparing = false;
    requestRender();
  };
  compareBtn.addEventListener('pointerdown', startCompare);
  compareBtn.addEventListener('pointerup', stopCompare);
  compareBtn.addEventListener('pointerleave', stopCompare);

  /* ---------------------------------------------------------- drawing input */

  const toImage = (ev: PointerEvent | MouseEvent): [number, number] => {
    const r = view.getBoundingClientRect();
    const visW = e.crop ? e.crop.w : OW;
    const visH = e.crop ? e.crop.h : OH;
    const x = ((ev.clientX - r.left) / r.width) * visW + (e.crop?.x ?? 0);
    const y = ((ev.clientY - r.top) / r.height) * visH + (e.crop?.y ?? 0);
    return [x, y];
  };
  const unit = () => Math.max(OW, OH) / 1000;

  view.addEventListener('pointerdown', (ev) => {
    if (tab !== 'draw' || ev.button !== 0) return;
    ev.preventDefault();
    const p = toImage(ev);
    if (tool === 'eraser') {
      const idx = hitShape(e.shapes, p, unit() * 6);
      if (idx >= 0) {
        e.shapes.splice(idx, 1);
        commit();
        requestRender();
      }
      return;
    }
    if (tool === 'text') {
      beginText(ev, p);
      return;
    }
    drawing = true;
    view.setPointerCapture(ev.pointerId);
    draft = { type: tool, color, size: size * unit(), points: [p, p], fill };
    if (tool === 'pen' || tool === 'highlighter') draft.points = [p];
    requestRender();
  });
  view.addEventListener('pointermove', (ev) => {
    if (!drawing || !draft) return;
    const p = toImage(ev);
    if (draft.type === 'pen' || draft.type === 'highlighter') {
      const last = draft.points[draft.points.length - 1];
      if (Math.hypot(p[0] - last[0], p[1] - last[1]) > unit() * 1.5) draft.points.push(p);
    } else {
      if (ev.shiftKey && (draft.type === 'line' || draft.type === 'arrow')) {
        const [x0, y0] = draft.points[0];
        const ang = Math.round(Math.atan2(p[1] - y0, p[0] - x0) / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.hypot(p[0] - x0, p[1] - y0);
        draft.points[1] = [x0 + Math.cos(ang) * len, y0 + Math.sin(ang) * len];
      } else if (ev.shiftKey && (draft.type === 'rect' || draft.type === 'ellipse')) {
        const [x0, y0] = draft.points[0];
        const d = Math.max(Math.abs(p[0] - x0), Math.abs(p[1] - y0));
        draft.points[1] = [x0 + Math.sign(p[0] - x0) * d, y0 + Math.sign(p[1] - y0) * d];
      } else draft.points[1] = p;
    }
    requestRender();
  });
  const endDraw = () => {
    if (textAt && !textInput.hidden) textInput.focus();
    if (!drawing || !draft) return;
    drawing = false;
    const d = draft;
    draft = null;
    const [a, b] = [d.points[0], d.points[d.points.length - 1]];
    const big = Math.hypot(a[0] - b[0], a[1] - b[1]) > unit() * 2;
    if (d.type === 'pen' || d.type === 'highlighter' || big) {
      e.shapes.push(d);
      commit();
    }
    requestRender();
  };
  view.addEventListener('pointerup', endDraw);
  view.addEventListener('pointercancel', endDraw);

  function beginText(ev: PointerEvent, p: [number, number]) {
    const wr = wrap.getBoundingClientRect();
    textAt = p;
    textInput.hidden = false;
    textInput.value = '';
    const r = view.getBoundingClientRect();
    const scale = r.width / (e.crop ? e.crop.w : OW);
    Object.assign(textInput.style, {
      left: `${ev.clientX - wr.left}px`, top: `${ev.clientY - wr.top}px`, color,
      fontSize: `${Math.max(12, size * unit() * 5 * scale)}px`,
    });
    textInput.focus();
    requestAnimationFrame(() => textAt && textInput.focus());
  }
  function cancelText() {
    textAt = null;
    textInput.hidden = true;
  }
  function commitText() {
    const text = textInput.value.trim();
    const at = textAt;
    textAt = null;
    if (at && text) {
      e.shapes.push({ type: 'text', color, size: size * unit(), points: [at], text, fill });
      commit();
      requestRender();
    }
    cancelText();
  }
  textInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      commitText();
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      cancelText();
    }
  });
  textInput.addEventListener('blur', commitText);
}

function roundRect(r: Rect): Rect {
  return { x: Math.round(r.x), y: Math.round(r.y), w: Math.max(1, Math.round(r.w)), h: Math.max(1, Math.round(r.h)) };
}

function hitShape(shapes: Shape[], [x, y]: [number, number], tol: number): number {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i];
    const pad = tol + s.size;
    let r: Rect;
    if (s.type === 'text') {
      const fs = Math.max(6, s.size * 5);
      const lines = (s.text ?? '').split('\n');
      r = { x: s.points[0][0], y: s.points[0][1], w: Math.max(...lines.map((l) => l.length)) * fs * 0.6, h: lines.length * fs * 1.2 };
    } else if (s.points.length === 1) r = { x: s.points[0][0], y: s.points[0][1], w: 0, h: 0 };
    else {
      const xs = s.points.map((p) => p[0]);
      const ys = s.points.map((p) => p[1]);
      r = normRect([Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]);
    }
    if (x >= r.x - pad && x <= r.x + r.w + pad && y >= r.y - pad && y <= r.y + r.h + pad) return i;
  }
  return -1;
}
