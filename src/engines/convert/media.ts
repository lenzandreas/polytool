import type { FFmpeg } from '@ffmpeg/ffmpeg';
import type { Converter, Options, Progress, OutFile } from '../types';
import type { AudioEdit, AudioPart, EditRecipe, Orientation, VideoEdit } from '../../editor/recipe';
import { audioParts } from '../../editor/recipe';
import { colorFilters } from '../../editor/color';
import { ConvertError } from '../types';
import { baseName, fmt } from '../formats';
import { AUDIO_OUT, VIDEO_IN, mediaTargets } from './targets.ts';


let ffmpegPromise: Promise<FFmpeg> | null = null;
let logTail: string[] = [];
let currentProgress: ((p: number) => void) | null = null;
let captured: string[] | null = null;

/** Called with (loadedBytes, totalBytes) while the engine downloads. */
export let onEngineDownload: ((loaded: number, total: number) => void) | null = null;
export const setEngineDownloadListener = (fn: typeof onEngineDownload) => (onEngineDownload = fn);

async function fetchToBlobUrl(url: string, mime: string, report?: (loaded: number, total: number) => void): Promise<string> {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new ConvertError(`Failed to load ${url}`);
  const total = Number(res.headers.get('content-length')) || 0;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    report?.(loaded, total);
  }
  return URL.createObjectURL(new Blob(parts as BlobPart[], { type: mime }));
}

export function loadFFmpeg(): Promise<FFmpeg> {
  if (!ffmpegPromise) {
    ffmpegPromise = (async () => {
      const [{ FFmpeg }, coreUrl, wasmUrl] = await Promise.all([
        import('@ffmpeg/ffmpeg'),
        import('@ffmpeg/core?url').then((m) => m.default),
        import('@ffmpeg/core/wasm?url').then((m) => m.default),
      ]);
      const ff = new FFmpeg();
      ff.on('log', ({ message }) => {
        if (captured && /Stream #|Duration:/.test(message)) captured.push(message);
        logTail.push(message);
        if (logTail.length > 40) logTail.shift();
      });
      ff.on('progress', ({ progress }) => {
        if (currentProgress && progress >= 0 && progress <= 1) currentProgress(progress);
      });
      // Loaded by address, not as a blob: the Content Security Policy only allows scripts from this server.
      const coreURL = new URL(coreUrl, location.href).href;
      const wasmURL = await fetchToBlobUrl(new URL(wasmUrl, location.href).href, 'application/wasm', (l, t) => onEngineDownload?.(l, t));
      await ff.load({ coreURL, wasmURL });
      return ff;
    })().catch((e) => {
      ffmpegPromise = null;
      throw e;
    });
  }
  return ffmpegPromise;
}

/** Accepts seconds ("75", "75.5") or clock time ("1:15", "00:01:15.5"). */
export function parseTime(s: string): number | null {
  const t = s.trim();
  if (!t) return null;
  if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(t)) return NaN;
  return t.split(':').reduce((acc, part) => acc * 60 + Number(part), 0);
}

function scaleFilter(o: Options, evenDims: boolean): string | null {
  const even = (expr: string) => (evenDims ? `trunc(${expr}/2)*2` : `trunc(${expr})`);
  if (o.resizeMode === 'percent' && o.percent > 0 && o.percent !== 100) {
    const p = o.percent / 100;
    return `scale=${even(`iw*${p}`)}:${even(`ih*${p}`)}`;
  }
  if (o.resizeMode === 'dims' && (o.width || o.height)) {
    const auto = evenDims ? -2 : -1;
    const w = o.width ? (evenDims ? Math.round(o.width / 2) * 2 : o.width) : auto;
    const h = o.height ? (evenDims ? Math.round(o.height / 2) * 2 : o.height) : auto;
    return `scale=${w}:${h}`;
  }
  return evenDims ? 'scale=trunc(iw/2)*2:trunc(ih/2)*2' : null;
}

const CRF = {
  x264: { high: 20, medium: 25, low: 31 },
  vpx: { high: 12, medium: 24, low: 36 },
  mpeg4: { high: 3, medium: 6, low: 11 },
};

function vorbisQuality(kbps: number): number {
  const nominal = [64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const q = nominal.findIndex((n) => n >= kbps);
  return q < 0 ? 9 : q;
}

function audioCodecArgs(to: string, ab: string): string[] {
  switch (to) {
    case 'mp3': return ['-c:a', 'libmp3lame', '-b:a', ab];
    case 'wav': return ['-c:a', 'pcm_s16le'];
    // Vorbis refuses bitrates that are too high for the sample rate (e.g. voice memos at 8 kHz),
    // so ask for the quality level that has this bitrate for ordinary stereo music.
    case 'ogg': return ['-c:a', 'libvorbis', '-q:a', String(vorbisQuality(parseInt(ab, 10)))];
    case 'opus': return ['-c:a', 'libopus', '-b:a', ab];
    case 'flac': return ['-c:a', 'flac'];
    case 'm4a': return ['-c:a', 'aac', '-b:a', ab];
    case 'aac': return ['-c:a', 'aac', '-b:a', ab, '-f', 'adts'];
  }
  return [];
}

/** atempo only accepts 0.5..2 per instance (older builds), so chain it. */
export function atempoChain(speed: number): string[] {
  const out: string[] = [];
  let s = speed;
  while (s > 2) (out.push('atempo=2'), (s /= 2));
  while (s < 0.5) (out.push('atempo=0.5'), (s /= 0.5));
  if (Math.abs(s - 1) > 1e-3) out.push(`atempo=${s.toFixed(4)}`);
  return out;
}

const num = (n: number) => String(Math.round(n * 1000) / 1000);

function fadeFilters(prefix: '' | 'a', fadeIn: number, fadeOut: number, outLen: number): string[] {
  const f: string[] = [];
  const fi = Math.min(fadeIn, outLen / 2);
  const fo = Math.min(fadeOut, outLen / 2);
  if (fi > 0) f.push(`${prefix}fade=t=in:st=0:d=${num(fi)}`);
  if (fo > 0) f.push(`${prefix}fade=t=out:st=${num(Math.max(0, outLen - fo))}:d=${num(fo)}`);
  return f;
}

function orientFilters(e: Orientation): string[] {
  const f: string[] = [];
  if (e.rotate === 90) f.push('transpose=clock');
  else if (e.rotate === 270) f.push('transpose=cclock');
  else if (e.rotate === 180) f.push('hflip', 'vflip');
  if (e.flipH) f.push('hflip');
  if (e.flipV) f.push('vflip');
  return f;
}

/** Arguments for one output part of an audio edit. */
function audioPartArgs(input: string, output: string, to: string, o: Options, e: AudioEdit, part: AudioPart, partNo: number, partCount: number, hasVideo: boolean): string[] {
  const args: string[] = [];
  const outLen = part.length / e.speed;
  const chain: string[] = [];
  if (e.volume) chain.push(`volume=${e.volume}dB`);
  chain.push(...atempoChain(e.speed));
  if (e.reverse) chain.push('areverse');
  if (e.normalize) chain.push('loudnorm=I=-16:TP=-1.5:LRA=11', 'aresample=48000');
  chain.push(...fadeFilters('a', e.fadeIn, e.fadeOut, outLen));

  if (part.segments.length === 1) {
    const [s, t] = part.segments[0];
    if (s > 0) args.push('-ss', num(s));
    args.push('-to', num(t), '-i', input);
    if (chain.length) args.push('-af', chain.join(','));
    args.push('-map', '0:a:0');
  } else {
    args.push('-i', input);
    const segs = part.segments.map(([s, t], i) => `[0:a:0]atrim=${num(s)}:${num(t)},asetpts=PTS-STARTPTS[s${i}]`);
    const labels = part.segments.map((_, i) => `[s${i}]`).join('');
    const graph = `${segs.join(';')};${labels}concat=n=${part.segments.length}:v=0:a=1[c];[c]${chain.length ? chain.join(',') : 'anull'}[out]`;
    args.push('-filter_complex', graph, '-map', '[out]');
  }
  if (hasVideo) args.push('-vn');
  args.push('-map_metadata', '0');
  if (partCount > 1) {
    args.push('-metadata', `track=${partNo}/${partCount}`);
    if (part.name) args.push('-metadata', `title=${part.name}`);
  }
  if (e.channels === 'mono') args.push('-ac', '1');
  if (e.channels === 'stereo') args.push('-ac', '2');
  args.push(...audioCodecArgs(to, `${o.audioBitrate}k`), '-y', output);
  return args;
}

function buildArgs(input: string, output: string, to: string, o: Options, hasVideoInput: boolean, edit?: VideoEdit): string[] {
  const args: string[] = [];
  let start: number | null;
  let end: number | null;
  if (edit) {
    start = edit.trimStart > 0.001 ? edit.trimStart : null;
    end = edit.trimEnd < edit.duration - 0.001 ? edit.trimEnd : null;
  } else {
    start = parseTime(o.trimStart);
    end = parseTime(o.trimEnd);
    if (Number.isNaN(start) || Number.isNaN(end)) throw new ConvertError('Invalid trim time. Use seconds (e.g. 75) or mm:ss / hh:mm:ss.');
    if (start !== null && end !== null && end <= start) throw new ConvertError('Trim end must be after trim start.');
  }
  if (start) args.push('-ss', num(start));
  if (end !== null) args.push('-to', num(end));
  args.push('-i', input);

  // Filters from the editor (video recipe).
  const vEdit: string[] = [];
  const aEdit: string[] = [];
  if (edit) {
    const outLen = (edit.trimEnd - edit.trimStart) / edit.speed;
    vEdit.push(...orientFilters(edit));
    if (edit.crop) {
      const ev = (n: number) => Math.max(2, Math.round(n / 2) * 2);
      const c = edit.crop;
      vEdit.push(`crop=${ev(c.w)}:${ev(c.h)}:${Math.round(c.x)}:${Math.round(c.y)}`);
    }
    vEdit.push(...colorFilters(edit.color));
    if (edit.speed !== 1) vEdit.push(`setpts=PTS/${edit.speed}`);
    vEdit.push(...fadeFilters('', edit.fadeIn, edit.fadeOut, outLen));
    if (edit.volume) aEdit.push(`volume=${edit.volume}dB`);
    aEdit.push(...atempoChain(edit.speed));
    aEdit.push(...fadeFilters('a', edit.fadeIn, edit.fadeOut, outLen));
  }
  const muted = !!edit?.mute;

  const ab = `${o.audioBitrate}k`;
  const isAudioOut = AUDIO_OUT.includes(to);

  if (isAudioOut) {
    if (muted) throw new ConvertError('The audio is muted in the editor, so there is nothing to extract.');
    args.push('-vn', '-map_metadata', '0');
    if (aEdit.length) args.push('-af', aEdit.join(','));
    args.push(...audioCodecArgs(to, ab));
  } else if (to === 'gif') {
    const fps = 12;
    let scale = scaleFilter(o, false);
    if (!scale) scale = "scale='min(480,iw)':-1";
    const pre = vEdit.length ? `${vEdit.join(',')},` : '';
    args.push(
      '-vf',
      `${pre}fps=${fps},${scale}:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer:bayer_scale=4`,
      '-loop', '0', '-an',
    );
  } else {
    if (!hasVideoInput) throw new ConvertError('Input has no video stream.');
    const q = o.videoQuality;
    switch (to) {
      case 'mp4':
      case 'mov':
      case 'mkv':
        args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(CRF.x264[q]), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', ab);
        if (to !== 'mkv') args.push('-movflags', '+faststart');
        break;
      case 'webm':
        args.push('-c:v', 'libvpx', '-pix_fmt', 'yuv420p', '-deadline', 'realtime', '-cpu-used', '8', '-crf', String(CRF.vpx[q]), '-b:v', '8M', '-c:a', 'libopus', '-b:a', ab);
        break;
      case 'avi':
        args.push('-c:v', 'mpeg4', '-q:v', String(CRF.mpeg4[q]), '-c:a', 'libmp3lame', '-b:a', ab);
        break;
    }
    const scale = scaleFilter(o, to !== 'avi' && to !== 'webm');
    const vf = [...vEdit, ...(scale ? [scale] : [])];
    if (vf.length) args.push('-vf', vf.join(','));
    if (muted) args.push('-an');
    else if (aEdit.length) args.push('-af', aEdit.join(','));
  }
  args.push('-y', output);
  return args;
}

export const mediaConverter: Converter = {
  targets: mediaTargets,
  async convert(file, from, to, o, progress: Progress, edit?: EditRecipe) {
    if (edit?.kind === 'image') throw new ConvertError('Image edits cannot be applied to a video. Convert to an image format, or reset the edits.');
    progress(0, 'engine');
    const ff = await loadFFmpeg();
    const name = file.name.split('.').pop()!.toLowerCase();
    const ext = fmt(from).ext.includes(name) ? name : fmt(from).ext[0];
    const input = `in.${ext}`;
    const hasVideo = from === 'gif' || VIDEO_IN.includes(from);
    logTail = [];
    await ff.writeFile(input, new Uint8Array(await file.arrayBuffer()));

    const run = async (args: string[], output: string, lo: number, hi: number): Promise<Uint8Array> => {
      currentProgress = (p) => progress(lo + p * (hi - lo));
      try {
        const code = await ff.exec(args);
        if (code !== 0) {
          const msg = logTail.filter((l) => /error|invalid|not|unsupported|failed/i.test(l)).slice(-3).join(' · ');
          throw new ConvertError(msg || `ffmpeg exited with code ${code}`);
        }
        const data = (await ff.readFile(output)) as Uint8Array;
        if (!data.length) throw new ConvertError('Conversion produced an empty file.');
        return data;
      } finally {
        currentProgress = null;
        await ff.deleteFile(output).catch(() => {});
      }
    };

    try {
      progress(0.01);
      const base = baseName(file.name);
      const mime = fmt(to).mime;
      if (edit?.kind === 'audio') {
        if (!AUDIO_OUT.includes(to)) throw new ConvertError('Audio edits need an audio target format.');
        const parts = audioParts(edit).filter((p) => !p.skip);
        if (!parts.length) throw new ConvertError('Nothing left to export: every part is cut or skipped.');
        const outs: OutFile[] = [];
        const used = new Set<string>();
        for (let i = 0; i < parts.length; i++) {
          const output = `out${i}.${to}`;
          const data = await run(audioPartArgs(input, output, to, o, edit, parts[i], i + 1, parts.length, hasVideo), output, i / parts.length, (i + 1) / parts.length);
          let stem = parts[i].name?.trim() ? safeName(parts[i].name!) : parts.length > 1 ? `${base} - ${String(i + 1).padStart(2, '0')}` : base;
          for (let n = 2; used.has(stem); n++) stem = `${parts[i].name ? safeName(parts[i].name!) : base} (${n})`;
          used.add(stem);
          outs.push({ name: `${stem}.${to}`, blob: new Blob([data as BlobPart], { type: mime }) });
        }
        return outs;
      }
      const output = `out.${to}`;
      const data = await run(buildArgs(input, output, to, o, hasVideo, edit?.kind === 'video' ? edit : undefined), output, 0, 1);
      return [{ name: `${base}.${to}`, blob: new Blob([data as BlobPart], { type: mime }) }];
    } finally {
      await ff.deleteFile(input).catch(() => {});
    }
  },
};

const safeName = (s: string) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim().slice(0, 120) || 'part';

/** Run ffmpeg directly (used by the editors to build previews of formats the browser cannot play). */
export async function ffmpegTranscode(file: File, from: string, args: string[], outName: string, onProgress?: (p: number) => void): Promise<Uint8Array> {
  return (await ffmpegTranscodeWithInfo(file, from, args, outName, onProgress)).data;
}

/** Like ffmpegTranscode, and also reports the input's video size from ffmpeg's stream info. */
export async function ffmpegTranscodeWithInfo(file: File, from: string, args: string[], outName: string, onProgress?: (p: number) => void) {
  const ff = await loadFFmpeg();
  const name = file.name.split('.').pop()!.toLowerCase();
  const input = `preview-in.${fmt(from).ext.includes(name) ? name : fmt(from).ext[0]}`;
  await ff.writeFile(input, new Uint8Array(await file.arrayBuffer()));
  currentProgress = onProgress ?? null;
  logTail = [];
  captured = [];
  try {
    const code = await ff.exec(['-i', input, ...args, '-y', outName]);
    if (code !== 0) throw new ConvertError(logTail.slice(-3).join(' · ') || `ffmpeg exited with code ${code}`);
    const data = (await ff.readFile(outName)) as Uint8Array;
    // First video stream of the input, e.g. "Stream #0:0: Video: h264 ..., yuv420p, 1920x1080 [SAR 1:1 DAR 16:9], ..."
    const line = captured.find((l) => /Stream #0:\d+.*Video:/.test(l));
    const m = line && /, (\d{2,5})x(\d{2,5})[\s,]/.exec(line);
    return { data, width: m ? Number(m[1]) : 0, height: m ? Number(m[2]) : 0 };
  } finally {
    currentProgress = null;
    captured = null;
    await ff.deleteFile(input).catch(() => {});
    await ff.deleteFile(outName).catch(() => {});
  }
}
