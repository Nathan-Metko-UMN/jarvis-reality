import { INSTRUMENTS, type FrameContext, type InstrumentName, type MusicMode, type VoiceInput } from '../core/types';
import { h, setClass, setText } from './dom';
import { HEADPHONES, micProblem } from './microphone';

/** Seconds of playing after which the how-to line of an instrument has done its job. */
const LEARNED = 4;
/** Seconds the headphone warning stays when the voice instrument is opened for the first time. */
const WARN = 7;

/** One quiet line above the pill: how to play the current instrument until it has been played, and its live readout. */
export function createHint(music: MusicMode, voice: VoiceInput) {
  const how = h('span', { class: 'how' }), value = h('span', { class: 'value' });
  const el = h('div', { class: 'hintline', role: 'status' }, how, value);
  const played = Object.fromEntries(INSTRUMENTS.map(i => [i, 0])) as Record<InstrumentName, number>;
  let warned = 0, clock = 0;
  return {
    el,
    update(ctx: FrameContext) {
      if ((clock += ctx.dt) < 0.1) return;
      const dt = clock, id = music.instrument, read = music.readout(); clock = 0;
      if (read) played[id] += dt;
      let text = music.hint(), warn = false;
      if (id === 'voice') {
        const problem = micProblem(voice.state);
        if (problem || warned < WARN) { text = problem || HEADPHONES; warn = true; }
        if (!problem) warned += dt;
      }
      const show = warn || (played[id] < LEARNED && !!text);
      if (show) setText(how, text); // keeps its last words while fading out
      setClass(how, 'gone', !show); setClass(how, 'warn', warn);
      setText(value, read);
    },
  };
}
