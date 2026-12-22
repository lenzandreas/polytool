// Which format can be turned into which. Kept free of converter code so the
// start page can use it without loading any converter.

export const IMAGE_IN = ['png', 'jpg', 'webp', 'avif', 'gif', 'bmp', 'ico', 'tiff', 'svg', 'heic'];
export const IMAGE_OUT = ['png', 'jpg', 'webp', 'avif', 'gif', 'bmp', 'ico', 'tiff', 'pdf'];
export const TEXT_IN = ['docx', 'html', 'md', 'txt'];
export const TEXT_OUT = ['pdf', 'docx', 'html', 'md', 'txt'];
export const PDF_OUT = ['png', 'jpg', 'webp', 'txt'];
export const DATA_IN = ['csv', 'tsv', 'xlsx', 'xls', 'ods', 'json', 'xml', 'yaml', 'toml'];
export const DATA_OUT = ['csv', 'tsv', 'xlsx', 'ods', 'json', 'xml', 'yaml', 'toml', 'html', 'md'];
export const VIDEO_IN = ['mp4', 'webm', 'mov', 'mkv', 'avi', 'wmv', 'flv', 'mpeg', '3gp', 'ogv'];
export const VIDEO_OUT = ['mp4', 'webm', 'mov', 'mkv', 'avi', 'gif'];
export const AUDIO_IN = ['mp3', 'wav', 'ogg', 'opus', 'flac', 'm4a', 'aac', 'wma', 'aiff', 'amr'];
export const AUDIO_OUT = ['mp3', 'wav', 'ogg', 'opus', 'flac', 'm4a', 'aac'];

export const imageTargets = (from: string): string[] => (IMAGE_IN.includes(from) ? IMAGE_OUT : []);

export function documentTargets(from: string): string[] {
  if (from === 'pdf') return PDF_OUT;
  return TEXT_IN.includes(from) ? TEXT_OUT.filter((t) => t !== from) : [];
}

export const dataTargets = (from: string): string[] => (DATA_IN.includes(from) ? DATA_OUT.filter((t) => t !== from) : []);

export function mediaTargets(from: string): string[] {
  if (VIDEO_IN.includes(from)) return [...VIDEO_OUT, ...AUDIO_OUT];
  if (from === 'gif') return ['mp4', 'webm'];
  return AUDIO_IN.includes(from) ? AUDIO_OUT : [];
}

export function targetsFor(from: string): string[] {
  return [...new Set([imageTargets, documentTargets, dataTargets, mediaTargets].flatMap((f) => f(from)))];
}
