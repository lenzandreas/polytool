export type Lang = 'en' | 'de';

const KEY = 'polytool.lang';

function initialLang(): Lang {
  const saved = readSetting(KEY);
  if (saved === 'de' || saved === 'en') return saved;
  return (navigator.language || 'en').toLowerCase().startsWith('de') ? 'de' : 'en';
}

/** localStorage that never throws (it can be blocked by the browser). */
export function readSetting(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function writeSetting(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage may be blocked */
  }
}

let lang: Lang = initialLang();
export const getLang = (): Lang => lang;

export function setLang(next: Lang): void {
  lang = next;
  writeSetting(KEY, next);
  document.documentElement.lang = next;
}

export type Vars = Record<string, string | number>;

/** Builds a translate function for one part of the app. Placeholders look like {name}. */
export function makeT<K extends string>(en: Record<K, string>, de: Record<K, string>) {
  const dicts = { en, de };
  return (key: K, vars: Vars = {}): string => dicts[lang][key].replace(/\{(\w+)\}/g, (all, k) => (k in vars ? String(vars[k]) : all));
}
