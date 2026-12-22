import { h } from './dom.ts';
import { t } from '../i18n/pdf.ts';
import { INK, type InkColor } from '../engines/pdf/fill.ts';
import { prepareImage } from '../engines/pdf/images.ts';
import { detectFormat } from '../engines/formats.ts';
import { extractInk } from '../engines/ink.ts';

export interface Signature {
  png: Uint8Array;
  width: number;
  height: number;
}

type Stroke = [number, number][];
const PAD = { width: 640, height: 240 };
const css = (color: InkColor) => `rgb(${INK[color].map((c) => Math.round(c * 255)).join(' ')})`;

/**
 * Lets the user draw a signature or take it from a photo. Nothing is stored:
 * the picture only goes to the caller. Resolves to null if cancelled.
 */
export function askSignature(initialColor: InkColor): Promise<Signature | null> {
  return new Promise((resolve) => {
    let color = initialColor;
    let mode: 'draw' | 'photo' = 'draw';
    const strokes: Stroke[] = [];
    let photo: ImageData | undefined;
    let cut: HTMLCanvasElement | undefined;
    let result: Signature | null = null;

    // --- drawing
    const pad = h('canvas', { class: 'sign-pad', width: PAD.width * 2, height: PAD.height * 2, role: 'img', 'aria-label': t('signDraw') });
    const redraw = () => {
      const g = pad.getContext('2d')!;
      g.clearRect(0, 0, pad.width, pad.height);
      paint(g, strokes, color, 2, 0, 0);
      ready();
    };
    pad.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      pad.setPointerCapture(e.pointerId);
      const rect = pad.getBoundingClientRect();
      const pos = (ev: PointerEvent): [number, number] => [((ev.clientX - rect.left) / rect.width) * PAD.width, ((ev.clientY - rect.top) / rect.height) * PAD.height];
      const stroke: Stroke = [pos(e)];
      strokes.push(stroke);
      redraw();
      const move = (ev: PointerEvent) => {
        for (const p of ev.getCoalescedEvents?.() ?? [ev]) stroke.push(pos(p));
        redraw();
      };
      pad.addEventListener('pointermove', move);
      const up = () => pad.removeEventListener('pointermove', move);
      pad.addEventListener('pointerup', up, { once: true });
      pad.addEventListener('pointercancel', up, { once: true });
    });
    const undo = h('button', { type: 'button', class: 'btn small', onclick: () => (strokes.pop(), redraw()) }, t('signUndo'));

    // --- photo
    const message = h('p', { class: 'muted', role: 'status' });
    const preview = h('div', { class: 'sign-preview' });
    const strength = h('input', { type: 'range', min: 0, max: 100, value: 50, 'aria-label': t('signStrength') });
    const strengthRow = h('label', { class: 'sign-strength', hidden: true }, h('span', {}, t('signStrength')), strength);
    const file = h('input', { type: 'file', accept: 'image/*,.heic,.heif', 'aria-label': t('signChoosePhoto') });
    const extract = () => {
      cut = undefined;
      preview.replaceChildren();
      if (photo) {
        const ink = extractInk(photo, INK[color], Number(strength.value) / 100);
        if (ink) {
          cut = h('canvas', { width: ink.width, height: ink.height });
          cut.getContext('2d')!.putImageData(new ImageData(ink.data as Uint8ClampedArray<ArrayBuffer>, ink.width, ink.height), 0, 0);
          preview.append(cut);
        }
        message.textContent = ink ? '' : t('signNothing');
      }
      ready();
    };
    strength.addEventListener('input', extract);
    file.addEventListener('change', async () => {
      const picked = file.files?.[0];
      if (!picked) return;
      message.textContent = t('working');
      photo = undefined;
      try {
        const { bytes } = await prepareImage(picked, (await detectFormat(picked))?.id);
        const bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]));
        const scale = Math.min(1, 1400 / Math.max(bitmap.width, bitmap.height));
        const canvas = h('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) });
        const g = canvas.getContext('2d', { willReadFrequently: true })!;
        g.fillStyle = '#fff';
        g.fillRect(0, 0, canvas.width, canvas.height);
        g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        bitmap.close();
        photo = g.getImageData(0, 0, canvas.width, canvas.height);
        strengthRow.hidden = false;
        extract();
      } catch (err) {
        console.warn(err);
        message.textContent = t('imagesUnsupported', { name: picked.name });
        preview.replaceChildren();
        ready();
      }
    });

    // --- dialog
    const use = h('button', { type: 'submit', class: 'btn primary' }, t('signUse'));
    const ready = () => {
      undo.disabled = strokes.length === 0;
      use.disabled = mode === 'draw' ? strokes.length === 0 : !cut;
    };
    const drawPanel = h('div', {}, pad, h('div', { class: 'sign-row' }, h('span', { class: 'muted' }, t('signDrawHint')), undo));
    const photoPanel = h('div', { hidden: true }, h('p', {}, t('signPhotoHint')), file, preview, strengthRow, message);
    const switcher = <T extends string>(label: string, options: [T, string][], current: () => T, pick: (v: T) => void) => {
      const el = h('div', { class: 'seg', role: 'group', 'aria-label': label });
      const buttons = options.map(([value, text]) =>
        h('button', { type: 'button', onclick: () => (pick(value), show()) }, text),
      );
      const show = () => buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i][0] === current())));
      el.append(...buttons);
      show();
      return el;
    };
    const form = h(
      'form',
      { method: 'dialog' },
      h('h2', {}, t('signTitle')),
      h(
        'div',
        { class: 'sign-row' },
        switcher(t('signTitle'), [['draw', t('signDraw')], ['photo', t('signPhoto')]], () => mode, (v) => {
          mode = v;
          drawPanel.hidden = v !== 'draw';
          photoPanel.hidden = v !== 'photo';
          ready();
        }),
        switcher(t('inkColor'), [['black', t('colorBlack')], ['blue', t('colorBlue')]], () => color, (v) => {
          color = v;
          redraw();
          extract();
        }),
      ),
      drawPanel,
      photoPanel,
      h('p', { class: 'hint' }, t('signLegal')),
      h('div', { class: 'dialog-actions' }, h('button', { type: 'button', class: 'btn', onclick: () => dialog.close() }, t('cancel')), use),
    );
    const dialog = h('dialog', { class: 'dialog sign-dialog' }, form);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const canvas = mode === 'draw' ? drawn(strokes, color) : cut;
      canvas?.toBlob(async (blob) => {
        if (blob) result = { png: new Uint8Array(await blob.arrayBuffer()), width: canvas.width, height: canvas.height };
        dialog.close();
      }, 'image/png');
    });
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(result);
    });
    document.body.append(dialog);
    dialog.showModal();
    redraw();
  });
}

function paint(g: CanvasRenderingContext2D, strokes: Stroke[], color: InkColor, scale: number, left: number, top: number): void {
  g.save();
  g.scale(scale, scale);
  g.translate(-left, -top);
  g.strokeStyle = g.fillStyle = css(color);
  g.lineWidth = 3;
  g.lineCap = g.lineJoin = 'round';
  for (const s of strokes) {
    g.beginPath();
    if (s.length < 3) {
      g.arc(s[0][0], s[0][1], 2, 0, Math.PI * 2);
      g.fill();
    }
    g.moveTo(...s[0]);
    // Curves through the middles of the points give a smooth line.
    for (let i = 1; i < s.length - 1; i++) g.quadraticCurveTo(...s[i], (s[i][0] + s[i + 1][0]) / 2, (s[i][1] + s[i + 1][1]) / 2);
    g.lineTo(...s[s.length - 1]);
    g.stroke();
  }
  g.restore();
}

/** The drawing cut to its size, sharp enough for print. */
function drawn(strokes: Stroke[], color: InkColor): HTMLCanvasElement {
  const xs = strokes.flat().map((p) => p[0]);
  const ys = strokes.flat().map((p) => p[1]);
  const pad = 4;
  const [left, top] = [Math.min(...xs) - pad, Math.min(...ys) - pad];
  const scale = 3;
  const canvas = h('canvas', { width: Math.ceil((Math.max(...xs) + pad - left) * scale), height: Math.ceil((Math.max(...ys) + pad - top) * scale) });
  paint(canvas.getContext('2d')!, strokes, color, scale, left, top);
  return canvas;
}
