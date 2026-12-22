// Works out what a file is by looking at its content first and its name second,
// so a renamed or extension-less file is still offered the right tools.

/** Formats that always start with a signature `sniff` knows. */
const HAS_SIGNATURE = new Set(['png', 'jpg', 'gif', 'webp', 'pdf', 'docx', 'xlsx', 'ods', 'heic', 'avif', 'flac', 'mkv', 'webm']);

const HEAD = 64 * 1024;
const TAIL = 64 * 1024;

const latin1 = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
};

/**
 * Format id for the given first (and, for ZIP containers, last) bytes, or
 * undefined if the content does not say. `hint` is the format the file name
 * suggests; it settles cases the bytes alone leave open.
 */
export function sniff(head: Uint8Array, tail: Uint8Array = new Uint8Array(), hint?: string): string | undefined {
  const s = latin1(head.subarray(0, 4096));
  const at = (i: number, sig: string) => s.startsWith(sig, i);
  const among = (ids: string[], fallback: string) => (hint && ids.includes(hint) ? hint : fallback);

  // Images
  if (at(0, '\x89PNG\r\n\x1a\n')) return 'png';
  if (at(0, '\xff\xd8\xff')) return 'jpg';
  if (at(0, 'GIF87a') || at(0, 'GIF89a')) return 'gif';
  if (at(0, 'II*\0') || at(0, 'MM\0*')) return 'tiff';
  if (at(0, 'BM') && head.length > 26 && s.slice(6, 10) === '\0\0\0\0') return 'bmp';
  if ((at(0, '\0\0\x01\0') || at(0, '\0\0\x02\0')) && head[4] > 0 && head[5] === 0) return 'ico';

  // PDF: some writers put a few bytes before the header.
  if (s.slice(0, 1024).includes('%PDF-')) return 'pdf';

  // RIFF, Ogg and other media containers
  if (at(0, 'RIFF') || at(0, 'RF64')) {
    if (at(8, 'WEBP')) return 'webp';
    if (at(8, 'WAVE')) return 'wav';
    if (at(8, 'AVI ')) return 'avi';
  }
  if (at(0, 'OggS')) {
    if (s.includes('theora')) return 'ogv';
    if (s.includes('OpusHead')) return 'opus';
    return among(['ogg', 'ogv'], 'ogg');
  }
  if (at(0, 'fLaC')) return 'flac';
  if (at(0, 'FORM') && (at(8, 'AIFF') || at(8, 'AIFC'))) return 'aiff';
  if (at(0, '#!AMR')) return 'amr';
  if (at(0, 'FLV\x01')) return 'flv';
  if (at(0, '\x30\x26\xb2\x75\x8e\x66\xcf\x11')) return among(['wmv', 'wma'], 'wmv');
  if (at(0, '\x1a\x45\xdf\xa3')) return s.includes('webm') ? 'webm' : 'mkv';
  if (at(0, '\0\0\x01\xba') || at(0, '\0\0\x01\xb3')) return 'mpeg';
  if (head[0] === 0x47 && head[188] === 0x47 && head[376] === 0x47) return 'mpeg';
  if (at(0, 'ID3')) return among(['mp3', 'aac', 'flac', 'aiff'], 'mp3');
  if (head[0] === 0xff && (head[1] & 0xf6) === 0xf0) return 'aac';
  if (head[0] === 0xff && (head[1] & 0xe6) === 0xe2) return 'mp3'; // MPEG layer III frame

  // ISO media: MP4 and relatives
  if (at(4, 'ftyp')) {
    const size = Math.min(((head[0] << 24) | (head[1] << 16) | (head[2] << 8) | head[3]) >>> 0, 256);
    const brands = s.slice(8, Math.max(size, 12));
    if (/avi[fs]/.test(brands)) return 'avif';
    if (/hei[cxms]|hev[cxms]|mif1|msf1/.test(brands)) return 'heic';
    if (/^qt {2}/.test(brands)) return 'mov';
    if (/^M4[AB] /.test(brands)) return 'm4a';
    if (/^3g[p2]/.test(brands)) return '3gp';
    return among(['mp4', 'm4a', 'mov', '3gp'], 'mp4');
  }
  if (at(4, 'moov') || at(4, 'mdat') || at(4, 'wide')) return among(['mov', 'mp4'], 'mov');

  // Office files
  if (at(0, 'PK\x03\x04')) {
    const all = latin1(head) + latin1(tail);
    if (all.includes('mimetypeapplication/vnd.oasis.opendocument.spreadsheet')) return 'ods';
    if (all.includes('word/document')) return 'docx';
    if (all.includes('xl/workbook')) return 'xlsx';
    return undefined;
  }
  if (at(0, '\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1')) return hint === 'xls' ? 'xls' : undefined;

  return undefined;
}

/** Best guess for text without a helpful file name. */
export function sniffText(head: Uint8Array): string | undefined {
  // Text has no NUL bytes; anything else is an unknown binary format.
  if (!head.length || head.subarray(0, 4096).includes(0)) return undefined;
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(head, { stream: true });
  } catch {
    return undefined;
  }
  const s = text.replace(/^\uFEFF/, '').trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(s)) return 'svg';
  if (/^<(!doctype html|html|head|body)[\s>]/i.test(s)) return 'html';
  if (/^<\?xml\s/i.test(s)) return 'xml';
  if (/^[[{]\s*(["{[\]}]|-?\d|true|false|null)/.test(s)) return 'json';
  return 'txt';
}

/** Combines content and name: content wins unless only the name can tell. */
export function decide(head: Uint8Array, tail: Uint8Array, hint: string | undefined): string | undefined {
  const byContent = sniff(head, tail, hint);
  if (byContent) return byContent;
  const text = sniffText(head);
  // Named like a picture or PDF but really plain text: trust the content.
  if (hint && HAS_SIGNATURE.has(hint)) return text ?? hint;
  return hint ?? text;
}

export async function readEnds(file: Blob): Promise<[Uint8Array, Uint8Array]> {
  const head = new Uint8Array(await file.slice(0, HEAD).arrayBuffer());
  const tail = file.size > HEAD ? new Uint8Array(await file.slice(Math.max(HEAD, file.size - TAIL)).arrayBuffer()) : new Uint8Array();
  return [head, tail];
}
