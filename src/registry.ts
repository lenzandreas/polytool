// Every tool of the app. The suggestions on the start page, the "All tools"
// page, the search and the addresses (#merge, #redact, …) are built from this
// list, so a new tool only needs one entry here.
import type { Mount } from './tools/types';
import type { Options } from './engines/types';
import type { IconName } from './shell/icons';
import { targetsFor } from './engines/convert/targets.ts';
import { byId } from './engines/formats.ts';
import { st } from './i18n/shell.ts';
import { t as pt } from './i18n/pdf.ts';

/** How many files of each kind are selected. */
export interface Selection {
  total: number;
  pdf: number;
  image: number;
  text: number; // documents that are not PDFs
  data: number;
  audio: number;
  video: number;
  formats: string[];
}

export interface ToolDef {
  id: string;
  group: 'pdf' | 'convert' | 'edit';
  icon: IconName;
  title: () => string;
  /** Other title in the suggestions for a certain selection. */
  suggestTitle?: (s: Selection) => string | undefined;
  desc: () => string;
  /** Extra search words, English and German. */
  words: string;
  /** Can the tool work with files of this format (id)? */
  accepts: (format: string) => boolean;
  /** Which of the accepted files it starts with; all of them if left out. */
  starts?: (format: string) => boolean;
  /** Fewest files that make sense. */
  min?: number;
  /** How well the tool fits the selected files; 0 = do not put it up front. */
  score: (s: Selection) => number;
  load: () => Promise<Mount>;
}

const is = (...ids: string[]) => (id: string) => ids.includes(id);
const cat = (c: string) => (id: string) => byId.get(id)?.category === c;
const isPdf = is('pdf');
const isImage = cat('image');
const only = (n: number, s: Selection) => n > 0 && n === s.total;
/** Files as cameras and phones make them. */
const isPhotos = (s: Selection) => s.formats.every(is('jpg', 'heic'));
/** Score that applies only if all files are PDFs. */
const forPdfs = (score: number) => (s: Selection) => (only(s.pdf, s) ? score : 0);

/** A converter preset: the batch converter, opened ready for one job. */
export interface Preset {
  to?: (from: string) => string | undefined;
  options?: Partial<Options>;
  /** Open the editor for the file right away. */
  edit?: boolean;
}
const converter = (preset: Preset = {}) => async (): Promise<Mount> => {
  const { mountConvert } = await import('./tools/convert.ts');
  return (root, ctx) => mountConvert(root, ctx, preset);
};
const convertible = (id: string) => targetsFor(id).length > 0;
const reaches = (to: string) => (id: string) => id !== to && targetsFor(id).includes(to);

const TEXT = is('docx', 'html', 'md', 'txt');
const WORKBOOK = is('xlsx', 'xls', 'ods');

export const TOOLS: ToolDef[] = [
  {
    id: 'merge', group: 'pdf', icon: 'merge', title: () => pt('mergeTitle'), desc: () => pt('mergeDesc'),
    suggestTitle: () => st('combineTitle'),
    words: 'merge combine join append zusammenfügen verbinden zusammenführen',
    accepts: (id) => isPdf(id) || isImage(id), min: 2,
    score: (s) => (s.pdf > 0 && s.pdf + s.image === s.total && s.total > 1 ? 100 : 0),
    load: async () => (await import('./tools/pdf/merge.ts')).mountMerge,
  },
  {
    id: 'compress', group: 'pdf', icon: 'shrink', title: () => pt('compressTitle'), desc: () => pt('compressDesc'),
    words: 'compress smaller shrink reduce size kleiner verkleinern komprimieren größe',
    accepts: isPdf, score: forPdfs(90),
    load: async () => (await import('./tools/pdf/compress.ts')).mountCompress,
  },
  {
    id: 'redact', group: 'pdf', icon: 'redact', title: () => pt('redactTitle'), desc: () => pt('redactDesc'),
    words: 'redact black out hide censor anonymize schwärzen unkenntlich anonymisieren',
    accepts: isPdf, score: forPdfs(80),
    load: async () => (await import('./tools/pdf/redact.ts')).mountRedact,
  },
  {
    id: 'split', group: 'pdf', icon: 'split', title: () => pt('splitTitle'), desc: () => pt('splitDesc'),
    words: 'split separate extract pages cut aufteilen trennen teilen seiten herausziehen extrahieren',
    accepts: isPdf, score: forPdfs(75),
    load: async () => (await import('./tools/pdf/split.ts')).mountSplit,
  },
  {
    id: 'fill', group: 'pdf', icon: 'sign', title: () => pt('fillTitle'), desc: () => pt('fillDesc'),
    words: 'fill form sign signature write type text tick checkbox date annotate ausfüllen formular unterschreiben unterschrift signieren schreiben ankreuzen haken datum',
    accepts: isPdf, score: (s) => (only(s.pdf, s) ? (s.total === 1 ? 85 : 45) : 0),
    load: async () => (await import('./tools/pdf/fill.ts')).mountFill,
  },
  {
    id: 'organize', group: 'pdf', icon: 'pages', title: () => pt('organizeTitle'), desc: () => pt('organizeDesc'),
    words: 'organize reorder sort rotate delete duplicate pages ordnen sortieren drehen löschen seiten',
    accepts: isPdf, score: forPdfs(70),
    load: async () => (await import('./tools/pdf/organize.ts')).mountOrganize,
  },
  {
    id: 'scan', group: 'pdf', icon: 'scan', title: () => pt('scanTitle'), desc: () => pt('scanDesc'),
    words: 'scan scanner paper document letter receipt whiteboard photo camera straighten crop perspective shadow einscannen papier dokument brief beleg quittung kassenbon foto kamera abfotografieren begradigen entzerren schatten',
    accepts: isImage,
    // Paper is photographed with a camera; screenshots and drawings are PNG and the like.
    score: (s) => (only(s.image, s) && isPhotos(s) ? 72 : 0),
    load: async () => (await import('./tools/pdf/scan.ts')).mountScan,
  },
  {
    id: 'images', group: 'pdf', icon: 'toPdf', title: () => pt('imagesTitle'), desc: () => pt('imagesDesc'),
    words: 'images photos scans jpg png heic to pdf bilder fotos scans zu pdf',
    accepts: isImage, score: (s) => (only(s.image, s) ? (s.total > 1 ? 85 : isPhotos(s) ? 62 : 75) : 0),
    load: async () => (await import('./tools/pdf/images.ts')).mountImages,
  },
  {
    id: 'export', group: 'pdf', icon: 'toImages', title: () => pt('exportTitle'), desc: () => pt('exportDesc'),
    words: 'pdf to images pictures jpg png webp export pdf zu bildern bild',
    accepts: isPdf, score: forPdfs(50),
    load: async () => (await import('./tools/pdf/export.ts')).mountExport,
  },
  {
    id: 'ocr', group: 'pdf', icon: 'ocr', title: () => pt('ocrTitle'), desc: () => pt('ocrDesc'),
    words: 'ocr text recognition scan searchable read photo texterkennung durchsuchbar einscannen lesen foto abtippen',
    accepts: (id) => isPdf(id) || isImage(id), score: (s) => (only(s.pdf, s) ? 55 : only(s.image, s) ? 60 : 0),
    load: async () => (await import('./tools/pdf/ocr.ts')).mountOcr,
  },
  {
    id: 'password', group: 'pdf', icon: 'lock', title: () => pt('pwTitle'), desc: () => pt('pwDesc'),
    words: 'password protect encrypt lock unlock decrypt remove restrictions secure passwort schützen verschlüsseln sperren entsperren entfernen passwortschutz sicher',
    accepts: isPdf, score: forPdfs(52),
    load: async () => (await import('./tools/pdf/password.ts')).mountPassword,
  },
  {
    id: 'numbers', group: 'pdf', icon: 'numbers', title: () => pt('numbersTitle'), desc: () => pt('numbersDesc'),
    words: 'page numbers numbering pagination seitenzahlen nummerieren',
    accepts: isPdf, score: forPdfs(40),
    load: async () => (await import('./tools/pdf/numbers.ts')).mountNumbers,
  },
  {
    id: 'metadata', group: 'pdf', icon: 'info', title: () => pt('metaTitle'), desc: () => pt('metaDesc'),
    words: 'metadata title author properties remove metadaten titel autor eigenschaften entfernen',
    accepts: isPdf, score: forPdfs(30),
    load: async () => (await import('./tools/pdf/metadata.ts')).mountMetadata,
  },

  {
    id: 'convert', group: 'convert', icon: 'convert', title: () => st('convertTitle'), desc: () => st('convertDesc'),
    words: 'convert format batch change umwandeln konvertieren stapel jpg png webp avif gif tiff bmp ico svg heic docx word html markdown txt csv xlsx excel ods json xml yaml toml mp4 webm mov mkv avi mp3 wav ogg opus flac m4a aac',
    accepts: convertible, score: (s) => (only(s.pdf, s) ? 60 : only(s.image, s) ? 90 : 78),
    load: converter(),
  },
  {
    id: 'to-pdf', group: 'convert', icon: 'toPdf', title: () => st('toPdfTitle'), desc: () => st('toPdfDesc'),
    words: 'word docx html markdown text to pdf in pdf umwandeln dokument',
    accepts: TEXT, score: (s) => (only(s.text, s) ? 95 : 0),
    load: converter({ to: () => 'pdf' }),
  },
  {
    id: 'shrink-images', group: 'convert', icon: 'shrink', title: () => st('shrinkImagesTitle'), desc: () => st('shrinkImagesDesc'),
    words: 'compress smaller shrink resize reduce photo picture kleiner verkleinern komprimieren größe foto bild',
    accepts: isImage, score: (s) => (only(s.image, s) ? 80 : 0),
    load: converter({ to: (from) => (from === 'jpg' || from === 'heic' ? 'jpg' : 'webp'), options: { quality: 70 } }),
  },
  {
    id: 'to-excel', group: 'convert', icon: 'table', title: () => st('toExcelTitle'), desc: () => st('toExcelDesc'),
    words: 'excel xlsx csv json xml table spreadsheet tabelle',
    accepts: reaches('xlsx'), score: (s) => (only(s.data, s) && s.formats.every(reaches('xlsx')) ? 90 : 0),
    load: converter({ to: () => 'xlsx' }),
  },
  {
    id: 'to-csv', group: 'convert', icon: 'table', title: () => st('toCsvTitle'), desc: () => st('toCsvDesc'),
    words: 'csv excel xlsx table spreadsheet tabelle',
    accepts: reaches('csv'), score: (s) => (only(s.data, s) && s.formats.every(WORKBOOK) ? 92 : 0),
    load: converter({ to: () => 'csv' }),
  },
  {
    id: 'shrink-video', group: 'convert', icon: 'shrink', title: () => st('shrinkVideoTitle'), desc: () => st('shrinkVideoDesc'),
    words: 'compress smaller shrink reduce mp4 film kleiner verkleinern komprimieren größe',
    accepts: cat('video'), score: (s) => (only(s.video, s) ? 90 : 0),
    load: converter({ to: () => 'mp4', options: { videoQuality: 'low' } }),
  },
  {
    id: 'extract-audio', group: 'convert', icon: 'music', title: () => st('extractAudioTitle'), desc: () => st('extractAudioDesc'),
    words: 'extract audio sound mp3 from video ton tonspur musik aus video',
    accepts: cat('video'), score: (s) => (only(s.video, s) ? 85 : 0),
    load: converter({ to: () => 'mp3' }),
  },
  {
    id: 'to-mp3', group: 'convert', icon: 'music', title: () => st('toMp3Title'), desc: () => st('toMp3Desc'),
    words: 'mp3 audio music musik wav flac m4a',
    accepts: (id) => cat('audio')(id) && id !== 'mp3', score: (s) => (only(s.audio, s) && !s.formats.includes('mp3') ? 90 : 0),
    load: converter({ to: () => 'mp3' }),
  },

  {
    id: 'edit-image', group: 'edit', icon: 'edit', title: () => st('editImageTitle'), desc: () => st('editImageDesc'),
    words: 'crop rotate resize draw text annotate pixelate blur filter photo zuschneiden drehen zeichnen verpixeln foto',
    accepts: convertible, starts: isImage, score: (s) => (only(s.image, s) ? (s.total === 1 ? 95 : 62) : 0),
    load: converter({ to: (from) => from, edit: true }),
  },
  {
    id: 'photo-data', group: 'edit', icon: 'shield', title: () => st('photoDataTitle'), desc: () => st('photoDataDesc'),
    words: 'photo location gps exif metadata remove hidden privacy date camera foto aufnahmeort standort metadaten entfernen versteckt datenschutz',
    accepts: is('jpg', 'png', 'webp', 'heic', 'avif'),
    // Photos from cameras and phones are the ones that carry a location.
    score: (s) => (only(s.image, s) ? (isPhotos(s) ? 65 : 50) : 0),
    load: async () => (await import('./tools/photo-data.ts')).mountPhotoData,
  },
  {
    id: 'edit-audio', group: 'edit', icon: 'audio', title: () => st('editAudioTitle'), desc: () => st('editAudioDesc'),
    words: 'trim cut split fade volume speed silence schneiden kürzen lautstärke tempo stille',
    accepts: convertible, starts: cat('audio'), score: (s) => (only(s.audio, s) ? 95 : 0),
    load: converter({ to: (from) => from, edit: true }),
  },
  {
    id: 'edit-video', group: 'edit', icon: 'video', title: () => st('editVideoTitle'), desc: () => st('editVideoDesc'),
    words: 'trim cut crop rotate speed mute film schneiden kürzen zuschneiden drehen ton',
    accepts: convertible, starts: cat('video'), score: (s) => (only(s.video, s) ? 95 : 0),
    load: converter({ to: (from) => from, edit: true }),
  },
];

export const GROUPS: ToolDef['group'][] = ['pdf', 'convert', 'edit'];

/** Tools offered on the empty start page. */
export const POPULAR = ['merge', 'compress', 'redact', 'convert', 'edit-image'];

export const toolById = (id: string): ToolDef | undefined => TOOLS.find((x) => x.id === id);

export function selectionOf(formats: (string | undefined)[]): Selection {
  const s: Selection = { total: formats.length, pdf: 0, image: 0, text: 0, data: 0, audio: 0, video: 0, formats: [] };
  for (const id of formats) {
    const f = id ? byId.get(id) : undefined;
    if (!f) continue;
    s.formats.push(f.id);
    if (f.id === 'pdf') s.pdf++;
    else if (f.category === 'document') s.text++;
    else s[f.category]++;
  }
  return s;
}

export interface Suggestion {
  tool: ToolDef;
  /** How many of the selected files the tool would use. */
  uses: number;
}

const MAX_TOP = 5;

/** Splits the usable tools into a few good suggestions and the rest. */
export function suggest(formats: (string | undefined)[]): { top: Suggestion[]; more: Suggestion[] } {
  // Files nobody can use must not keep the others from getting suggestions.
  const known = formats.filter((f): f is string => !!f);
  const s = selectionOf(known);
  const usable = TOOLS.map((tool) => {
    const uses = known.filter((f) => tool.accepts(f) && (!tool.starts || tool.starts(f))).length;
    return { tool, uses, score: uses >= (tool.min ?? 1) ? tool.score(s) : -1 };
  })
    .filter((x) => x.score >= 0)
    .sort((a, b) => b.score - a.score);
  const top = usable.filter((x) => x.score > 0).slice(0, MAX_TOP);
  return { top, more: usable.filter((x) => !top.includes(x)) };
}

/** Tools whose title, description or search words contain all words of the query. */
export function searchTools(query: string): ToolDef[] {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const text = (x: ToolDef) => `${x.title()} ${x.desc()} ${x.words}`.toLowerCase();
  return TOOLS.filter((x) => terms.every((q) => text(x).includes(q)));
}
