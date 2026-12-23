import { h } from './dom.ts';
import { getLang } from '../i18n/index.ts';
import { t } from '../i18n/pdf.ts';
import type { OcrLang } from '../engines/ocr/recognize';

/** Choice of the languages a document may be written in. */
export function ocrLanguage(): { el: HTMLSelectElement; langs: () => OcrLang[] } {
  const el = h(
    'select',
    {},
    h('option', { value: 'deu+eng' }, t('ocrBoth')),
    h('option', { value: 'deu' }, t('ocrGerman')),
    h('option', { value: 'eng' }, t('ocrEnglish')),
  );
  if (getLang() === 'en') el.append(el.options[1]);
  return { el, langs: () => el.value.split('+') as OcrLang[] };
}
