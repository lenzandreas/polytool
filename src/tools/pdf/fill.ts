import { h } from '../../ui/dom.ts';
import { getLang } from '../../i18n/index.ts';
import { t, type Key } from '../../i18n/pdf.ts';
import { Status, busy } from '../../ui/widgets.ts';
import { pdfFile, stem } from '../../ui/files.ts';
import { singlePdf, type LoadedPdf } from '../../ui/single.ts';
import { whenVisible } from '../../ui/thumbs.ts';
import { addFormFields } from '../../ui/form-fields.ts';
import { askSignature, type Signature } from '../../ui/signature.ts';
import { icon, type IconName } from '../../shell/icons.ts';
import { renderPage, type PDFPageProxy } from '../../engines/pdf/pdfjs.ts';
import { INK, LINE_HEIGHT, MARKS, MARK_STROKE, MissingLettersError, placeOnPdf, readFormInfo, type InkColor, type MarkShape, type Placed } from '../../engines/pdf/fill.ts';
import type { Mount } from '../types';

type Mode = 'text' | 'date' | MarkShape;

/** Something placed on a page. Position and size are in the page's size at scale 1, y down. */
interface Item {
  page: number;
  x: number;
  y: number;
  /** Font size, side of a mark, or height of a signature. */
  size: number;
  color: InkColor;
  content: { kind: 'text'; text: string } | { kind: 'mark'; shape: MarkShape } | { kind: 'image'; signature: Signature; url: string };
  el: HTMLElement;
  /** The signature field it was put into. */
  field?: HTMLElement;
}

interface PageView {
  page: PDFPageProxy;
  width: number;
  height: number;
  layer: HTMLElement;
  stage: HTMLElement;
}

const FONT = 'Helvetica, Arial, "Liberation Sans", sans-serif';
const MIN = 5;
const measure = document.createElement('canvas').getContext('2d')!;

export const mountFill: Mount = (root, ctx) => {
  const status = new Status();
  const body = h('div', { class: 'tool-body' }, status.el);
  let cleanup = () => {};
  const slot = singlePdf({
    ctx,
    status,
    onLoad: (doc) => build(doc),
    onClear: () => {
      cleanup();
      body.replaceChildren(status.el);
    },
  });
  root.append(slot.el, body);

  const build = async (doc: LoadedPdf) => {
    const info = await readFormInfo(doc.bytes); // also refuses files that cannot be changed
    const fields = await doc.pdf.getFieldObjects();
    const count = doc.pdf.numPages;
    const items: Item[] = [];
    const views: (PageView | undefined)[] = [];
    /** Values typed into text fields, by name. */
    const typed = new Map<string, string>();
    let touched = false;
    let mode: Mode | null = fields ? null : 'text';
    let color: InkColor = 'black';
    let selected: Item | undefined;
    /** Kept only while this file is open, to sign several places. */
    let signature: { content: Extract<Item['content'], { kind: 'image' }>; color: InkColor } | undefined;
    const urls: string[] = [];

    const changed = () => {
      touched = true;
      ctx.clearResult();
    };

    // --- items
    const select = (item: Item | undefined) => {
      if (item === selected) return;
      const old = selected;
      selected = item;
      old?.el.classList.remove('selected');
      item?.el.classList.add('selected');
      if (old?.content.kind === 'text' && !old.content.text.trim()) remove(old);
      renderTools();
    };
    const remove = (item: Item) => {
      const i = items.indexOf(item);
      if (i < 0) return;
      items.splice(i, 1);
      item.el.remove();
      if (item.field && !items.some((other) => other.field === item.field)) item.field.classList.remove('signed');
      if (selected === item) selected = undefined;
      changed();
      renderTools();
    };
    const sizeOf = (item: Item): { w: number; h: number } => {
      const { content, size } = item;
      if (content.kind === 'mark') return { w: size, h: size };
      if (content.kind === 'image') return { w: (size * content.signature.width) / content.signature.height, h: size };
      measure.font = `${size * 10}px ${FONT}`;
      const lines = content.text.split('\n');
      return { w: Math.max(size, ...lines.map((l) => measure.measureText(l).width / 10)) + size * 0.3, h: lines.length * LINE_HEIGHT * size };
    };
    const layout = (item: Item) => {
      const { width, height } = views[item.page]!;
      const { w, h: high } = sizeOf(item);
      item.x = Math.min(Math.max(item.x, Math.min(0, 10 - w)), width - 10);
      item.y = Math.min(Math.max(item.y, 0), height - Math.min(high, 10));
      Object.assign(item.el.style, { left: `${item.x}px`, top: `${item.y}px`, width: `${w}px`, height: `${high}px`, fontSize: `${item.size}px`, color: css(item.color) });
    };
    const resize = (item: Item, size: number) => {
      const { width, height } = views[item.page]!;
      item.size = Math.min(Math.max(size, MIN), item.content.kind === 'text' ? 96 : height);
      if (item.content.kind === 'image') item.size = Math.min(item.size, (width * item.content.signature.height) / item.content.signature.width);
      layout(item);
      changed();
    };

    /** Lets `handle` drag; `apply` gets the distance in page units. */
    const draggable = (handle: Element, item: Item, apply: (dx: number, dy: number, start: { x: number; y: number; size: number }) => void) => {
      handle.addEventListener('pointerdown', (event) => {
        const e = event as PointerEvent;
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        select(item);
        item.el.focus({ preventScroll: true });
        handle.setPointerCapture(e.pointerId);
        const start = { x: item.x, y: item.y, size: item.size };
        const scale = scaleOf(views[item.page]!);
        const move = (event: Event) => {
          const ev = event as PointerEvent;
          apply((ev.clientX - e.clientX) / scale, (ev.clientY - e.clientY) / scale, start);
        };
        const up = () => {
          handle.removeEventListener('pointermove', move);
          handle.removeEventListener('pointerup', up);
          handle.removeEventListener('pointercancel', up);
        };
        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', up);
        handle.addEventListener('pointercancel', up);
      });
    };
    const moveTo = (item: Item, x: number, y: number) => {
      item.x = x;
      item.y = y;
      layout(item);
      changed();
    };

    const add = (page: number, x: number, y: number, size: number, content: Item['content'], ink: InkColor): Item => {
      const name = t(content.kind === 'text' ? 'fillText' : content.kind === 'image' ? 'fillSignature' : content.shape === 'check' ? 'fillCheck' : 'fillCross');
      const el = h('div', { class: `placed placed-${content.kind}`, role: 'group', 'aria-label': name, tabindex: content.kind === 'text' ? -1 : 0 });
      const item: Item = { page, x, y, size, color: ink, content, el };
      const grip = h('button', { type: 'button', class: 'grip', title: t('fillMove'), 'aria-label': t('fillMove') }, '✥');
      const tool = (label: string, key: Key, run: () => void) => h('button', { type: 'button', title: t(key), 'aria-label': t(key), onclick: run }, label);
      const bar = h(
        'div',
        { class: 'placed-bar' },
        grip,
        tool('−', 'fillSmaller', () => resize(item, item.size / 1.15)),
        tool('+', 'fillBigger', () => resize(item, item.size * 1.15)),
        tool('✕', 'remove', () => remove(item)),
      );
      if (content.kind === 'text') {
        const area = h('textarea', { 'aria-label': name, value: content.text, rows: 1, spellcheck: 'false', wrap: 'off' });
        area.addEventListener('input', () => {
          content.text = area.value;
          layout(item);
          changed();
        });
        area.addEventListener('focus', () => select(item));
        el.append(area);
      } else {
        el.append(content.kind === 'image' ? h('img', { src: content.url, alt: name, draggable: 'false' }) : markSvg(content.shape));
        const corner = h('span', { class: 'corner', 'aria-hidden': 'true' });
        el.append(corner);
        el.addEventListener('focus', () => select(item));
        draggable(el, item, (dx, dy, s) => moveTo(item, s.x + dx, s.y + dy));
        const ratio = sizeOf(item).w / size;
        draggable(corner, item, (dx, dy, s) => resize(item, s.size + Math.max(dx / ratio, dy)));
      }
      el.append(bar);
      bar.addEventListener('pointerdown', (e) => e.stopPropagation());
      draggable(grip, item, (dx, dy, s) => moveTo(item, s.x + dx, s.y + dy));
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          (document.activeElement as HTMLElement | null)?.blur();
          return select(undefined);
        }
        if (e.target instanceof HTMLTextAreaElement) return;
        const step = e.shiftKey ? 10 : 1;
        const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
        if (by) moveTo(item, item.x + by[0], item.y + by[1]);
        else if (e.key === 'Delete' || e.key === 'Backspace') remove(item);
        else return;
        e.preventDefault();
      });
      items.push(item);
      views[page]!.layer.append(el);
      layout(item);
      changed();
      select(item);
      if (content.kind === 'text') el.querySelector('textarea')!.focus({ preventScroll: true });
      return item;
    };

    /** Places what the current mode stands for around a point. */
    const placeAt = (page: number, x: number, y: number) => {
      if (!mode) return;
      if (mode === 'text' || mode === 'date') {
        const text = mode === 'date' ? new Date().toLocaleDateString(getLang() === 'de' ? 'de-DE' : 'en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
        add(page, x, y - (textSize * LINE_HEIGHT) / 2, textSize, { kind: 'text', text }, color);
      } else {
        add(page, x - markSize / 2, y - markSize / 2, markSize, { kind: 'mark', shape: mode }, color);
      }
    };
    // New things get the size of the last one of their kind.
    let textSize = 11;
    let markSize = 12;
    const rememberSize = () => {
      if (selected?.content.kind === 'text') textSize = selected.size;
      if (selected?.content.kind === 'mark') markSize = selected.size;
    };

    /** The page in the middle of the window and the point of it that is there. */
    const middle = (): { page: number; x: number; y: number } | undefined => {
      const y = window.innerHeight / 2;
      let best: { page: number; x: number; y: number; far: number } | undefined;
      views.forEach((view, page) => {
        if (!view) return;
        const rect = view.stage.getBoundingClientRect();
        const far = Math.max(rect.top - y, y - rect.bottom, 0);
        if (best && best.far <= far) return;
        const scale = scaleOf(view);
        best = { page, x: view.width / 2, y: Math.min(Math.max((y - rect.top) / scale, 30), view.height - 60), far };
      });
      return best;
    };

    /** Brings what was just placed out from under the bars. */
    const reveal = () => selected?.el.scrollIntoView({ block: 'center', inline: 'nearest' });

    const sign = async (target?: { page: number; box: { x: number; y: number; w: number; h: number }; field: HTMLElement }) => {
      if (!signature) {
        const made = await askSignature(color);
        if (!made) return;
        const url = URL.createObjectURL(new Blob([made.png as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
        urls.push(url);
        signature = { content: { kind: 'image', signature: made, url }, color };
      }
      const { width: w, height: high } = signature.content.signature;
      mode = null;
      if (target) {
        const { x, y, w: bw, h: bh } = target.box;
        const size = Math.min(bh, (bw * high) / w);
        const item = add(target.page, x + (bw - (size * w) / high) / 2, y + (bh - size) / 2, size, signature.content, color);
        item.field = target.field;
        target.field.classList.add('signed');
      } else {
        const at = middle();
        if (!at) return;
        const size = Math.min(60, (170 * high) / w);
        add(at.page, at.x - (size * w) / high / 2, at.y - size / 2, size, signature.content, color);
      }
      reveal();
      renderTools();
    };

    // --- toolbar
    const tools = h('div', { class: 'fill-tools' });
    const renderTools = () => {
      const button = (id: Mode, name: IconName, label: string) =>
        h(
          'button',
          {
            type: 'button',
            class: 'btn small',
            'aria-pressed': String(mode === id),
            'aria-label': label,
            title: label,
            onclick: (e: Event) => {
              rememberSize();
              mode = mode === id ? null : id;
              select(undefined);
              renderTools();
              // From the keyboard there is no place to click, so put it into the middle.
              const at = (e as MouseEvent).detail === 0 && mode ? middle() : undefined;
              if (at) {
                placeAt(at.page, at.x, at.y);
                reveal();
              }
              else tools.querySelector<HTMLElement>(`[data-mode=${id}]`)?.focus({ preventScroll: true });
            },
            'data-mode': id,
          },
          icon(name),
          h('span', { class: 'wide-only' }, label),
        );
      const ink = (value: InkColor, label: string) =>
        h(
          'button',
          {
            type: 'button',
            'aria-pressed': String((selected && selected.content.kind !== 'image' ? selected.color : color) === value),
            onclick: () => {
              color = value;
              if (selected && selected.content.kind !== 'image') {
                selected.color = value;
                layout(selected);
                changed();
              }
              renderTools();
            },
          },
          label,
        );
      const hint = mode === 'text' ? 'fillHintText' : mode ? 'fillHintPlace' : selected ? 'fillHintSelected' : fields ? 'fillHintFields' : 'fillHintNone';
      tools.replaceChildren(
        h(
          'div',
          { class: 'fill-buttons' },
          button('text', 'text', t('fillText')),
          button('check', 'check', t('fillCheck')),
          button('cross', 'close', t('fillCross')),
          button('date', 'date', t('fillDate')),
          h('button', { type: 'button', class: 'btn small', onclick: () => void sign() }, icon('sign'), t(signature ? 'fillSignAgain' : 'fillSignature')),
          signature ? h('button', { type: 'button', class: 'btn small ghost', onclick: () => ((signature = undefined), void sign()) }, t('fillSignNew')) : null,
          h('div', { class: 'seg', role: 'group', 'aria-label': t('inkColor') }, ink('black', t('colorBlack')), ink('blue', t('colorBlue'))),
        ),
        h('p', { class: 'hint', role: 'status' }, t(hint)),
      );
      pagesEl.classList.toggle('placing', mode !== null);
    };

    // --- pages
    const pagesEl = h('div', { class: 'redact-pages fill-pages' });
    const resizer = new ResizeObserver(() => views.forEach((v) => v && fit(v)));
    const fit = (view: PageView) => {
      const scale = scaleOf(view);
      view.layer.style.transform = `scale(${scale})`;
      view.layer.style.setProperty('--inverse', String(1 / scale));
    };
    for (let i = 0; i < count; i++) pagesEl.append(buildPage(i));
    resizer.observe(pagesEl);
    cleanup = () => {
      cleanup = () => {};
      resizer.disconnect();
      urls.splice(0).forEach((url) => URL.revokeObjectURL(url));
      signature = undefined;
    };

    function buildPage(index: number): HTMLElement {
      const canvasBox = h('div', { class: 'page-canvas' });
      const layer = h('div', { class: 'fill-layer' });
      const stage = h('div', { class: 'page-stage' }, canvasBox, layer);
      layer.addEventListener('click', (e) => {
        if (e.target !== layer || !views[index]) return;
        rememberSize();
        select(undefined);
        const rect = layer.getBoundingClientRect();
        const scale = scaleOf(views[index]);
        placeAt(index, (e.clientX - rect.left) / scale, (e.clientY - rect.top) / scale);
      });
      whenVisible(stage, async () => {
        try {
          const page = await doc.pdf.getPage(index + 1);
          const vp = page.getViewport({ scale: 1 });
          stage.style.aspectRatio = `${vp.width} / ${vp.height}`;
          layer.style.width = `${vp.width}px`;
          layer.style.height = `${vp.height}px`;
          const view: PageView = { page, width: vp.width, height: vp.height, layer, stage };
          const ratio = Math.min(window.devicePixelRatio || 1, 2);
          const canvas = await renderPage(page, scaleOf(view) * ratio, { withoutFields: true });
          canvasBox.replaceChildren(canvas);
          await addFormFields(doc.pdf, page, layer, {
            onChange: () => {
              select(undefined);
              changed();
            },
            onText: (name, value) => typed.set(name, value),
            onSign: (box, field) => void sign({ page: index, box, field }),
            unsigned: info.unsigned,
            idsOf: (name) => ((fields?.get(name) ?? []) as { id: string }[]).map((f) => f.id),
            root: pagesEl,
            signLabel: t('fillSignHere'),
          });
          views[index] = view;
          fit(view);
          stage.dataset.ready = '';
        } catch (err) {
          console.warn(err);
          canvasBox.classList.add('failed');
        }
      });
      return h('section', { class: 'redact-page' }, count > 1 ? h('div', { class: 'page-head' }, h('span', {}, t('pageOf', { n: index + 1, total: count }))) : null, stage);
    }

    // --- save
    const run = h('button', { type: 'button', class: 'btn primary' }, t('fillButton'));
    run.addEventListener('click', () =>
      busy(run, status, async () => {
        select(undefined);
        if (!touched || (!items.length && !doc.pdf.annotationStorage.size)) return status.error(t('fillNothing'));
        try {
          ctx.clearResult();
          const filled = doc.pdf.annotationStorage.size ? await doc.pdf.saveDocument() : doc.bytes;
          const out = await placeOnPdf(filled, items.map(toPlaced), loadFont, typed);
          const signed = items.some((i) => i.content.kind === 'image');
          status.clear();
          ctx.deliver([pdfFile(out, `${stem(doc.name)}-${t(signed ? 'fillSuffixSigned' : 'fillSuffix')}.pdf`)]);
        } catch (err) {
          if (err instanceof MissingLettersError) return status.error(t('fillLetters', { letters: err.message }));
          status.fail(err, doc.name);
        }
      }),
    );

    function toPlaced(item: Item): Placed {
      const { page, width } = views[item.page]!;
      const viewport = page.getViewport({ scale: 1 });
      const [x, y] = viewport.convertToPdfPoint(item.x, item.y) as [number, number];
      const [x2, y2] = viewport.convertToPdfPoint(item.x + width, item.y) as [number, number];
      const base = {
        page: item.page,
        frame: { x, y, angle: (Math.atan2(y2 - y, x2 - x) * 180) / Math.PI, unit: Math.hypot(x2 - x, y2 - y) / width },
      };
      const { content, size, color: ink } = item;
      if (content.kind === 'text') return { ...base, kind: 'text', text: content.text, size, color: ink };
      if (content.kind === 'mark') return { ...base, kind: 'mark', shape: content.shape, size, color: ink };
      const { w, h: high } = sizeOf(item);
      return { ...base, kind: 'image', png: content.signature.png, width: w, height: high };
    }

    body.replaceChildren(
      ...(info.signed ? [h('p', { class: 'notice' }, t('fillSigned'))] : []),
      tools,
      pagesEl,
      h('div', { class: 'sticky-bar' }, h('span', { class: 'muted wide-only' }, t('fillCheckResult')), h('span', { class: 'spacer' }), run),
      status.el,
    );
    renderTools();
  };

  return () => {
    cleanup();
    slot.destroy();
  };
};

const css = (color: InkColor) => `rgb(${INK[color].map((c) => Math.round(c * 255)).join(' ')})`;
const scaleOf = (view: PageView) => view.stage.clientWidth / view.width;
const loadFont = async () => new Uint8Array(await (await fetch(new URL('pdfjs/standard_fonts/LiberationSans-Regular.ttf', document.baseURI))).arrayBuffer());

function markSvg(shape: MarkShape): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 1 1');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', MARKS[shape].map((line) => `M${line.map((p) => p.join(' ')).join('L')}`).join(''));
  path.setAttribute('stroke-width', String(MARK_STROKE));
  svg.append(path);
  return svg;
}
