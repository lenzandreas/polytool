import { h } from './dom.ts';
import type { PDFDocumentProxy, PDFPageProxy } from '../engines/pdf/pdfjs';

/** The parts of a pdf.js form field annotation that are used here. */
interface FieldData {
  id: string;
  subtype: string;
  fieldType?: 'Tx' | 'Btn' | 'Ch' | 'Sig';
  fieldName?: string;
  alternativeText?: string;
  fieldValue?: string | string[] | null;
  rect: number[];
  hidden?: boolean;
  readOnly?: boolean;
  multiLine?: boolean;
  password?: boolean;
  comb?: boolean;
  maxLen?: number;
  textAlignment?: number | null;
  checkBox?: boolean;
  radioButton?: boolean;
  exportValue?: string;
  buttonValue?: string;
  options?: { exportValue: string; displayValue: string }[];
  multiSelect?: boolean;
  defaultAppearanceData?: { fontSize?: number };
}

export interface FormHooks {
  onChange: () => void;
  /** Text that was typed into a field, by field name. */
  onText: (name: string, value: string) => void;
  /** An empty signature field was clicked. The box is in the units of the layer. */
  onSign: (box: { x: number; y: number; w: number; h: number }, field: HTMLElement) => void;
  unsigned: Set<string>;
  /** Ids of all check boxes or radio buttons that share a name, on any page. */
  idsOf: (name: string) => string[];
  /** Contains the layers of all pages. */
  root: HTMLElement;
  signLabel: string;
}

/**
 * Puts inputs over the form fields of a page. What is typed goes into the
 * document's annotation storage, from which pdf.js writes the filled PDF.
 * The layer uses the page's size at scale 1.
 */
export async function addFormFields(pdf: PDFDocumentProxy, page: PDFPageProxy, layer: HTMLElement, hooks: FormHooks): Promise<void> {
  const viewport = page.getViewport({ scale: 1 });
  const storage = pdf.annotationStorage;
  const list = (await page.getAnnotations({ intent: 'display' })) as FieldData[];
  for (const f of list) {
    // Read-only fields are part of the page picture.
    if (f.subtype !== 'Widget' || f.hidden || f.readOnly || !f.fieldType) continue;
    const [x0, y0] = viewport.convertToViewportPoint(f.rect[0], f.rect[1]) as [number, number];
    const [x1, y1] = viewport.convertToViewportPoint(f.rect[2], f.rect[3]) as [number, number];
    const box = { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
    if (box.w < 2 || box.h < 2) continue;
    const el = control(f, box);
    if (!el) continue;
    el.classList.add('pdf-field');
    el.style.cssText = `left:${box.x}px;top:${box.y}px;width:${box.w}px;height:${box.h}px;${el.style.cssText}`;
    layer.append(el);
  }

  function control(f: FieldData, box: { x: number; y: number; w: number; h: number }): HTMLElement | null {
    const label = f.alternativeText || f.fieldName || '';
    const saved = storage.getRawValue(f.id) as { value?: unknown } | undefined;
    const save = (value: unknown) => {
      storage.setValue(f.id, { value });
      hooks.onChange();
    };

    if (f.fieldType === 'Tx') {
      const value = String(saved?.value ?? f.fieldValue ?? '');
      const lines = f.multiLine === true;
      const input = lines
        ? h('textarea', { 'aria-label': label, value })
        : h('input', { type: f.password ? 'password' : 'text', 'aria-label': label, value, autocomplete: 'off' });
      if (f.maxLen) input.maxLength = f.maxLen;
      const given = f.defaultAppearanceData?.fontSize || 0;
      const size = lines ? Math.min(given || 10, 24) : Math.min(given || box.h * 0.65, box.h * 0.8);
      input.style.fontSize = `${Math.max(4, size)}px`;
      input.style.textAlign = ['left', 'center', 'right'][f.textAlignment ?? 0] ?? 'left';
      if (f.comb && f.maxLen) {
        input.style.fontFamily = 'monospace';
        input.style.letterSpacing = `calc(${box.w / f.maxLen}px - 1ch)`;
        input.style.paddingLeft = `calc(${box.w / f.maxLen / 2}px - 0.5ch)`;
      }
      input.addEventListener('input', () => {
        save(input.value);
        if (f.fieldName) hooks.onText(f.fieldName, input.value);
      });
      return input;
    }

    if (f.fieldType === 'Btn' && (f.checkBox || f.radioButton)) {
      const own = f.checkBox ? f.exportValue : f.buttonValue;
      const checked = saved ? saved.value === true : f.fieldValue != null && f.fieldValue !== 'Off' && f.fieldValue === own;
      const input = h('input', { type: f.checkBox ? 'checkbox' : 'radio', 'aria-label': [label, own].filter(Boolean).join(': '), checked, 'data-name': f.fieldName ?? '' });
      if (f.radioButton) input.name = `pdf-${f.fieldName}`;
      input.addEventListener('change', () => {
        // Only one of several fields with the same name can be on. They may be on other pages.
        if (input.checked) {
          for (const id of hooks.idsOf(f.fieldName ?? '')) if (id !== f.id) storage.setValue(id, { value: false });
          hooks.root.querySelectorAll<HTMLInputElement>('input.pdf-field[data-name]').forEach((other) => {
            if (other !== input && other.dataset.name === f.fieldName) other.checked = false;
          });
        }
        save(input.checked);
      });
      return input;
    }

    if (f.fieldType === 'Ch') {
      const chosen = [saved?.value ?? f.fieldValue ?? []].flat() as string[];
      const select = h(
        'select',
        { 'aria-label': label, multiple: f.multiSelect },
        !chosen.length && !f.multiSelect ? h('option', { value: '', selected: true }, '') : null,
        (f.options ?? []).map((o) => h('option', { value: o.exportValue, selected: chosen.includes(o.exportValue) }, o.displayValue)),
      );
      select.style.fontSize = `${Math.max(4, Math.min(f.defaultAppearanceData?.fontSize || 10, box.h * 0.7, 14))}px`;
      select.addEventListener('change', () => {
        const values = [...select.selectedOptions].map((o) => o.value);
        save(f.multiSelect ? values : values[0]);
      });
      return select;
    }

    if (f.fieldType === 'Sig' && hooks.unsigned.has(f.fieldName ?? '')) {
      const button: HTMLButtonElement = h('button', { type: 'button', class: 'sign-here', onclick: () => hooks.onSign(box, button) }, hooks.signLabel);
      button.style.fontSize = `${Math.max(5, Math.min(box.h * 0.5, 12))}px`;
      return button;
    }
    return null;
  }
}
