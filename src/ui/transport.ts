import type { FrameContext, Settings } from '../core/types';
import { clamp } from '../core/math';
import { saveFile } from '../core/save';
import { bindGesture } from './airdom';
import { button } from './controls';
import { h, setAttr, setClass, setText } from './dom';
import { icon } from './icons';
import type { Shell } from './shell';
import { BPM_MAX, BPM_MIN, stampedName, TapTempo } from './tempo';

/** Bottom centre in music mode: beat, tempo, new-loop length, recording, and the way into the Sound panel. */
export function createTransportBar(sh: Shell, startGroove: () => void, openSound: () => void) {
  const { audio, settings } = sh.deps, { drums, looper, transport } = audio;
  const tap = new TapTempo();

  const play = button({ icon: 'play', title: 'Start or stop the beat (Space)', onclick: () => playStop() });
  const bpmText = h('b'), bpm = h('div', { class: 'bpm', title: 'Tempo: drag sideways, or tap in time (T)', role: 'slider', tabindex: 0, 'aria-label': 'Tempo', 'aria-valuemin': BPM_MIN, 'aria-valuemax': BPM_MAX }, bpmText, h('span', {}, 'BPM'));
  const setBpm = (v: number) => { const n = Math.round(clamp(v, BPM_MIN, BPM_MAX)); if (n !== settings.value.bpm) settings.set({ bpm: n }); };
  let x0 = 0, from = 0, moved = false;
  bindGesture(bpm, {
    start(x) { x0 = x; from = settings.value.bpm; moved = false; },
    move(x) { if (Math.abs(x - x0) > 10) moved = true; if (moved) setBpm(from + (x - x0) / 4); },
    end(cancelled) { if (!moved && !cancelled) tapTempo(); },
  });
  bpm.addEventListener('keydown', e => {
    const d = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[e.key];
    if (d) { e.preventDefault(); setBpm(settings.value.bpm + d); }
  });
  const lights = [0, 1, 2, 3].map(() => h('i')), beats = h('div', { class: 'beats', 'aria-hidden': 'true' }, ...lights);
  const bars = button({ icon: 'loop', label: ' ', title: 'Length of new loops: tap to change', class: 'bars', onclick: () => { looper.bars = looper.bars === 8 ? 1 : (looper.bars * 2) as 2 | 4 | 8; } });
  const rec = button({ icon: 'rec', label: 'Record', title: 'Record everything you hear to a WAV file', class: 'rec', onclick: () => void record() });
  const sound = button({ icon: 'settings', label: 'Sound', title: 'Key, scale, groove and volume', onclick: openSound });
  const el = h('section', { class: 'pill', 'aria-label': 'Beat and recording' }, play, bpm, beats, bars, rec, sound);

  function playStop() {
    if (!audio.ready) void audio.start().catch(() => {});
    if (!drums.playing) {
      if (!drums.pattern.some(l => l.some(v => v > 0))) startGroove();
      if (!transport.running) transport.start();
    }
    drums.playing = !drums.playing;
  }
  function tapTempo() {
    const v = tap.tap(performance.now());
    if (v) setBpm(v);
    bpm.animate([{ color: '#35e0ff' }, {}], 250);
  }
  let recStart = 0, saving = false;
  /** A take that could not be written: kept until it is safe. */
  let unsaved: Blob | null = null;
  async function record() {
    if (saving) return;
    if (!audio.capturing && !unsaved) {
      if (!audio.ready) await audio.start().catch(() => {});
      audio.startCapture(); recStart = performance.now(); return;
    }
    saving = true;
    try {
      unsaved = audio.capturing ? await audio.stopCapture() : unsaved;
      sh.toast(`Recording saved to ${await saveFile(unsaved!, stampedName(new Date()))}`, 'success');
      unsaved = null;
    } catch (e) { sh.toast(`The recording could not be saved, but it is not lost. Press "Save again". ${(e as Error)?.message ?? ''}`, 'error'); }
    saving = false;
  }

  const sync = (s: Readonly<Settings>) => { setText(bpmText, String(s.bpm)); setAttr(bpm, 'aria-valuenow', String(s.bpm)); };
  sync(settings.value);
  let lit = -2, playing: boolean | null = null, clock = 0;
  return {
    el, sound, sync, playStop, tapTempo,
    update(ctx: FrameContext) {
      const beat = transport.running ? Math.floor(ctx.audio.barPhase * 4) & 3 : -1;
      if (beat !== lit) { lit = beat; lights.forEach((l, i) => setClass(l, 'on', i === beat)); }
      if (drums.playing !== playing) { playing = drums.playing; play.innerHTML = icon(playing ? 'stop' : 'play'); setClass(play, 'on', playing); }
      if ((clock -= ctx.dt) > 0) return;
      clock = 0.1;
      setText(bars.lastElementChild!, looper.bars === 1 ? '1 bar' : `${looper.bars} bars`);
      const on = audio.capturing, sec = Math.floor((performance.now() - recStart) / 1000);
      setClass(rec, 'live', on);
      setText(rec.lastElementChild!, on ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : saving ? 'Saving' : unsaved ? 'Save again' : 'Record');
    },
  };
}
