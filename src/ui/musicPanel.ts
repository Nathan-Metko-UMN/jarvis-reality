import { LOOP_TRACKS, type FrameContext, type InstrumentName, type LoopState, type ScaleName, type Settings } from '../core/types';
import { clamp } from '../core/math';
import { NOTE_NAMES, SCALES } from '../core/scales';
import { bindGesture } from './airdom';
import { button, panel, segmented, slider, stepper } from './controls';
import { fitCanvas, h, setAttr, setClass, setText, setVar } from './dom';
import { icon, instrumentIcon } from './icons';
import type { Shell } from './shell';
import { BPM_MAX, BPM_MIN, stampedName, TapTempo } from './tempo';

export const INSTRUMENTS: readonly { id: InstrumentName; label: string; tip: string }[] = [
  { id: 'stretch', label: 'Stretch', tip: 'Pinch both hands and pull the string' },
  { id: 'harmonics', label: 'Harmonics', tip: 'Every finger is an overtone' },
  { id: 'time', label: 'Time', tip: 'Make a fist to grab the last sound, then pull it apart' },
  { id: 'sculpt', label: 'Sculpt', tip: 'Pinch the spectrum and pull it' },
  { id: 'beat', label: 'Beat', tip: 'Touch thumb to fingers for drums' },
];
const SCALE_LABEL: Record<ScaleName, string> = {
  minorPentatonic: 'Minor penta', majorPentatonic: 'Major penta', minor: 'Minor', major: 'Major', dorian: 'Dorian', phrygian: 'Phrygian', chromatic: 'Chromatic',
};
const SCALE_ORDER = Object.keys(SCALES) as ScaleName[];
const STATE_LABEL: Record<LoopState, string> = { empty: 'Empty', armed: 'Ready', recording: 'Recording', playing: 'Playing', overdub: 'Overdub', muted: 'Muted' };
const STATE_COLOUR: Record<LoopState, string> = { empty: '#2f6b7d', armed: '#ffb347', recording: '#ff6a5a', playing: '#35e0ff', overdub: '#ffb347', muted: '#5b7f8d' };
const FX = [['filter', 'Filter'], ['reverb', 'Reverb'], ['delay', 'Echo'], ['crush', 'Crush'], ['width', 'Width'], ['riser', 'Riser']] as const;
const HOLD_MS = 700;

export function createMusicPanel(sh: Shell) {
  const { audio, music, settings } = sh.deps;
  const { drums, looper, transport } = audio;
  const tap = new TapTempo();
  let style = 0;

  // ── instruments
  const dockBtns = INSTRUMENTS.map((it, i) => {
    const b = h('button', { type: 'button', class: 'inst', 'data-air': true, title: `${it.label} (${i + 1}): ${it.tip}`, html: instrumentIcon[it.id], onclick: () => { b.blur(); music.instrument = it.id; } },
      h('span', {}, it.label), h('small', {}, String(i + 1)));
    return b;
  });
  const dock = h('nav', { class: 'dock', 'aria-label': 'Instruments' }, ...dockBtns);
  const what = h('em'), value = h('strong');
  const readout = h('div', { class: 'readout', role: 'status' }, what, value);

  // ── transport
  const play = button({ icon: 'play', title: 'Start or stop the beat (Space)', class: 'play', onclick: () => playStop() });
  const bpm = h('div', { class: 'bpm', title: 'Drag left or right to change the tempo', role: 'slider', tabindex: 0, 'aria-label': 'Tempo', 'aria-valuemin': BPM_MIN, 'aria-valuemax': BPM_MAX }, h('b'), h('small', {}, 'BPM'));
  const setBpm = (v: number) => { const n = Math.round(clamp(v, BPM_MIN, BPM_MAX)); if (n !== settings.value.bpm) settings.set({ bpm: n }); };
  let bx = 0, b0 = 0;
  bindGesture(bpm, { start(x) { bx = x; b0 = settings.value.bpm; }, move(x) { setBpm(b0 + (x - bx) / 4); } });
  bpm.addEventListener('keydown', e => { const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key]; if (d) { e.preventDefault(); setBpm(settings.value.bpm + d); } });
  const lights = [0, 1, 2, 3].map(() => h('i')), barNo = h('small');
  const rec = button({ icon: 'rec', label: 'Record', title: 'Record everything you hear to a WAV file', class: 'rec', onclick: () => void record() });
  const recLabel = rec.lastElementChild!;
  const beatBox = h('div', { class: 'transport' }, h('div', { class: 'row' }, play, bpm, button({ label: 'Tap', title: 'Tap the tempo (T)', class: 'tap', onclick: () => tapTempo() })),
    h('div', { class: 'row' }, h('div', { class: 'lights', 'aria-hidden': 'true' }, ...lights, barNo), rec));

  // ── loop box
  const cells = Array.from({ length: LOOP_TRACKS }, (_, i) => loopCell(i));
  const bars = segmented<1 | 2 | 4 | 8>('New loop length in bars', [1, 2, 4, 8].map(v => ({ value: v as 1 | 2 | 4 | 8, label: String(v) })), v => { looper.bars = v; });
  const strip = h('div', { class: 'loops' }, ...cells.map(c => c.el));
  const foldBtn = button({ icon: 'chevron', title: 'Collapse or expand the loop box', class: 'fold-loops', onclick: () => {
    const f = !bottom.classList.contains('folded'); setClass(bottom, 'folded', f); sh.layoutChanged();
  } });
  const bottom = h('section', { class: 'bottom panel-look', 'data-air': 'surface', 'aria-label': 'Beat and loops' }, beatBox, strip,
    h('div', { class: 'loop-opts' }, h('div', { class: 'opt-head' }, h('span', { class: 'lbl' }, 'Loop bars'), foldBtn), bars.el,
      button({ label: 'Clear all', class: 'small ghost', title: 'Clear every loop', onclick: () => { looper.clearAll(); sh.toast('All loops cleared.'); } })));

  function loopCell(i: number) {
    const canvas = h('canvas'), state = h('em'), len = h('small'), vol = h('div', { class: 'vol' }, h('b'));
    const face = h('div', { class: 'face', role: 'button', tabindex: -1, title: `Loop ${i + 1}: click to record or mute, hold to clear, drag up or down for volume` }, canvas, h('strong', {}, String(i + 1)), state, len, vol, h('span', { class: 'hold' }));
    const small = (ic: Parameters<typeof icon>[0], title: string, fn: () => void) => button({ icon: ic, title: `${title} loop ${i + 1}`, onclick: fn });
    const dub = small('overdub', 'Overdub', () => looper.overdub(i)), un = small('undo', 'Undo', () => looper.undo(i)), clr = small('trash', 'Clear', () => looper.clear(i));
    const el = h('div', { class: 'loop' }, face, h('div', { class: 'loop-btns' }, dub, un, clr));
    let timer = 0, y0 = 0, x0 = 0, v0 = 0, mode: 'tap' | 'volume' | 'done' = 'tap';
    const stop = () => { clearTimeout(timer); setClass(face, 'holding', false); };
    bindGesture(face, {
      start(x, y) {
        x0 = x; y0 = y; v0 = looper.tracks[i].volume; mode = 'tap';
        if (looper.tracks[i].state === 'empty') return;
        setClass(face, 'holding', true);
        timer = window.setTimeout(() => { mode = 'done'; stop(); looper.clear(i); sh.toast(`Loop ${i + 1} cleared. Undo brings it back.`); }, HOLD_MS);
      },
      move(x, y) {
        if (mode === 'tap' && Math.abs(y - y0) > 16 && looper.tracks[i].state !== 'empty') { mode = 'volume'; stop(); y0 = y; setClass(face, 'volume', true); }
        else if (mode === 'tap' && Math.abs(x - x0) > 40) { stop(); }
        if (mode === 'volume') looper.setVolume(i, clamp(v0 + (y0 - y) / (innerHeight * 0.22)));
      },
      end(cancelled) { stop(); setClass(face, 'volume', false); if (mode === 'tap' && !cancelled) looper.toggle(i); },
      middle() { looper.overdub(i); },
    });
    const g = canvas.getContext('2d')!;
    let seen = '', w = 0, hgt = 0;
    const size = new ResizeObserver(([e]) => { w = e.contentRect.width; hgt = e.contentRect.height; seen = ''; });
    size.observe(face);
    return {
      el, size, stop,
      update() {
        const t = looper.tracks[i];
        setAttr(el, 'data-state', t.state);
        setText(state, STATE_LABEL[t.state]);
        setText(len, t.state === 'empty' ? '' : `${t.bars} bar${t.bars > 1 ? 's' : ''}`);
        setVar(vol, '--p', t.volume);
        const has = t.state !== 'empty' && t.state !== 'armed' && t.state !== 'recording';
        if (dub.disabled === has) { dub.disabled = !has; }
        if (clr.disabled === (t.state !== 'empty')) clr.disabled = t.state === 'empty';
        // An idle cell is drawn once; a running one follows the playhead.
        const stamp = t.state === 'empty' || t.state === 'armed' ? t.state : `${t.state}${Math.round(t.progress * w)}|${Math.round(t.volume * 30)}`;
        if (stamp === seen || !w) return;
        seen = stamp;
        if (fitCanvas(canvas, w, hgt)) draw(g, canvas.width, canvas.height, t.state, t.progress, t.peaks, t.volume);
      },
    };
  }

  // ── sound panel
  const key = stepper('Key', d => settings.set({ key: (settings.value.key + d + 12) % 12 }));
  const scale = stepper('Scale', d => { const n = SCALE_ORDER.length; settings.set({ scale: SCALE_ORDER[(SCALE_ORDER.indexOf(settings.value.scale) + d + n) % n] }); });
  const snap = slider({ label: 'Snap to notes', min: 0, max: 1, step: 0.05, value: settings.value.pitchSnap, format: v => v === 0 ? 'Free glide' : v === 1 ? 'Exact' : `${Math.round(v * 100)}%`, onInput: v => sh.live({ pitchSnap: v }) });
  const density = slider({ label: 'Groove density', min: 0, max: 1, step: 0.05, value: 0.4, format: v => `${Math.round(v * 100)}%`, onInput: v => drums.generate(v, style) });
  const groove = stepper('Style', d => { const n = Math.max(1, drums.styles.length); style = (style + d + n) % n; showStyle(); drums.generate(density.value, style); });
  const showStyle = () => groove.set(drums.styles[style] ?? 'Basic');
  const grid = h('canvas', { class: 'grid', title: 'Beat pattern: click a step to switch it on or off' });
  const gg = grid.getContext('2d')!;
  grid.addEventListener('pointerdown', e => {
    const r = grid.getBoundingClientRect(), step = Math.floor((e.clientX - r.left) / r.width * 16), lane = Math.floor((e.clientY - r.top) / r.height * drums.pattern.length);
    if (drums.pattern[lane]) drums.setStep(lane, clamp(step, 0, 15), drums.pattern[lane][step] > 0 ? 0 : 0.85);
  });
  const meters = FX.map(([id, label]) => ({ id, el: h('div', { class: `meter ${id === 'filter' ? 'bi' : ''}`, title: label }, h('div', {}, h('i')), h('span', {}, label)) }));
  const volume = slider({ label: 'Volume', min: 0, max: 1, step: 0.01, value: settings.value.masterVolume, format: v => `${Math.round(v * 100)}%`, onInput: v => sh.live({ masterVolume: v }) });
  const side = panel('Sound', 'side snd', h('div', { class: 'two' }, key.el, scale.el), snap.el, h('hr'), h('div', { class: 'two alt' }, groove.el, button({ icon: 'trash', title: 'Clear the beat pattern', onclick: () => drums.clear() })), density.el, grid,
    h('hr'), h('div', { class: 'meters', 'aria-label': 'Effects' }, ...meters.map(m => m.el)), volume.el);
  let gw = 0, gh = 0;
  const gridSize = new ResizeObserver(([e]) => { gw = e.contentRect.width; gh = e.contentRect.height; });
  gridSize.observe(grid);

  function playStop() {
    if (!audio.ready) void audio.start().catch(() => {});
    if (!drums.playing) {
      if (!drums.pattern.some(l => l.some(v => v > 0))) drums.generate(density.value, style);
      if (!transport.running) transport.start();
    }
    drums.playing = !drums.playing;
  }
  function tapTempo() {
    const v = tap.tap(performance.now());
    if (v) setBpm(v);
    bpm.animate([{ color: '#ffb347' }, {}], 300);
  }
  let recStart = 0, saving = false;
  async function record() {
    if (saving) return;
    if (!audio.capturing) {
      if (!audio.ready) await audio.start().catch(() => {});
      audio.startCapture(); recStart = performance.now(); return;
    }
    saving = true;
    try {
      const blob = await audio.stopCapture(), url = URL.createObjectURL(blob), name = stampedName(new Date());
      const a = h('a', { href: url, download: name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      sh.toast(`Saved ${name}`, 'success');
    } catch (e) { sh.toast(`The recording could not be saved. ${(e as Error)?.message ?? ''}`, 'error'); }
    saving = false;
  }

  function sync(s: Readonly<Settings>) {
    key.set(NOTE_NAMES[s.key]); scale.set(SCALE_LABEL[s.scale]); snap.set(s.pitchSnap); volume.set(s.masterVolume);
    setText(bpm.firstElementChild!, String(s.bpm)); setAttr(bpm, 'aria-valuenow', String(s.bpm));
  }
  sync(settings.value); showStyle();

  let clock = 0, slow = 0, inst = '', lit = -1;
  return {
    dock, readout, bottom, side: side.el, sync, playStop, tapTempo,
    instrument(i: number) { music.instrument = INSTRUMENTS[i].id; },
    toggleLoop(i: number) { looper.toggle(i); },
    update(ctx: FrameContext) {
      if (music.instrument !== inst) {
        inst = music.instrument;
        INSTRUMENTS.forEach((it, i) => { setClass(dockBtns[i], 'on', it.id === inst); setAttr(dockBtns[i], 'aria-pressed', String(it.id === inst)); });
        setText(what, INSTRUMENTS.find(i => i.id === inst)?.label ?? ''); slow = 0;
      }
      const beat = transport.running ? Math.floor(ctx.audio.barPhase * 4) & 3 : -1;
      if (beat !== lit) { lights.forEach((l, i) => { l.className = i === beat ? (i ? 'on' : 'on one') : ''; }); lit = beat; }
      if ((clock -= ctx.dt) > 0) return;
      clock = 1 / 30;
      for (const c of cells) c.update();
      for (const m of meters) setVar(m.el, '--p', ctx.audio ? audio.fx[m.id] : 0);
      drawGrid();
      if ((slow -= 1 / 30) > 0) return;
      slow = 0.1;
      setText(value, music.readout());
      const on = drums.playing;
      if (play.dataset.on !== String(on)) { play.dataset.on = String(on); play.innerHTML = icon(on ? 'stop' : 'play'); setClass(play, 'on', on); }
      setText(barNo, transport.running ? `bar ${Math.max(0, Math.floor(transport.positionBars())) + 1}` : '');
      bars.set(looper.bars);
      const cap = audio.capturing, sec = Math.floor((performance.now() - recStart) / 1000);
      setClass(rec, 'on', cap);
      setText(recLabel, cap ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : 'Record');
    },
    dispose() { gridSize.disconnect(); for (const c of cells) { c.size.disconnect(); c.stop(); } },
  };

  function drawGrid() {
    if (!gw || !fitCanvas(grid, gw, gh)) return;
    const { width: W, height: H } = grid, lanes = drums.pattern.length, cw = W / 16, ch = H / lanes, pad = Math.max(1, W / 260);
    gg.clearRect(0, 0, W, H);
    if (drums.playing && drums.step >= 0) { gg.fillStyle = 'rgba(255,179,71,.2)'; gg.fillRect(drums.step * cw, 0, cw, H); }
    for (let l = 0; l < lanes; l++) for (let s = 0; s < 16; s++) {
      const v = drums.pattern[l][s], now = drums.playing && s === drums.step;
      gg.globalAlpha = v > 0 ? 0.4 + v * 0.6 : s % 4 ? 0.1 : 0.2;
      gg.fillStyle = v > 0 && now ? '#ffb347' : '#35e0ff';
      gg.fillRect(s * cw + pad, l * ch + pad, cw - pad * 2, ch - pad * 2);
    }
    gg.globalAlpha = 1;
  }
}

function draw(g: CanvasRenderingContext2D, W: number, H: number, state: LoopState, progress: number, peaks: Float32Array, volume: number) {
  g.clearRect(0, 0, W, H);
  const colour = STATE_COLOUR[state], mid = H * 0.56, n = peaks.length, x0 = W * 0.04, bw = W * 0.92 / n;
  g.fillStyle = colour;
  if (state === 'empty' || state === 'armed') { g.globalAlpha = 0.5; g.fillRect(x0, mid, W * 0.92, Math.max(1, H / 60)); g.globalAlpha = 1; return; }
  const rec = state === 'recording', gain = state === 'muted' ? 0.5 : 0.35 + volume * 0.65;
  for (let i = 0; i < n; i++) {
    const past = i / n <= progress;
    if (rec && !past) { g.globalAlpha = 0.25; g.fillRect(x0 + i * bw, mid, bw * 0.6, Math.max(1, H / 60)); continue; }
    const a = Math.max(H / 60, Math.min(1, peaks[i]) * H * 0.33 * gain);
    g.globalAlpha = state === 'muted' ? 0.4 : past ? 1 : 0.42;
    g.fillRect(x0 + i * bw, mid - a, Math.max(1, bw * 0.6), a * 2);
  }
  g.globalAlpha = 1;
  const x = x0 + progress * W * 0.92;
  if (state !== 'muted') { g.fillStyle = '#fff'; g.fillRect(x, H * 0.2, Math.max(1, W / 140), H * 0.72); }
}
