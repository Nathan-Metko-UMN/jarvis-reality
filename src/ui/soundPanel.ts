import type { AudioEngine, FrameContext, InstrumentName, ScaleName, Settings } from '../core/types';
import { NOTE_NAMES, SCALES } from '../core/scales';
import { button, slider, stepper } from './controls';
import { h, setText, setVar } from './dom';
import { createMicList, FEEDBACK, HEADPHONES, micProblem } from './microphone';
import type { Shell } from './shell';

const SCALE_LABEL: Record<ScaleName, string> = {
  minorPentatonic: 'Minor penta', majorPentatonic: 'Major penta', minor: 'Minor', major: 'Major', dorian: 'Dorian', phrygian: 'Phrygian', chromatic: 'Chromatic',
};
const SCALE_ORDER = Object.keys(SCALES) as ScaleName[];
/** Shared by the Sound panel and the settings. */
export const effectsText = (v: number) => (v === 0 ? 'Calm' : v === 1 ? 'Light show' : `${Math.round(v * 100)}%`);

export const eqActive = (a: AudioEngine) => a.bandGains.some(g => Math.abs(g) > 0.1);

/** Everything about the sound that is set now and then rather than played. Closed by default. */
export function createSoundPanel(sh: Shell, clearLoops: () => void) {
  const { audio, music, settings } = sh.deps, { drums } = audio;
  let style = 0;
  const key = stepper('Key', d => settings.set({ key: (settings.value.key + d + 12) % 12 }));
  const scale = stepper('Scale', d => { const n = SCALE_ORDER.length; settings.set({ scale: SCALE_ORDER[(SCALE_ORDER.indexOf(settings.value.scale) + d + n) % n] }); });
  const snap = slider({ label: 'Snap to notes', min: 0, max: 1, step: 0.05, value: settings.value.pitchSnap, format: v => v === 0 ? 'Free glide' : v === 1 ? 'Exact' : `${Math.round(v * 100)}%`, onInput: v => sh.live({ pitchSnap: v }) });
  const density = slider({ label: 'Groove density', min: 0, max: 1, step: 0.05, value: 0.4, format: v => `${Math.round(v * 100)}%`, onInput: v => drums.generate(v, style) });
  const groove = stepper('Groove', d => { const n = Math.max(1, drums.styles.length); style = (style + d + n) % n; showStyle(); drums.generate(density.value, style); });
  const showStyle = () => groove.set(drums.styles[style] ?? 'Basic');
  const volume = slider({ label: 'Volume', min: 0, max: 1, step: 0.01, value: settings.value.masterVolume, format: v => `${Math.round(v * 100)}%`, onInput: v => sh.live({ masterVolume: v }) });
  const effects = slider({ label: 'Visual effects', min: 0, max: 1, step: 0.05, value: settings.value.effects, format: effectsText, onInput: v => sh.live({ effects: v }) });

  const strings = h('div', { class: 'wide field' },
    h('div', { class: 'head' }, h('span', { class: 'lbl' }, 'Strings'), button({ label: 'Remove all', title: 'Remove every string', class: 'small ghost', onclick: () => music.clearStrings() })),
    // The tuning called 'Empty' is what "Remove all" does.
    h('div', { class: 'chips' }, ...music.tunings.map((t, i) => t !== 'Empty' && button({ label: t, title: `Hang up a set of strings: ${t}`, class: 'small', onclick: () => music.loadTuning(i) }))));
  const mics = createMicList(sh), meter = h('div', { class: 'level', role: 'img', 'aria-label': 'Microphone level' }, h('i')), micState = h('p', { class: 'hint' });
  const voice = h('div', { class: 'wide field' }, h('span', { class: 'lbl' }, 'Microphone'), mics.el, meter, micState);

  const flat = button({ label: 'Flat EQ', class: 'small', title: 'Undo everything the equaliser (Sculpt) has changed', onclick: () => { for (let i = 0; i < audio.bandGains.length; i++) audio.setBand(i, 0); showEq(); } });
  const showEq = () => { const on = eqActive(audio); if (flat.hidden === on) flat.hidden = !on; };
  const el = h('section', { class: 'panel sound', 'data-air': 'surface', 'aria-label': 'Sound', onopen: () => { showEq(); if (music.instrument === 'voice') mics.fill(); } },
    strings, voice, key.el, scale.el, groove.el, density.el, snap.el, volume.el, effects.el,
    h('div', { class: 'end row' }, flat, button({ label: 'Clear all loops', class: 'small ghost', title: 'Clear every loop. Finished loops can be brought back for five seconds.', onclick: clearLoops })));

  function sync(s: Readonly<Settings>) {
    key.set(NOTE_NAMES[s.key]); scale.set(SCALE_LABEL[s.scale]); snap.set(s.pitchSnap); volume.set(s.masterVolume); effects.set(s.effects);
  }
  sync(settings.value); showStyle();
  let shown: InstrumentName | '' = '', clock = 0;
  return {
    el, sync,
    startGroove() { drums.generate(density.value, style); },
    /** Only while the panel is open. */
    update(ctx: FrameContext) {
      if (music.instrument !== shown) {
        shown = music.instrument;
        strings.hidden = shown !== 'strings'; voice.hidden = shown !== 'voice';
        if (shown === 'voice') mics.fill();
        sh.layoutChanged();
      }
      if ((clock -= ctx.dt) > 0) return;
      clock = 1 / 30;
      showEq();
      if (shown !== 'voice') return;
      setVar(meter, '--p', audio.voice.level);
      setText(micState, micProblem(audio.voice.state) || (audio.voice.feedback ? FEEDBACK : HEADPHONES));
    },
  };
}
