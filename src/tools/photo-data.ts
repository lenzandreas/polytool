import type { OutFile } from '../engines/types';
import { getLang } from '../i18n/index.ts';
import { t } from '../i18n/convert.ts';
import { h } from '../ui/dom.ts';
import { Status, busy, dropzone, moreOptions } from '../ui/widgets.ts';
import { stem } from '../ui/files.ts';
import { icon } from '../shell/icons.ts';
import { cleanPhoto, hasAny, hasLocation, readPhoto, type CleanMode, type PhotoInfo } from '../engines/photo-meta.ts';
import type { WorkFile } from '../shell/store';
import type { Mount } from './types';

interface Entry {
  file: File;
  format: string;
  url: string;
  info?: PhotoInfo;
  error?: string;
  row: HTMLElement;
}

/** Shows what photos reveal and removes it. The pictures themselves are not changed. */
export const mountPhotoData: Mount = (root, ctx) => {
  let entries: Entry[] = [];
  const status = new Status();
  const list = h('ul', { class: 'photo-list' });
  const panel = h('section', { class: 'panel' }, list);
  const mode = h('select', { id: 'photo-mode' }, h('option', { value: 'all' }, t('photoAll')), h('option', { value: 'location' }, t('photoLocationOnly')));
  const more = moreOptions(
    'photo-data',
    h('div', { class: 'settings' }, h('div', { class: 'setting' }, h('label', { for: 'photo-mode' }, t('photoWhat')), mode, h('p', { class: 'hint' }, t('photoWhatHint')))),
  );
  const run = h('button', { type: 'button', class: 'btn primary' });
  const bar = h('div', { class: 'actions' }, run);

  const relevant = (info: PhotoInfo) => (mode.value === 'location' ? hasLocation(info) : hasAny(info));
  const refresh = () => {
    for (const el of [panel, more, bar]) el.hidden = !entries.length;
    const todo = entries.filter((e) => e.info && relevant(e.info));
    run.disabled = !todo.length;
    run.textContent = t(mode.value === 'location' ? 'photoRunLocation' : 'photoRun');
    status.clear();
    if (entries.length && !todo.length && entries.every((e) => e.info)) status.success(t(mode.value === 'location' ? 'photoNoLocation' : 'photoNothing'));
  };
  mode.addEventListener('change', () => {
    ctx.clearResult();
    for (const e of entries) e.error = undefined;
    entries.forEach(paint);
    refresh();
  });

  const paint = (e: Entry) => {
    const facts = e.info ? describe(e.info) : [];
    e.row.querySelector('.facts')!.replaceChildren(
      ...(e.error
        ? [h('p', { class: 'photo-error' }, e.error)]
        : !e.info
          ? [h('p', { class: 'muted' }, t('photoReading'))]
          : !facts.length
            ? [h('p', { class: 'photo-clean' }, icon('check'), t('photoNothingHere'))]
            : [
                h(
                  'dl',
                  {},
                  facts.map(([label, value, hot]) => h('div', { class: hot ? 'hot' : undefined }, h('dt', {}, label), h('dd', {}, value))),
                ),
              ]),
    );
  };

  run.addEventListener('click', () =>
    busy(run, status, async () => {
      ctx.clearResult();
      const out: OutFile[] = [];
      let cleaned = 0;
      const suffix = t('photoSuffix');
      for (const e of entries) {
        e.error = undefined;
        if (e.info && !relevant(e.info)) {
          // Nothing to do, but the set of photos should stay complete.
          out.push({ name: e.file.name, blob: e.file });
        } else {
          try {
            const bytes = cleanPhoto(new Uint8Array(await e.file.arrayBuffer()), e.format, mode.value as CleanMode);
            out.push({ name: `${stem(e.file.name)}-${suffix}${/\.[^.]+$/.exec(e.file.name)?.[0] ?? `.${e.format}`}`, blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: e.file.type }) });
            cleaned++;
          } catch (err) {
            console.warn(err);
            e.error = t('photoFailed');
          }
        }
        paint(e);
      }
      status.clear();
      const failed = entries.filter((e) => e.error).length;
      if (failed) status.error(t('photoSomeFailed', { n: failed }));
      if (cleaned) ctx.deliver(out, { note: t(mode.value === 'location' ? 'photoDoneLocation' : 'photoDone', { n: cleaned }), zipName: `${t('photoZip')}.zip` });
    }),
  );

  const add = async (files: WorkFile[]) => {
    const fresh = files.map(({ file, format }) => {
      const url = URL.createObjectURL(file);
      const img = h('img', { src: url, alt: '', loading: 'lazy' });
      img.addEventListener('error', () => img.replaceWith(h('span', {}, format!.label)));
      const entry: Entry = { file, format: format!.id, url, row: null! };
      const remove = h('button', { type: 'button', class: 'icon-btn small', title: t('remove'), 'aria-label': `${t('remove')}: ${file.name}` }, icon('close'));
      remove.addEventListener('click', () => {
        entries = entries.filter((e) => e !== entry);
        entry.row.remove();
        URL.revokeObjectURL(url);
        ctx.clearResult();
        refresh();
      });
      entry.row = h('li', { class: 'photo' }, h('div', { class: 'thumb' }, img), h('div', { class: 'info' }, h('div', { class: 'name', title: file.name }, file.name), h('div', { class: 'facts' })), remove);
      return entry;
    });
    entries.push(...fresh);
    list.append(...fresh.map((e) => e.row));
    if (fresh.length) ctx.clearResult();
    fresh.forEach(paint);
    refresh();
    for (const e of fresh) {
      try {
        e.info = readPhoto(new Uint8Array(await e.file.arrayBuffer()), e.format);
      } catch (err) {
        console.warn(err);
        e.error = t('photoFailed');
      }
      paint(e);
    }
    refresh();
  };

  root.append(dropzone({ label: 'dropAny', accept: '.jpg,.jpeg,.png,.webp,.heic,.heif,.avif,image/*', multiple: true, onFiles: (f) => void ctx.receive(f) }), panel, more, bar, status.el);
  ctx.onFiles((f) => void add(f));
  void add(ctx.initial);
  refresh();
  return () => entries.forEach((e) => URL.revokeObjectURL(e.url));
};

/** Label, value, and whether it deserves special attention. */
function describe(i: PhotoInfo): [string, string, boolean?][] {
  const out: [string, string, boolean?][] = [];
  const locale = getLang() === 'de' ? 'de-DE' : 'en-GB';
  if (hasLocation(i)) {
    const angle = (value: number, plus: string, minus: string) => `${Math.abs(value).toLocaleString(locale, { minimumFractionDigits: 4, maximumFractionDigits: 4 })}° ${value < 0 ? minus : plus}`;
    const east = getLang() === 'de' ? 'O' : 'E';
    const exact = i.location && `${angle(i.location.lat, 'N', 'S')} ${angle(i.location.lon, east, 'W')}`;
    out.push([t('photoLocation'), [i.place, exact].filter(Boolean).join(' · ') || t('photoYes'), true]);
  }
  if (i.date) out.push([t('photoDate'), readableDate(i.date, locale)]);
  if (i.camera) out.push([t('photoCamera'), i.camera]);
  if (i.serial) out.push([t('photoSerial'), i.serial]);
  if (i.author) out.push([t('photoAuthor'), i.author]);
  if (i.text) out.push([t('photoText'), i.text]);
  if (i.software) out.push([t('photoSoftware'), i.software]);
  if (i.clip) out.push([t('photoClip'), t('photoYes')]);
  if (i.preview) out.push([t('photoPreview'), t('photoYes')]);
  if (!out.length && i.other) out.push([t('photoOther'), t('photoYes')]);
  return out;
}

/** Photos store local time without a time zone, so it is shown as it is. */
function readableDate(date: string, locale: string): string {
  const m = /^(\d{4})[:-](\d\d)[:-](\d\d)(?:[ T](\d\d):(\d\d))?/.exec(date);
  if (!m) return date;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0));
  return d.toLocaleString(locale, { dateStyle: 'medium', ...(m[4] ? { timeStyle: 'short' } : {}) });
}
