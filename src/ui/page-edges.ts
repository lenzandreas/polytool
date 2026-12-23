import { h } from './dom.ts';
import { t } from '../i18n/pdf.ts';
import type { Pixels } from '../engines/ink';
import { WHOLE, isConvex, type Point, type Quad } from '../engines/scan/geometry.ts';
import { toCanvas } from '../engines/scan/index.ts';

const NS = 'http://www.w3.org/2000/svg';
/** The magnifier shows this many pixels of the photo at three times their size. */
const LENS = 44;

/**
 * Lets the user move the corners of the page in the photo. `auto` are the
 * corners that were found, if any; `extra` is shown next to the buttons.
 * Resolves to null if cancelled.
 */
export function askEdges(photo: Pixels, start: Quad, auto: Quad | null, extra: HTMLElement): Promise<Quad | null> {
  return new Promise((resolve) => {
    const { width: w, height: h_ } = photo;
    let quad = start.map((p) => [...p]) as Quad;
    let result: Quad | null = null;

    const picture = toCanvas(photo);
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${w} ${h_}`);
    svg.setAttribute('aria-hidden', 'true');
    const shade = document.createElementNS(NS, 'path');
    const outline = document.createElementNS(NS, 'polygon');
    svg.append(shade, outline);

    const lens = h('canvas', { class: 'edges-lens', width: LENS * 3, height: LENS * 3, hidden: true, 'aria-hidden': 'true' });
    const magnify = ([x, y]: Point) => {
      const g = lens.getContext('2d')!;
      const size = LENS * 3;
      g.fillStyle = '#000';
      g.fillRect(0, 0, size, size);
      g.drawImage(picture, x * w - LENS / 2, y * h_ - LENS / 2, LENS, LENS, 0, 0, size, size);
      g.fillStyle = '#5b5bf0';
      g.fillRect(size / 2 - 0.75, size / 2 - 14, 1.5, 28);
      g.fillRect(size / 2 - 14, size / 2 - 0.75, 28, 1.5);
      // Out of the way of the finger.
      lens.classList.toggle('right', x < 0.5);
      lens.hidden = false;
    };

    const move = (i: number, [x, y]: Point) => {
      const next = [...quad] as Quad;
      next[i] = [Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))];
      if (!isConvex(next)) return;
      quad = next;
      draw();
      magnify(quad[i]);
    };
    const handles = quad.map((_, i) => {
      const el = h('button', { type: 'button', class: 'edges-corner', 'aria-label': t('scanCorner', { n: i + 1 }) });
      el.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        el.focus({ preventScroll: true });
        el.setPointerCapture(e.pointerId);
        const box = picture.getBoundingClientRect();
        const from = quad[i];
        const drag = (ev: PointerEvent) => move(i, [from[0] + (ev.clientX - e.clientX) / box.width, from[1] + (ev.clientY - e.clientY) / box.height]);
        const end = () => {
          el.removeEventListener('pointermove', drag);
          lens.hidden = true;
        };
        magnify(from);
        el.addEventListener('pointermove', drag);
        el.addEventListener('lostpointercapture', end, { once: true });
      });
      el.addEventListener('keydown', (e) => {
        const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!by) return;
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        move(i, [quad[i][0] + (by[0] * step) / w, quad[i][1] + (by[1] * step) / h_]);
      });
      el.addEventListener('blur', () => (lens.hidden = true));
      return el;
    });
    const draw = () => {
      const corners = quad.map(([x, y]) => `${x * w} ${y * h_}`);
      outline.setAttribute('points', corners.join(' '));
      shade.setAttribute('d', `M0 0H${w}V${h_}H0Z M${corners.join('L')}Z`);
      handles.forEach((el, i) => {
        el.style.left = `${quad[i][0] * 100}%`;
        el.style.top = `${quad[i][1] * 100}%`;
      });
    };
    const set = (to: Quad) => () => {
      quad = to.map((p) => [...p]) as Quad;
      draw();
    };

    const form = h(
      'form',
      { method: 'dialog' },
      h('h2', {}, t('scanEdgesTitle')),
      h('p', { class: 'hint' }, auto ? t('scanEdgesHint') : t('scanEdgesNone')),
      h('div', { class: 'edges-stage' }, h('div', { class: 'edges-photo' }, picture, svg, ...handles, lens)),
      h(
        'div',
        { class: 'sign-row' },
        h(
          'div',
          { class: 'edges-buttons' },
          h('button', { type: 'button', class: 'btn small', disabled: !auto, onclick: () => auto && set(auto)() }, t('scanFound')),
          h('button', { type: 'button', class: 'btn small', onclick: set(WHOLE) }, t('scanWhole')),
        ),
        extra,
      ),
      h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'btn', onclick: () => dialog.close() }, t('cancel')), h('button', { type: 'submit', class: 'btn primary' }, t('scanApply'))),
    );
    const dialog = h('dialog', { class: 'dialog edges-dialog' }, form);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      result = quad;
      dialog.close();
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(result);
    });
    draw();
    document.body.append(dialog);
    dialog.showModal();
  });
}
