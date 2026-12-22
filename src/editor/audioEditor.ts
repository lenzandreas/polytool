import type { EditorHost } from './host';
import type { AudioEdit, AudioPart, Marker } from './recipe';
import { audioParts, clone, formatTime, isNoop, keptRanges, newAudioEdit } from './recipe';
import { et } from './strings';
import { baseName } from '../engines/formats';
import { ffmpegTranscode } from '../engines/convert/media';
import {
  History, MediaGain, checkbox, chips, dbToGain, el, icon, iconButton, loadingView, openShell, section, slider, tabs, textButton,
} from './ui';

interface Decoded {
  url: string;
  samples: Float32Array;
  rate: number;
  duration: number;
  /** min/max per block of BIN samples */
  mins: Float32Array;
  maxs: Float32Array;
  /** Scales quiet recordings up for display. */
  displayGain: number;
}

const BIN = 128;

function waitForMedia(m: HTMLMediaElement, timeout = 10_000): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      m.removeEventListener('loadedmetadata', onOk);
      m.removeEventListener('error', onErr);
      resolve(ok);
    };
    const onOk = () => done(true);
    const onErr = () => done(false);
    const timer = setTimeout(() => done(false), timeout);
    m.addEventListener('loadedmetadata', onOk);
    m.addEventListener('error', onErr);
  });
}

async function decodeAt(data: ArrayBuffer, rate: number): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(1, 1, rate);
  return ctx.decodeAudioData(data);
}

async function loadAudio(file: File, from: string, player: HTMLAudioElement, status: (s: string) => void): Promise<Decoded> {
  let url = URL.createObjectURL(file);
  player.src = url;
  let playable = await waitForMedia(player);
  let buffer: AudioBuffer | null = null;
  const estimate = playable && Number.isFinite(player.duration) ? player.duration : file.size / 16_000;
  const rate = estimate > 1200 ? 3000 : 8000;
  if (playable) {
    try {
      buffer = await decodeAt(await file.arrayBuffer(), rate);
    } catch {
      buffer = null;
    }
  }
  if (!playable || !buffer) {
    // The browser cannot handle this format: make an MP3 preview with ffmpeg.
    status(et('makingProxy', { p: 0 }));
    const data = await ffmpegTranscode(file, from, ['-vn', '-c:a', 'libmp3lame', '-b:a', '128k'], 'preview.mp3', (p) => status(et('makingProxy', { p: Math.round(p * 100) })));
    URL.revokeObjectURL(url);
    const blob = new Blob([data as BlobPart], { type: 'audio/mpeg' });
    url = URL.createObjectURL(blob);
    player.src = url;
    playable = await waitForMedia(player);
    buffer = await decodeAt(await blob.arrayBuffer(), rate);
  }
  status(et('analysing'));
  const n = buffer.length;
  const samples = new Float32Array(n);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < n; i++) samples[i] += ch[i] / buffer.numberOfChannels;
  }
  const bins = Math.ceil(n / BIN);
  const mins = new Float32Array(bins);
  const maxs = new Float32Array(bins);
  for (let b = 0; b < bins; b++) {
    let lo = 0;
    let hi = 0;
    const end = Math.min(n, (b + 1) * BIN);
    for (let i = b * BIN; i < end; i++) {
      const v = samples[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    mins[b] = lo;
    maxs[b] = hi;
  }
  let peak = 0;
  for (let b = 0; b < bins; b++) peak = Math.max(peak, -mins[b], maxs[b]);
  return { url, samples, rate, duration: n / rate, mins, maxs, displayGain: peak > 0 ? Math.min(8, 0.95 / peak) : 1 };
}

/** Silent stretches (seconds) inside [a, b]. */
function findSilences(d: Decoded, a: number, b: number, thresholdDb: number, minLen: number): [number, number][] {
  const win = Math.max(1, Math.round(d.rate * 0.02));
  const thr = Math.pow(10, thresholdDb / 20);
  const out: [number, number][] = [];
  let runStart = -1;
  const i0 = Math.floor(a * d.rate);
  const i1 = Math.min(d.samples.length, Math.floor(b * d.rate));
  for (let i = i0; i < i1; i += win) {
    let sum = 0;
    const end = Math.min(i1, i + win);
    for (let j = i; j < end; j++) sum += d.samples[j] * d.samples[j];
    const rms = Math.sqrt(sum / (end - i));
    if (rms < thr) {
      if (runStart < 0) runStart = i;
    } else if (runStart >= 0) {
      if ((i - runStart) / d.rate >= minLen) out.push([runStart / d.rate, i / d.rate]);
      runStart = -1;
    }
  }
  if (runStart >= 0 && (i1 - runStart) / d.rate >= minLen) out.push([runStart / d.rate, i1 / d.rate]);
  return out;
}

function mergeRanges(r: [number, number][]): [number, number][] {
  const s = r.map(([a, b]) => [Math.min(a, b), Math.max(a, b)] as [number, number]).sort((x, y) => x[0] - y[0]);
  const out: [number, number][] = [];
  for (const cur of s) {
    const last = out[out.length - 1];
    if (last && cur[0] <= last[1] + 0.001) last[1] = Math.max(last[1], cur[1]);
    else out.push([...cur]);
  }
  return out;
}

export async function openAudioEditor(host: EditorHost) {
  const player = new Audio();
  player.preload = 'auto';
  const gain = new MediaGain(player);
  let d: Decoded | null = null;
  let e: AudioEdit = newAudioEdit(0);
  let sel: [number, number] | null = null;
  let playhead = 0;
  let playUntil = 0;
  let playing = false;
  let v0 = 0;
  let v1 = 1;
  let raf = 0;
  let drawQueued = false;

  const restore = (s: AudioEdit) => {
    e = s;
    refresh();
  };
  let history = new History<AudioEdit>(e, restore, () => updateUndo());
  const commit = () => {
    history.commit(e);
    refresh();
  };

  const shell = openShell({
    title: et('editTitle', { name: host.file.name }),
    isDirty: () => history.dirty,
    onUndo: () => history.undo(),
    onRedo: () => history.redo(),
    onReset: () => {
      if (!d) return;
      e = newAudioEdit(d.duration);
      sel = null;
      commit();
    },
    onApply: () => {
      if (d) host.apply(isNoop(e) ? undefined : clone(e));
    },
    onClose: () => {
      stop();
      cancelAnimationFrame(raf);
      ro.disconnect();
      player.removeAttribute('src');
      player.load();
      gain.dispose();
      if (d) URL.revokeObjectURL(d.url);
    },
    onKey: (ev) => {
      if (!d) return;
      const k = ev.key.toLowerCase();
      if (ev.key === ' ') {
        ev.preventDefault();
        togglePlay();
      } else if (k === 's' || k === 'm') {
        ev.preventDefault();
        splitAt(playhead);
      } else if (ev.key === 'Delete' || ev.key === 'Backspace') {
        ev.preventDefault();
        cutSelection();
      } else if (ev.key === 'Home') {
        seek(e.trimStart);
      } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
        ev.preventDefault();
        seek(playhead + (ev.key === 'ArrowLeft' ? -1 : 1) * (ev.shiftKey ? 10 : 1));
      }
    },
  });
  shell.root.classList.add('ed-audio');
  const updateUndo = () => {
    shell.undoBtn.disabled = !history.canUndo;
    shell.redoBtn.disabled = !history.canRedo;
  };
  updateUndo();

  const loading = loadingView(shell.stage);
  const loadingText = loading.querySelector('span')!;
  try {
    d = await loadAudio(host.file, host.from, player, (s) => (loadingText.textContent = s));
  } catch (err) {
    loading.replaceChildren(el('span', { class: 'error' }, et('loadFailed', { msg: (err as Error).message })));
    return;
  }
  if (!shell.root.isConnected) return;
  loading.remove();
  const dec = d;
  // Reuse the previous edit unless the measured duration differs (different decoder).
  if (host.edit?.kind === 'audio' && Math.abs(host.edit.duration - dec.duration) < 1) {
    e = clone(host.edit);
    e.duration = dec.duration;
    e.trimEnd = Math.min(e.trimEnd, dec.duration);
  } else e = newAudioEdit(dec.duration);
  history = new History<AudioEdit>(e, restore, () => updateUndo());
  updateUndo();
  v1 = dec.duration;
  playhead = 0;

  /* ---------------------------------------------------------- stage */

  const timeNow = el('span', { class: 'ed-time-now' });
  const timeTotal = el('span', { class: 'ed-time-total' });
  const playBtn = iconButton('play', `${et('play')} (Space)`, () => togglePlay(), 'ed-play');
  const transport = el('div', { class: 'ed-toolbar' },
    iconButton('toStart', et('toStart'), () => seek(e.trimStart)),
    playBtn,
    iconButton('playSel', et('playSelection'), () => playSelection()),
    el('div', { class: 'ed-time' }, timeNow, el('span', { class: 'muted' }, ' / '), timeTotal),
    el('div', { class: 'ed-spacer' }),
    iconButton('zoomOut', et('zoomOut'), () => zoom(1.6)),
    iconButton('zoomIn', et('zoomIn'), () => zoom(1 / 1.6)),
    iconButton('fit', et('zoomFit'), () => ((v0 = 0), (v1 = dec.duration), draw())),
  );
  const wave = el('canvas', { class: 'ed-wave' });
  const scroll = el('input', { type: 'range', class: 'ed-scroll', min: '0', max: '1000', value: '0', 'aria-label': 'scroll' });
  const selInfo = el('span', { class: 'ed-selinfo muted small' });
  const btnTrim = textButton(et('trimToSel'), () => trimToSelection(), 'btn small', 'trim');
  const btnCut = textButton(et('cutSel'), () => cutSelection(), 'btn small', 'scissors');
  const btnSplitSel = textButton(et('splitSel'), () => splitSelection(), 'btn small', 'splitSel');
  const actions = el('div', { class: 'ed-toolbar wrap' },
    btnTrim, btnCut,
    textButton(et('splitHere'), () => splitAt(playhead), 'btn small', 'split'),
    btnSplitSel,
    textButton(et('openSplitter'), () => {
      t.select('parts');
      splitter.querySelector('input')?.focus();
    }, 'btn small', 'magic'),
    el('div', { class: 'ed-spacer' }),
    selInfo,
  );
  shell.stage.append(transport, el('div', { class: 'ed-wave-wrap' }, wave), scroll, actions,
    el('p', { class: 'hint' }, et('waveHint')), el('p', { class: 'hint' }, et('keysHint')));

  const ro = new ResizeObserver(() => draw());
  ro.observe(wave);

  /* ---------------------------------------------------------- drawing */

  const css = (name: string) => getComputedStyle(shell.root).getPropertyValue(name).trim();
  const RULER = 22;

  const timeAt = (x: number) => v0 + (x / wave.clientWidth) * (v1 - v0);
  const xAt = (tm: number) => ((tm - v0) / (v1 - v0)) * wave.clientWidth;

  function sortedMarks(): Marker[] {
    return e.markers.filter((m) => m.t > e.trimStart + 0.01 && m.t < e.trimEnd - 0.01).sort((a, b) => a.t - b.t);
  }

  function draw() {
    if (drawQueued) return;
    drawQueued = true;
    requestAnimationFrame(() => {
      drawQueued = false;
      paint();
    });
  }

  function paint() {
    const dpr = devicePixelRatio || 1;
    const W = wave.clientWidth;
    const H = wave.clientHeight;
    if (!W || !H) return;
    if (wave.width !== Math.round(W * dpr) || wave.height !== Math.round(H * dpr)) {
      wave.width = Math.round(W * dpr);
      wave.height = Math.round(H * dpr);
    }
    const x = wave.getContext('2d')!;
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    x.clearRect(0, 0, W, H);
    const accent = css('--c-audio') || '#e58a1c';
    const text = css('--muted') || '#888';
    const surface2 = css('--surface-2') || '#eee';
    const danger = css('--danger') || '#c33';
    const sel2 = css('--accent') || '#55f';

    // ruler
    x.fillStyle = surface2;
    x.fillRect(0, 0, W, RULER);
    const span = v1 - v0;
    const steps = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
    const step = steps.find((s) => (s / span) * W >= 70) ?? 3600;
    x.fillStyle = text;
    x.strokeStyle = text;
    x.font = '11px system-ui, sans-serif';
    x.textBaseline = 'middle';
    x.lineWidth = 1;
    for (let tm = Math.ceil(v0 / step) * step; tm <= v1; tm += step) {
      const px = Math.round(xAt(tm)) + 0.5;
      x.beginPath();
      x.moveTo(px, RULER - 6);
      x.lineTo(px, RULER);
      x.stroke();
      x.fillText(formatTime(tm, step < 1), px + 3, RULER / 2 - 1);
    }

    // waveform
    const mid = RULER + (H - RULER) / 2;
    const amp = ((H - RULER) / 2 - 4) * dec.displayGain;
    x.fillStyle = accent;
    const spp = (span * dec.rate) / W; // samples per css pixel
    for (let px = 0; px < W; px++) {
      const s0 = Math.floor((v0 + (px / W) * span) * dec.rate);
      const s1 = Math.max(s0 + 1, Math.floor((v0 + ((px + 1) / W) * span) * dec.rate));
      let lo = 0;
      let hi = 0;
      if (spp > BIN * 2) {
        for (let b = Math.floor(s0 / BIN); b < Math.min(dec.mins.length, Math.ceil(s1 / BIN)); b++) {
          if (dec.mins[b] < lo) lo = dec.mins[b];
          if (dec.maxs[b] > hi) hi = dec.maxs[b];
        }
      } else {
        for (let i = Math.max(0, s0); i < Math.min(dec.samples.length, s1); i++) {
          const v = dec.samples[i];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      const lim = (H - RULER) / 2 - 2;
      const y0 = mid - Math.min(lim, hi * amp);
      const y1 = mid - Math.max(-lim, lo * amp);
      x.fillRect(px, y0, 1, Math.max(1, y1 - y0));
    }
    // centre line
    x.fillStyle = text;
    x.globalAlpha = 0.25;
    x.fillRect(0, mid, W, 1);
    x.globalAlpha = 1;

    // trimmed-away regions
    const shade = (a: number, b: number, color: string, alpha: number) => {
      const xa = Math.max(0, xAt(a));
      const xb = Math.min(W, xAt(b));
      if (xb <= xa) return;
      x.globalAlpha = alpha;
      x.fillStyle = color;
      x.fillRect(xa, RULER, xb - xa, H - RULER);
      x.globalAlpha = 1;
    };
    const bg = css('--surface') || '#fff';
    shade(0, e.trimStart, bg, 0.78);
    shade(e.trimEnd, dec.duration, bg, 0.78);

    // cut regions: red hatching
    for (const [a, b] of e.cuts) {
      shade(a, b, bg, 0.7);
      const xa = Math.max(0, xAt(a));
      const xb = Math.min(W, xAt(b));
      if (xb <= xa) continue;
      x.save();
      x.beginPath();
      x.rect(xa, RULER, xb - xa, H - RULER);
      x.clip();
      x.strokeStyle = danger;
      x.globalAlpha = 0.55;
      x.lineWidth = 1.5;
      for (let k = xa - H; k < xb; k += 9) {
        x.beginPath();
        x.moveTo(k, H);
        x.lineTo(k + H, RULER);
        x.stroke();
      }
      x.restore();
      x.fillStyle = danger;
      x.fillRect(xa, RULER, 1.5, H - RULER);
      x.fillRect(xb - 1.5, RULER, 1.5, H - RULER);
    }

    // skipped parts
    const parts = audioParts(e);
    for (const p of parts) if (p.skip) shade(p.start, p.end, text, 0.18);

    // trim handles
    x.fillStyle = css('--text') || '#111';
    for (const tm of [e.trimStart, e.trimEnd]) {
      const px = xAt(tm);
      if (px < -10 || px > W + 10) continue;
      x.fillRect(px - 1.5, RULER, 3, H - RULER);
      x.beginPath();
      const dir = tm === e.trimStart ? 1 : -1;
      x.moveTo(px, RULER);
      x.lineTo(px + dir * 10, RULER);
      x.lineTo(px, RULER + 12);
      x.closePath();
      x.fill();
    }

    // markers + part numbers
    const marks = sortedMarks();
    x.font = '600 11px system-ui, sans-serif';
    const bounds = [e.trimStart, ...marks.map((m) => m.t), e.trimEnd];
    for (let i = 0; i < bounds.length - 1; i++) {
      const xa = Math.max(0, xAt(bounds[i]));
      const xb = Math.min(W, xAt(bounds[i + 1]));
      if (xb - xa < 18 || bounds.length < 3) continue;
      x.fillStyle = sel2;
      x.globalAlpha = 0.9;
      const label = String(i + 1);
      x.beginPath();
      x.roundRect(xa + 4, RULER + 4, x.measureText(label).width + 10, 16, 4);
      x.fill();
      x.globalAlpha = 1;
      x.fillStyle = '#fff';
      x.fillText(label, xa + 9, RULER + 12);
    }
    x.strokeStyle = sel2;
    x.lineWidth = 2;
    for (const m of marks) {
      const px = xAt(m.t);
      if (px < -5 || px > W + 5) continue;
      x.setLineDash([5, 3]);
      x.beginPath();
      x.moveTo(px, RULER);
      x.lineTo(px, H);
      x.stroke();
      x.setLineDash([]);
      x.fillStyle = sel2;
      x.beginPath();
      x.moveTo(px - 5, 0);
      x.lineTo(px + 5, 0);
      x.lineTo(px + 5, RULER - 8);
      x.lineTo(px, RULER - 2);
      x.lineTo(px - 5, RULER - 8);
      x.closePath();
      x.fill();
    }

    // selection
    if (sel) {
      const xa = xAt(Math.min(...sel));
      const xb = xAt(Math.max(...sel));
      x.fillStyle = sel2;
      x.globalAlpha = 0.18;
      x.fillRect(xa, RULER, xb - xa, H - RULER);
      x.globalAlpha = 0.9;
      x.fillRect(xa, RULER, 1, H - RULER);
      x.fillRect(xb - 1, RULER, 1, H - RULER);
      x.globalAlpha = 1;
    }

    // playhead
    const ph = xAt(playhead);
    if (ph >= 0 && ph <= W) {
      x.fillStyle = css('--text') || '#000';
      x.fillRect(ph - 0.75, 0, 1.5, H);
      x.beginPath();
      x.arc(ph, 3, 4, 0, Math.PI * 2);
      x.fill();
    }

    // scrollbar
    const zoomed = span < dec.duration - 0.001;
    scroll.hidden = !zoomed;
    if (zoomed) scroll.value = String(Math.round((v0 / Math.max(0.001, dec.duration - span)) * 1000));
    timeNow.textContent = formatTime(playhead);
  }

  /* ---------------------------------------------------------- view */

  const clampView = () => {
    const span = Math.min(dec.duration, Math.max(0.05, v1 - v0));
    v0 = Math.max(0, Math.min(dec.duration - span, v0));
    v1 = v0 + span;
  };
  function zoom(factor: number, around = (v0 + v1) / 2) {
    const span = Math.min(dec.duration, Math.max(0.05, (v1 - v0) * factor));
    const ratio = (around - v0) / (v1 - v0);
    v0 = around - ratio * span;
    v1 = v0 + span;
    clampView();
    draw();
  }
  scroll.addEventListener('input', () => {
    const span = v1 - v0;
    v0 = (Number(scroll.value) / 1000) * (dec.duration - span);
    v1 = v0 + span;
    draw();
  });
  wave.addEventListener('wheel', (ev) => {
    ev.preventDefault();
    const r = wave.getBoundingClientRect();
    if (ev.ctrlKey || ev.metaKey) {
      zoom(Math.exp(ev.deltaY * 0.0025), timeAt(ev.clientX - r.left));
    } else {
      const delta = Math.abs(ev.deltaX) > Math.abs(ev.deltaY) ? ev.deltaX : ev.deltaY;
      const shift = (delta / wave.clientWidth) * (v1 - v0);
      v0 += shift;
      v1 += shift;
      clampView();
      draw();
    }
  }, { passive: false });

  /* ---------------------------------------------------------- pointer */

  type Drag = { kind: 'select'; start: number; x0: number; moved: boolean } | { kind: 'trimStart' | 'trimEnd' } | { kind: 'marker'; m: Marker };
  let drag: Drag | null = null;

  function hit(px: number, py: number): Drag | null {
    const tol = 7;
    if (Math.abs(px - xAt(e.trimStart)) <= tol) return { kind: 'trimStart' };
    if (Math.abs(px - xAt(e.trimEnd)) <= tol) return { kind: 'trimEnd' };
    const marks = sortedMarks();
    for (const m of marks) if (Math.abs(px - xAt(m.t)) <= (py < RULER ? 9 : 5)) return { kind: 'marker', m };
    return null;
  }

  wave.addEventListener('pointermove', (ev) => {
    const r = wave.getBoundingClientRect();
    const px = ev.clientX - r.left;
    if (!drag) {
      const h = hit(px, ev.clientY - r.top);
      wave.style.cursor = h ? 'ew-resize' : 'text';
      return;
    }
    const tm = Math.max(0, Math.min(dec.duration, timeAt(px)));
    if (drag.kind === 'select') {
      if (Math.abs(px - drag.x0) > 3) drag.moved = true;
      if (drag.moved) sel = [Math.min(drag.start, tm), Math.max(drag.start, tm)];
    } else if (drag.kind === 'trimStart') e.trimStart = Math.min(tm, e.trimEnd - 0.05);
    else if (drag.kind === 'trimEnd') e.trimEnd = Math.max(tm, e.trimStart + 0.05);
    else if (drag.kind === 'marker') drag.m.t = tm;
    // Auto-scroll at the edges.
    if (px < 0 || px > wave.clientWidth) {
      const shift = (px < 0 ? -1 : 1) * (v1 - v0) * 0.02;
      v0 += shift;
      v1 += shift;
      clampView();
    }
    updateSelInfo();
    draw();
  });
  wave.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    const r = wave.getBoundingClientRect();
    const px = ev.clientX - r.left;
    wave.setPointerCapture(ev.pointerId);
    drag = hit(px, ev.clientY - r.top) ?? { kind: 'select', start: timeAt(px), x0: px, moved: false };
  });
  const endDrag = () => {
    if (!drag) return;
    const dr = drag;
    drag = null;
    if (dr.kind === 'select') {
      if (!dr.moved) {
        sel = null;
        seek(dr.start);
      } else if (sel && sel[1] - sel[0] < 0.01) sel = null;
      else if (sel && !playing) {
        playhead = sel[0];
      }
      updateSelInfo();
      draw();
      return;
    }
    commit();
  };
  wave.addEventListener('pointerup', endDrag);
  wave.addEventListener('pointercancel', endDrag);
  wave.addEventListener('dblclick', (ev) => {
    const r = wave.getBoundingClientRect();
    const px = ev.clientX - r.left;
    const h = hit(px, ev.clientY - r.top);
    if (h?.kind === 'marker') {
      e.markers = e.markers.filter((m) => m !== h.m);
      commit();
      return;
    }
    const tm = timeAt(px);
    const idx = e.cuts.findIndex(([a, b]) => tm >= a && tm <= b);
    if (idx >= 0) {
      e.cuts.splice(idx, 1);
      sel = null;
      commit();
    }
  });
  wave.addEventListener('contextmenu', (ev) => {
    const r = wave.getBoundingClientRect();
    const h = hit(ev.clientX - r.left, ev.clientY - r.top);
    if (h?.kind === 'marker') {
      ev.preventDefault();
      e.markers = e.markers.filter((m) => m !== h.m);
      commit();
    }
  });

  /* ---------------------------------------------------------- commands */

  function trimToSelection() {
    if (!sel) return;
    e.trimStart = Math.max(0, sel[0]);
    e.trimEnd = Math.min(dec.duration, sel[1]);
    sel = null;
    playhead = e.trimStart;
    commit();
  }
  function cutSelection() {
    if (!sel) return;
    e.cuts = mergeRanges([...e.cuts, [sel[0], sel[1]]]);
    if (playhead >= sel[0] && playhead <= sel[1]) playhead = sel[1];
    sel = null;
    commit();
  }
  function addMarker(tm: number): boolean {
    if (tm <= e.trimStart + 0.02 || tm >= e.trimEnd - 0.02) return false;
    if (e.markers.some((m) => Math.abs(m.t - tm) < 0.05)) return false;
    e.markers.push({ t: tm });
    return true;
  }
  function splitAt(tm: number) {
    if (addMarker(tm)) commit();
  }
  function splitSelection() {
    if (!sel) return;
    const a = addMarker(sel[0]);
    const b = addMarker(sel[1]);
    sel = null;
    if (a || b) commit();
  }

  /* ---------------------------------------------------------- playback */

  function seek(tm: number) {
    playhead = Math.max(0, Math.min(dec.duration, tm));
    if (playing) player.currentTime = playhead;
    draw();
  }

  const nextKept = (tm: number): number | null => {
    const kept = keptRanges(e.trimStart, e.trimEnd, e.cuts);
    for (const [a, b] of kept) {
      if (tm < a) return a;
      if (tm < b - 0.01) return tm;
    }
    return null;
  };

  function fadeGain(tm: number): number {
    if (!e.fadeIn && !e.fadeOut) return 1;
    const part = audioParts(e).find((p) => tm >= p.start && tm <= p.end);
    if (!part) return 1;
    let pos = 0;
    for (const [a, b] of part.segments) {
      if (tm >= b) pos += b - a;
      else if (tm > a) pos += tm - a;
    }
    const fi = e.fadeIn * e.speed;
    const fo = e.fadeOut * e.speed;
    let g = 1;
    if (fi > 0) g = Math.min(g, pos / fi);
    if (fo > 0) g = Math.min(g, (part.length - pos) / fo);
    return Math.max(0, Math.min(1, g));
  }

  function play(from: number, until: number) {
    const start = nextKept(from);
    if (start === null) return;
    gain.ensure();
    playUntil = until;
    playhead = start;
    player.currentTime = start;
    player.playbackRate = e.speed;
    (player as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = true;
    gain.set(dbToGain(e.volume) * fadeGain(start));
    void player.play().then(() => {
      playing = true;
      playBtn.replaceChildren(icon('pause'));
      tick();
    }).catch(() => {});
  }
  function stop() {
    playing = false;
    player.pause();
    playBtn.replaceChildren(icon('play'));
  }
  function togglePlay() {
    if (playing) {
      stop();
      return;
    }
    const from = playhead >= e.trimEnd - 0.02 ? e.trimStart : playhead;
    play(from, e.trimEnd);
  }
  function playSelection() {
    if (sel) play(sel[0], sel[1]);
  }
  function playPart(p: AudioPart) {
    play(p.start, p.end);
  }
  function tick() {
    if (!playing) return;
    let tm = player.currentTime;
    const next = nextKept(tm);
    if (next === null || tm >= playUntil) {
      stop();
      playhead = Math.min(playUntil, e.trimEnd);
      draw();
      return;
    }
    if (next > tm + 0.01) {
      player.currentTime = next;
      tm = next;
    }
    playhead = tm;
    gain.set(dbToGain(e.volume) * fadeGain(tm));
    // Follow the playhead when zoomed in.
    if (playhead > v1 || playhead < v0) {
      const span = v1 - v0;
      v0 = playhead - span * 0.1;
      v1 = v0 + span;
      clampView();
    }
    draw();
    raf = requestAnimationFrame(tick);
  }
  player.addEventListener('ended', () => {
    stop();
    draw();
  });

  /* ---------------------------------------------------------- side: parts */

  const partsList = el('ol', { class: 'ed-parts' });
  const thr = el('input', { type: 'number', value: '-40', min: '-80', max: '-10', step: '1' });
  const minSil = el('input', { type: 'number', value: '1.5', min: '0.1', max: '30', step: '0.1' });
  const cutSil = checkbox('cutSilences', () => cutSilOn, (v) => (cutSilOn = v));
  let cutSilOn = false;
  const everyN = el('input', { type: 'number', value: '60', min: '1', step: '1' });
  const nParts = el('input', { type: 'number', value: '2', min: '2', max: '200', step: '1' });
  const status = el('p', { class: 'hint ed-status', role: 'status' });

  const splitter = el('div', { class: 'ed-splitter' },
    el('div', { class: 'ed-subhead' }, et('bySilence')),
    el('div', { class: 'ed-fields' },
      el('label', {}, el('span', {}, et('silenceThreshold')), el('span', { class: 'ed-unit' }, thr, 'dB')),
      el('label', {}, el('span', {}, et('silenceMin')), el('span', { class: 'ed-unit' }, minSil, 's'))),
    cutSil.root,
    textButton(et('run'), () => {
      const runs = findSilences(dec, e.trimStart, e.trimEnd, Number(thr.value) || -40, Number(minSil.value) || 1)
        .filter(([a, b]) => a > e.trimStart + 0.05 && b < e.trimEnd - 0.05);
      let n = 0;
      for (const [a, b] of runs) if (addMarker((a + b) / 2)) n++;
      if (cutSilOn) e.cuts = mergeRanges([...e.cuts, ...runs.map(([a, b]) => [a + Math.min(0.15, (b - a) / 4), b - Math.min(0.15, (b - a) / 4)] as [number, number])]);
      status.textContent = n || (cutSilOn && runs.length) ? et('foundSplits', { n }) : et('noSilence');
      commit();
    }, 'btn small'),
    el('div', { class: 'ed-subhead' }, et('everyN')),
    el('div', { class: 'ed-fields' },
      el('label', {}, el('span', { class: 'ed-unit' }, everyN, et('seconds'))),
      textButton(et('run'), () => {
        const step = Number(everyN.value);
        if (!(step > 0)) return;
        let n = 0;
        for (let tm = e.trimStart + step; tm < e.trimEnd - 0.05 && n < 1000; tm += step) if (addMarker(tm)) n++;
        status.textContent = et('foundSplits', { n });
        commit();
      }, 'btn small')),
    el('div', { class: 'ed-subhead' }, et('equalParts')),
    el('div', { class: 'ed-fields' },
      el('label', {}, el('span', { class: 'ed-unit' }, nParts, et('partsCount'))),
      textButton(et('run'), () => {
        const k = Math.round(Number(nParts.value));
        if (!(k >= 2)) return;
        e.markers = [];
        const len = e.trimEnd - e.trimStart;
        for (let i = 1; i < k; i++) addMarker(e.trimStart + (len * i) / k);
        status.textContent = et('foundSplits', { n: k - 1 });
        commit();
      }, 'btn small')),
    status,
  );

  const partsPanel = el('div', {},
    section('partsTitle', el('p', { class: 'hint' }, et('partsHint')), partsList,
      el('div', { class: 'ed-row' },
        textButton(et('clearMarkers'), () => {
          if (!e.markers.length) return;
          e.markers = [];
          e.firstPart = {};
          commit();
        }, 'btn small ghost', 'trash'),
        textButton(et('restoreCuts'), () => {
          if (!e.cuts.length) return;
          e.cuts = [];
          commit();
        }, 'btn small ghost', 'undo'))),
    section('autoSplit', splitter),
  );

  function metaFor(index: number): { name?: string; skip?: boolean } {
    return index === 0 ? e.firstPart : sortedMarks()[index - 1];
  }

  let partsKey = '';
  function renderParts() {
    const parts = audioParts(e);
    const key = JSON.stringify([parts.map((p) => [p.index, p.start, p.end, p.length, p.skip, p.name]), shell.root.ownerDocument.documentElement.lang]);
    if (key === partsKey) return;
    partsKey = key;
    const base = baseName(host.file.name);
    const focused = document.activeElement as HTMLElement | null;
    const focusIdx = focused?.dataset.part;
    partsList.replaceChildren(...parts.map((p, i) => {
      const meta = metaFor(p.index);
      const inc = el('input', { type: 'checkbox', title: et('include'), 'aria-label': et('include') });
      inc.checked = !p.skip;
      inc.addEventListener('change', () => {
        meta.skip = !inc.checked;
        commit();
      });
      const name = el('input', { type: 'text', placeholder: parts.length > 1 ? `${base} - ${String(i + 1).padStart(2, '0')}` : base, 'data-part': String(p.index) });
      name.value = meta.name ?? '';
      name.addEventListener('change', () => {
        meta.name = name.value.trim() || undefined;
        commit();
      });
      const playB = iconButton('play', et('playPart'), () => playPart(p), 'small');
      const li = el('li', { class: p.skip ? 'skipped' : '' },
        inc,
        el('div', { class: 'ed-part-main' },
          name,
          el('div', { class: 'muted small' }, `${formatTime(p.start)} – ${formatTime(p.end)} · ${formatTime(p.length / e.speed)}`)),
        playB,
      );
      return li;
    }));
    if (focusIdx) partsList.querySelector<HTMLInputElement>(`[data-part="${focusIdx}"]`)?.focus();
  }

  /* ---------------------------------------------------------- side: effects */

  const sFadeIn = slider({ label: 'fadeIn', min: 0, max: 10, step: 0.1, value: () => e.fadeIn, format: (v) => `${v.toFixed(1)} s`,
    input: (v) => (e.fadeIn = v), change: (v) => ((e.fadeIn = v), commit()) });
  const sFadeOut = slider({ label: 'fadeOut', min: 0, max: 10, step: 0.1, value: () => e.fadeOut, format: (v) => `${v.toFixed(1)} s`,
    input: (v) => (e.fadeOut = v), change: (v) => ((e.fadeOut = v), commit()) });
  const sVol = slider({ label: 'volume', min: -24, max: 24, step: 0.5, value: () => e.volume, format: (v) => `${v > 0 ? '+' : ''}${v} dB`,
    input: (v) => ((e.volume = v), playing && gain.set(dbToGain(v))), change: (v) => ((e.volume = v), commit()) });
  const sSpeed = slider({ label: 'speed', min: 0.5, max: 2, step: 0.05, value: () => e.speed, format: (v) => `${v.toFixed(2)}×`, reset: 1,
    input: (v) => ((e.speed = v), (player.playbackRate = v)), change: (v) => ((e.speed = v), commit()) });
  const cNorm = checkbox('normalize', () => e.normalize, (v) => ((e.normalize = v), commit()));
  const cRev = checkbox('reverse', () => e.reverse, (v) => ((e.reverse = v), commit()));
  const chChips = chips<AudioEdit['channels']>([
    { value: 'keep', label: et('chKeep') }, { value: 'mono', label: et('chMono') }, { value: 'stereo', label: et('chStereo') },
  ], () => e.channels, (v) => ((e.channels = v), commit()));
  const fadeNote = el('p', { class: 'hint' }, et('fadesPerPart'));
  const effectsPanel = el('div', {},
    section(null, sFadeIn.root, sFadeOut.root, fadeNote),
    section(null, sVol.root, cNorm.root),
    section(null, sSpeed.root, cRev.root, el('p', { class: 'hint' }, et('reversePreviewNote'))),
    section('channels', chChips.root),
    el('p', { class: 'hint' }, et('sliderHint')),
  );

  const t = tabs([
    { id: 'parts', label: 'tabParts', panel: partsPanel },
    { id: 'effects', label: 'tabEffects', panel: effectsPanel },
  ], () => {});
  shell.side.append(t.bar, t.panels);
  t.select('parts');

  /* ---------------------------------------------------------- refresh */

  function updateSelInfo() {
    const has = !!sel;
    btnTrim.disabled = btnCut.disabled = btnSplitSel.disabled = !has;
    selInfo.textContent = sel ? `${et('selection')}: ${formatTime(sel[0])} – ${formatTime(sel[1])} (${formatTime(sel[1] - sel[0])})` : '';
  }

  function refresh() {
    [sFadeIn, sFadeOut, sVol, sSpeed].forEach((s) => s.sync());
    [cNorm, cRev, chChips].forEach((c) => c.sync());
    player.playbackRate = e.speed;
    const parts = audioParts(e);
    const exported = parts.filter((p) => !p.skip);
    const total = exported.reduce((s, p) => s + p.length, 0) / e.speed;
    timeTotal.textContent = formatTime(dec.duration);
    shell.footInfo.textContent = `${et('total')}: ${exported.length === 1 ? formatTime(total) : `${exported.length} × · ${formatTime(total)}`}`;
    fadeNote.hidden = parts.length < 2;
    renderParts();
    updateSelInfo();
    draw();
  }
  refresh();
}
