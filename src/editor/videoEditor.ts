import type { EditorHost } from './host';
import type { VideoEdit } from './recipe';
import { clone, colorIsNeutral, formatTime, isNoop, newVideoEdit } from './recipe';
import { PRESETS, applyColor } from './color';
import { canvas, cropCanvas, fitCanvas, orientedSize } from './imageOps';
import { et, type EKey } from './strings';
import { baseName } from '../engines/formats';
import { ffmpegTranscodeWithInfo } from '../engines/convert/media';
import {
  ASPECTS, CropBox, History, MediaGain, aspectValue, checkbox, chips, dbToGain, el, flipRectH, flipRectV, icon, iconButton,
  loadingView, openShell, parseClock, rotateRectCW, section, slider, tabs, textButton, type Aspect,
} from './ui';

function waitForMedia(m: HTMLVideoElement, timeout = 12_000): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      m.removeEventListener('loadeddata', onOk);
      m.removeEventListener('error', onErr);
      resolve(ok);
    };
    const onOk = () => done(m.videoWidth > 0);
    const onErr = () => done(false);
    const timer = setTimeout(() => done(false), timeout);
    m.addEventListener('loadeddata', onOk);
    m.addEventListener('error', onErr);
  });
}

const seekTo = (v: HTMLVideoElement, tm: number) =>
  new Promise<void>((resolve) => {
    const done = () => {
      v.removeEventListener('seeked', done);
      resolve();
    };
    v.addEventListener('seeked', done);
    v.currentTime = tm;
    setTimeout(done, 3000);
  });

const FRAME = 1 / 30;
const PREVIEW_MAX = 960;

export async function openVideoEditor(host: EditorHost) {
  const video = el('video', { class: 'ed-video', playsinline: '', preload: 'auto' }) as HTMLVideoElement;
  video.muted = false;
  const gain = new MediaGain(video);
  let url = URL.createObjectURL(host.file);
  let e!: VideoEdit;
  let tab = 'trim';
  let aspect: Aspect = 'free';
  let playing = false;
  let raf = 0;
  let proxied = false;
  let OW = 0;
  let OH = 0;

  const restore = (s: VideoEdit) => {
    e = s;
    refresh();
  };
  let history: History<VideoEdit> | null = null;
  const commit = () => {
    history?.commit(e);
    refresh();
  };

  const shell = openShell({
    title: et('editTitle', { name: host.file.name }),
    isDirty: () => !!history?.dirty,
    onUndo: () => history?.undo(),
    onRedo: () => history?.redo(),
    onReset: () => {
      if (!e) return;
      e = newVideoEdit(e.duration, e.width, e.height);
      aspect = 'free';
      commit();
    },
    onApply: () => {
      if (e) host.apply(isNoop(e) ? undefined : clone(e));
    },
    onClose: () => {
      pause();
      cancelAnimationFrame(raf);
      ro?.disconnect();
      video.removeAttribute('src');
      video.load();
      gain.dispose();
      URL.revokeObjectURL(url);
    },
    onKey: (ev) => {
      if (!e) return;
      const k = ev.key.toLowerCase();
      if (ev.key === ' ') {
        ev.preventDefault();
        togglePlay();
      } else if (k === 'i') setIn();
      else if (k === 'o') setOut();
      else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowRight') {
        ev.preventDefault();
        step((ev.key === 'ArrowLeft' ? -1 : 1) * (ev.shiftKey ? 1 : FRAME));
      } else if (ev.key === 'Home') seek(e.trimStart);
    },
  });
  shell.root.classList.add('ed-video-editor');
  const updateUndo = () => {
    shell.undoBtn.disabled = !history?.canUndo;
    shell.redoBtn.disabled = !history?.canRedo;
  };
  updateUndo();

  /* ---------------------------------------------------------- load */

  const loading = loadingView(shell.stage);
  const loadingText = loading.querySelector('span')!;
  video.src = url;
  let ok = await waitForMedia(video);
  let srcW = video.videoWidth;
  let srcH = video.videoHeight;
  if (!ok) {
    // Ask before running the (slow) media engine.
    const go = await new Promise<boolean>((resolve) => {
      loading.replaceChildren(
        el('p', {}, et('needsProxy')),
        textButton(et('makeProxy'), () => resolve(true), 'btn primary'),
      );
      shell.root.addEventListener('ed-closed', () => resolve(false), { once: true });
    });
    if (!go || !shell.root.isConnected) return;
    loading.replaceChildren(el('div', { class: 'ed-spinner' }), loadingText);
    loadingText.textContent = et('makingProxy', { p: 0 });
    try {
      const res = await ffmpegTranscodeWithInfo(host.file, host.from,
        ['-vf', "scale='min(854,iw)':-2", '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '30', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k'],
        'preview.mp4', (p) => (loadingText.textContent = et('makingProxy', { p: Math.round(p * 100) })));
      URL.revokeObjectURL(url);
      url = URL.createObjectURL(new Blob([res.data as BlobPart], { type: 'video/mp4' }));
      video.src = url;
      ok = await waitForMedia(video);
      proxied = true;
      srcW = res.width || video.videoWidth;
      srcH = res.height || video.videoHeight;
      // Rotation metadata: ffmpeg reports coded size, the proxy is already rotated.
      if ((srcW > srcH) !== (video.videoWidth > video.videoHeight)) [srcW, srcH] = [srcH, srcW];
    } catch (err) {
      ok = false;
      loading.replaceChildren(el('span', { class: 'error' }, et('loadFailed', { msg: (err as Error).message })));
      return;
    }
    if (!ok) {
      loading.replaceChildren(el('span', { class: 'error' }, et('loadFailed', { msg: 'unsupported' })));
      return;
    }
  }
  if (!shell.root.isConnected) return;
  loading.remove();
  const duration = Number.isFinite(video.duration) ? video.duration : 0;
  if (host.edit?.kind === 'video' && Math.abs(host.edit.duration - duration) < 1 && host.edit.width === srcW && host.edit.height === srcH) {
    e = clone(host.edit);
    e.duration = duration;
    e.trimEnd = Math.min(e.trimEnd, duration);
  } else e = newVideoEdit(duration, srcW, srcH);
  history = new History<VideoEdit>(e, restore, updateUndo);
  updateUndo();

  /* ---------------------------------------------------------- stage */

  const view = el('canvas', { class: 'ed-canvas' });
  const wrap = el('div', { class: 'ed-canvas-wrap' }, view);
  const timeNow = el('span', { class: 'ed-time-now' });
  const timeTotal = el('span', { class: 'ed-time-total' });
  const playBtn = iconButton('play', `${et('play')} (Space)`, () => togglePlay(), 'ed-play');
  const controls = el('div', { class: 'ed-toolbar' },
    iconButton('toStart', et('toStart'), () => seek(e.trimStart)),
    iconButton('frameBack', `${et('frameBack')} (←)`, () => step(-FRAME)),
    playBtn,
    iconButton('frameFwd', `${et('frameFwd')} (→)`, () => step(FRAME)),
    el('div', { class: 'ed-time' }, timeNow, el('span', { class: 'muted' }, ' / '), timeTotal),
    el('div', { class: 'ed-spacer' }),
    textButton(et('setIn'), () => setIn(), 'btn small', 'in'),
    textButton(et('setOut'), () => setOut(), 'btn small', 'out'),
    iconButton('camera', et('snapshot'), () => void snapshot()),
  );

  // Timeline
  const thumbs = el('canvas', { class: 'ed-thumbs' });
  const dimL = el('div', { class: 'ed-tl-dim' });
  const dimR = el('div', { class: 'ed-tl-dim' });
  const hIn = el('div', { class: 'ed-tl-handle in', title: et('start') });
  const hOut = el('div', { class: 'ed-tl-handle out', title: et('end') });
  const head = el('div', { class: 'ed-tl-head' });
  const timeline = el('div', { class: 'ed-timeline' }, thumbs, dimL, dimR, hIn, hOut, head);
  shell.stage.append(wrap, controls, timeline);

  let crop: CropBox;
  const ro = new ResizeObserver(() => {
    fitCanvas(view, wrap);
    crop?.layout();
    layoutTimeline();
  });
  ro.observe(shell.stage);

  /* ---------------------------------------------------------- frame rendering */

  let frameCanvas: HTMLCanvasElement | null = null;
  function drawFrame() {
    [OW, OH] = orientedSize(e.width, e.height, e.rotate);
    const k = Math.min(1, PREVIEW_MAX / Math.max(OW, OH));
    const fw = Math.round(OW * k);
    const fh = Math.round(OH * k);
    if (!frameCanvas || frameCanvas.width !== fw || frameCanvas.height !== fh) frameCanvas = canvas(fw, fh);
    const x = frameCanvas.getContext('2d', { willReadFrequently: true })!;
    x.save();
    x.clearRect(0, 0, fw, fh);
    x.translate(fw / 2, fh / 2);
    x.scale(e.flipH ? -1 : 1, e.flipV ? -1 : 1);
    x.rotate((e.rotate * Math.PI) / 180);
    const [dw, dh] = e.rotate % 180 ? [fh, fw] : [fw, fh];
    x.drawImage(video, -dw / 2, -dh / 2, dw, dh);
    x.restore();
    if (!colorIsNeutral(e.color)) {
      const d = x.getImageData(0, 0, fw, fh);
      applyColor(d.data, e.color, false);
      x.putImageData(d, 0, 0);
    }
    // Fade preview
    const outPos = (video.currentTime - e.trimStart) / e.speed;
    const outLen = (e.trimEnd - e.trimStart) / e.speed;
    let f = 1;
    if (e.fadeIn > 0) f = Math.min(f, outPos / e.fadeIn);
    if (e.fadeOut > 0) f = Math.min(f, (outLen - outPos) / e.fadeOut);
    f = Math.max(0, Math.min(1, f));
    if (f < 1) {
      x.fillStyle = `rgba(0,0,0,${1 - f})`;
      x.fillRect(0, 0, fw, fh);
    }
    if (playing) gain.set(e.mute ? 0 : dbToGain(e.volume) * f);

    const shown = tab === 'crop' ? frameCanvas : cropCanvas(frameCanvas, e.crop, k);
    if (view.width !== shown.width || view.height !== shown.height) {
      view.width = shown.width;
      view.height = shown.height;
      fitCanvas(view, wrap);
      crop?.layout();
    }
    view.getContext('2d')!.drawImage(shown, 0, 0);
    timeNow.textContent = formatTime(video.currentTime);
    head.style.left = `${(video.currentTime / e.duration) * 100}%`;
  }

  /* ---------------------------------------------------------- playback */

  function loop() {
    if (!playing) return;
    if (video.currentTime >= e.trimEnd - 0.01) {
      pause();
      video.currentTime = e.trimEnd;
    }
    drawFrame();
    raf = requestAnimationFrame(loop);
  }
  function play() {
    if (video.currentTime >= e.trimEnd - 0.05 || video.currentTime < e.trimStart) video.currentTime = e.trimStart;
    gain.ensure();
    video.playbackRate = e.speed;
    void video.play().then(() => {
      playing = true;
      playBtn.replaceChildren(icon('pause'));
      loop();
    }).catch(() => {});
  }
  function pause() {
    playing = false;
    video.pause();
    playBtn.replaceChildren(icon('play'));
  }
  const togglePlay = () => (playing ? pause() : play());
  function seek(tm: number) {
    video.currentTime = Math.max(0, Math.min(e.duration, tm));
  }
  function step(dt: number) {
    pause();
    seek(video.currentTime + dt);
  }
  video.addEventListener('seeked', () => drawFrame());
  video.addEventListener('loadeddata', () => drawFrame());
  video.addEventListener('ended', () => pause());

  function setIn() {
    e.trimStart = Math.min(video.currentTime, e.trimEnd - 0.1);
    commit();
  }
  function setOut() {
    e.trimEnd = Math.max(video.currentTime, e.trimStart + 0.1);
    commit();
  }

  async function snapshot() {
    pause();
    // Full frame at the element's resolution, with orientation, colour and crop.
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const [fw, fh] = orientedSize(vw, vh, e.rotate);
    const c = canvas(fw, fh);
    const x = c.getContext('2d', { willReadFrequently: true })!;
    x.translate(fw / 2, fh / 2);
    x.scale(e.flipH ? -1 : 1, e.flipV ? -1 : 1);
    x.rotate((e.rotate * Math.PI) / 180);
    x.drawImage(video, -vw / 2, -vh / 2, vw, vh);
    x.setTransform(1, 0, 0, 1, 0, 0);
    if (!colorIsNeutral(e.color)) {
      const d = x.getImageData(0, 0, fw, fh);
      applyColor(d.data, e.color, false);
      x.putImageData(d, 0, 0);
    }
    const out = cropCanvas(c, e.crop, fw / OW);
    const blob = await new Promise<Blob | null>((r) => out.toBlob(r, 'image/png'));
    if (!blob) return;
    const stamp = formatTime(video.currentTime).replace(/[:.]/g, '-');
    const name = `${baseName(host.file.name)} - ${stamp}.png`;
    host.addFile(new File([blob], name, { type: 'image/png' }));
    host.toast(et('snapshotAdded', { name }));
  }

  /* ---------------------------------------------------------- timeline */

  function layoutTimeline() {
    if (!e.duration) return;
    const pct = (tm: number) => `${(tm / e.duration) * 100}%`;
    dimL.style.left = '0';
    dimL.style.width = pct(e.trimStart);
    dimR.style.left = pct(e.trimEnd);
    dimR.style.right = '0';
    hIn.style.left = pct(e.trimStart);
    hOut.style.left = pct(e.trimEnd);
    head.style.left = pct(video.currentTime);
  }

  async function renderThumbs() {
    const w = timeline.clientWidth;
    const h = timeline.clientHeight;
    if (!w || !h) return;
    const dpr = Math.min(2, devicePixelRatio || 1);
    thumbs.width = Math.round(w * dpr);
    thumbs.height = Math.round(h * dpr);
    const x = thumbs.getContext('2d')!;
    const tv = document.createElement('video');
    tv.muted = true;
    tv.preload = 'auto';
    tv.src = url;
    if (!(await waitForMedia(tv))) return;
    const tw = h * dpr * (tv.videoWidth / tv.videoHeight);
    const n = Math.max(1, Math.ceil(thumbs.width / tw));
    for (let i = 0; i < n; i++) {
      if (!shell.root.isConnected) break;
      await seekTo(tv, Math.min(e.duration - 0.05, ((i + 0.5) / n) * e.duration));
      x.drawImage(tv, i * tw, 0, tw, thumbs.height);
    }
    tv.removeAttribute('src');
    tv.load();
  }

  let tlDrag: 'in' | 'out' | 'seek' | null = null;
  const tlTime = (ev: PointerEvent) => {
    const r = timeline.getBoundingClientRect();
    return Math.max(0, Math.min(e.duration, ((ev.clientX - r.left) / r.width) * e.duration));
  };
  timeline.addEventListener('pointerdown', (ev) => {
    timeline.setPointerCapture(ev.pointerId);
    tlDrag = ev.target === hIn ? 'in' : ev.target === hOut ? 'out' : 'seek';
    if (tlDrag === 'seek') {
      pause();
      seek(tlTime(ev));
    }
  });
  timeline.addEventListener('pointermove', (ev) => {
    if (!tlDrag) return;
    const tm = tlTime(ev);
    if (tlDrag === 'seek') seek(tm);
    else if (tlDrag === 'in') {
      e.trimStart = Math.min(tm, e.trimEnd - 0.1);
      seek(e.trimStart);
    } else {
      e.trimEnd = Math.max(tm, e.trimStart + 0.1);
      seek(e.trimEnd);
    }
    layoutTimeline();
    syncTrimInputs();
  });
  const tlEnd = () => {
    if (tlDrag && tlDrag !== 'seek') commit();
    tlDrag = null;
  };
  timeline.addEventListener('pointerup', tlEnd);
  timeline.addEventListener('pointercancel', tlEnd);

  /* ---------------------------------------------------------- side: trim & speed */

  const inStart = el('input', { type: 'text', inputmode: 'decimal' });
  const inEnd = el('input', { type: 'text', inputmode: 'decimal' });
  const outDur = el('output');
  const bindTime = (input: HTMLInputElement, which: 'trimStart' | 'trimEnd') =>
    input.addEventListener('change', () => {
      const v = parseClock(input.value);
      if (v === null) return syncTrimInputs();
      if (which === 'trimStart') e.trimStart = Math.max(0, Math.min(v, e.trimEnd - 0.1));
      else e.trimEnd = Math.min(e.duration, Math.max(v, e.trimStart + 0.1));
      commit();
    });
  bindTime(inStart, 'trimStart');
  bindTime(inEnd, 'trimEnd');
  function syncTrimInputs() {
    if (document.activeElement !== inStart) inStart.value = formatTime(e.trimStart);
    if (document.activeElement !== inEnd) inEnd.value = formatTime(e.trimEnd);
    outDur.textContent = formatTime((e.trimEnd - e.trimStart) / e.speed);
  }
  const sSpeed = slider({ label: 'speed', min: 0.25, max: 4, step: 0.05, value: () => e.speed, format: (v) => `${v.toFixed(2)}×`, reset: 1,
    input: (v) => ((e.speed = v), (video.playbackRate = v), syncTrimInputs()), change: (v) => ((e.speed = v), commit()) });
  const sFadeIn = slider({ label: 'fadeIn', min: 0, max: 5, step: 0.1, value: () => e.fadeIn, format: (v) => `${v.toFixed(1)} s`,
    input: (v) => ((e.fadeIn = v), drawFrame()), change: (v) => ((e.fadeIn = v), commit()) });
  const sFadeOut = slider({ label: 'fadeOut', min: 0, max: 5, step: 0.1, value: () => e.fadeOut, format: (v) => `${v.toFixed(1)} s`,
    input: (v) => ((e.fadeOut = v), drawFrame()), change: (v) => ((e.fadeOut = v), commit()) });
  const trimPanel = el('div', {},
    section(null,
      el('div', { class: 'ed-fields two' },
        el('label', {}, el('span', {}, et('start')), inStart),
        el('label', {}, el('span', {}, et('end')), inEnd)),
      el('div', { class: 'ed-kv' }, el('span', {}, et('duration')), outDur),
      el('p', { class: 'hint' }, et('videoTimeHint'))),
    section(null, sSpeed.root),
    section(null, sFadeIn.root, sFadeOut.root),
  );

  /* ---------------------------------------------------------- side: crop & rotate */

  [OW, OH] = orientedSize(e.width, e.height, e.rotate);
  crop = new CropBox(view, OW, OH, e.crop, (r, final) => {
    const full = r.x < 1 && r.y < 1 && Math.abs(r.w - OW) < 2 && Math.abs(r.h - OH) < 2;
    e.crop = full ? null : { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) };
    updateFoot();
    if (final) commit();
  });
  wrap.append(crop.root);
  const aspectChips = chips(
    ASPECTS.map((a) => ({ value: a, label: a === 'free' ? et('aspectFree') : a === 'original' ? et('aspectOriginal') : a })),
    () => aspect,
    (a) => {
      aspect = a;
      aspectChips.sync();
      crop.setRatio(aspectValue(a, OW, OH));
    },
  );
  const rotate = (dir: 1 | -1) => {
    for (let i = 0; i < (dir === 1 ? 1 : 3); i++) {
      const [, h] = orientedSize(e.width, e.height, e.rotate);
      if (e.crop) e.crop = rotateRectCW(e.crop, h);
      e.rotate = ((e.rotate + 90) % 360) as VideoEdit['rotate'];
    }
    commit();
  };
  const flip = (axis: 'h' | 'v') => {
    if (axis === 'h') {
      e.flipH = !e.flipH;
      if (e.crop) e.crop = flipRectH(e.crop, OW);
    } else {
      e.flipV = !e.flipV;
      if (e.crop) e.crop = flipRectV(e.crop, OH);
    }
    commit();
  };
  const cropPanel = el('div', {},
    section('aspect', aspectChips.root),
    section(null,
      el('div', { class: 'ed-row' },
        textButton(et('rotateLeft'), () => rotate(-1), 'btn small', 'rotL'),
        textButton(et('rotateRight'), () => rotate(1), 'btn small', 'rotR')),
      el('div', { class: 'ed-row' },
        textButton(et('flipH'), () => flip('h'), 'btn small', 'flipH'),
        textButton(et('flipV'), () => flip('v'), 'btn small', 'flipV'))),
    section(null, textButton(et('resetCrop'), () => {
      e.crop = null;
      aspect = 'free';
      crop.setRatio(null);
      aspectChips.sync();
      commit();
    }, 'btn small ghost'), el('p', { class: 'hint' }, et('cropHint'))),
  );

  /* ---------------------------------------------------------- side: colour */

  const colorSlider = (key: 'exposure' | 'brightness' | 'contrast' | 'saturation' | 'warmth' | 'hue') =>
    slider({
      label: key, min: key === 'hue' ? -180 : -100, max: key === 'hue' ? 180 : 100, value: () => e.color[key],
      format: key === 'hue' ? (v) => `${v}°` : undefined,
      input: (v) => ((e.color[key] = v), drawFrame()),
      change: (v) => ((e.color[key] = v), commit()),
    });
  const colorSliders = (['exposure', 'brightness', 'contrast', 'saturation', 'warmth', 'hue'] as const).map(colorSlider);
  const presetChips = chips(
    PRESETS.filter((p) => p.video).map((p) => ({ value: p.id, label: et(`preset_${p.id}` as EKey) })),
    () => e.color.preset,
    (v) => ((e.color.preset = v), commit()),
  );
  const colorPanel = el('div', {},
    section('tabFilters', presetChips.root),
    section(null, ...colorSliders.map((s) => s.root)),
    el('p', { class: 'hint' }, et('videoColorNote')),
    el('p', { class: 'hint' }, et('sliderHint')),
  );

  /* ---------------------------------------------------------- side: audio */

  const cMute = checkbox('mute', () => e.mute, (v) => ((e.mute = v), commit()));
  const sVol = slider({ label: 'volume', min: -24, max: 24, step: 0.5, value: () => e.volume, format: (v) => `${v > 0 ? '+' : ''}${v} dB`,
    input: (v) => ((e.volume = v), playing && gain.set(dbToGain(v))), change: (v) => ((e.volume = v), commit()) });
  const audioPanel = el('div', {}, section(null, cMute.root, sVol.root));

  const t = tabs([
    { id: 'trim', label: 'tabTrim', panel: trimPanel },
    { id: 'crop', label: 'tabCrop', panel: cropPanel },
    { id: 'color', label: 'tabColor', panel: colorPanel },
    { id: 'audio', label: 'tabAudio', panel: audioPanel },
  ], (id) => {
    tab = id;
    crop.root.hidden = id !== 'crop';
    drawFrame();
    crop.set(e.crop);
  });
  shell.side.append(t.bar, t.panels);

  /* ---------------------------------------------------------- refresh */

  function updateFoot() {
    const out = e.crop ? [e.crop.w, e.crop.h] : [OW, OH];
    shell.footInfo.textContent = `${et('output')}: ${Math.round(out[0])} × ${Math.round(out[1])} px · ${formatTime((e.trimEnd - e.trimStart) / e.speed)}${proxied ? ` · ${et('proxyNote')}` : ''}`;
  }
  function refresh() {
    [OW, OH] = orientedSize(e.width, e.height, e.rotate);
    crop.fullW = OW;
    crop.fullH = OH;
    [sSpeed, sFadeIn, sFadeOut, sVol, ...colorSliders].forEach((s) => s.sync());
    [cMute, presetChips, aspectChips].forEach((c) => c.sync());
    sVol.root.classList.toggle('disabled', e.mute);
    video.playbackRate = e.speed;
    timeTotal.textContent = formatTime(e.duration);
    syncTrimInputs();
    layoutTimeline();
    drawFrame();
    crop.set(e.crop);
    updateFoot();
  }

  t.select('trim');
  if (e.trimStart > 0) await seekTo(video, e.trimStart);
  refresh();
  void renderThumbs();
}
