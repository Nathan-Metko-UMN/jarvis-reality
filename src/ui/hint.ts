import { INSTRUMENTS, type AudioEngine, type FrameContext, type InstrumentName, type MusicMode } from '../core/types';
import { button } from './controls';
import { h, setClass, setText } from './dom';
import { FEEDBACK, HEADPHONES, micProblem } from './microphone';
import { eqActive } from './soundPanel';

/** Seconds of playing after which the how-to line of an instrument has done its job. */
const LEARNED = 4;
/** Seconds the headphone warning stays when the voice instrument is opened for the first time. */
const WARN = 7;

/** One quiet line below the pill: how to play the current instrument until it has been played, and its live readout. */
export function createHint(music: MusicMode, audio: AudioEngine) {
  const { voice } = audio;
  const how = h('span', { class: 'how' }), value = h('span', { class: 'value' }), eq = h('span', { class: 'lbl', title: 'The equaliser is shaping the sound. Make it flat again in the Sound panel.' }, 'EQ on');
  const again = button({ label: 'Try again', title: 'Ask for the microphone again', class: 'small', onclick: () => music.retryMicrophone() });
  const el = h('div', { class: 'hintline', role: 'status' }, how, again, value, eq);
  how.addEventListener('click', () => { if (!again.hidden) music.retryMicrophone(); });
  again.hidden = eq.hidden = true;
  const played = Object.fromEntries(INSTRUMENTS.map(i => [i, 0])) as Record<InstrumentName, number>;
  let warned = 0, clock = 0;
  return {
    el,
    update(ctx: FrameContext) {
      if ((clock += ctx.dt) < 0.1) return;
      const dt = clock, id = music.instrument, read = music.readout(); clock = 0;
      if (read) played[id] += dt;
      let text = music.hint(), warn = false, problem = '';
      if (id === 'voice') {
        problem = micProblem(voice.state) || (voice.feedback ? FEEDBACK : '');
        if (problem || warned < WARN) { text = problem || HEADPHONES; warn = true; }
        if (!problem) warned += dt;
      }
      const failed = problem !== '' && problem !== FEEDBACK, shaped = id !== 'sculpt' && eqActive(audio); // Sculpt shows its line
      if (again.hidden === failed) again.hidden = !failed;
      if (eq.hidden === shaped) eq.hidden = !shaped;
      const show = warn || (played[id] < LEARNED && !!text);
      if (show) setText(how, text); // keeps its last words while fading out
      setClass(how, 'gone', !show); setClass(how, 'warn', warn);
      setText(value, read);
    },
  };
}
