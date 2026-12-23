import { INSTRUMENTS, MAIN_INSTRUMENTS, type InstrumentName, type MusicMode } from '../core/types';
import { tile } from './controls';
import { h, setAttr, setClass } from './dom';
import type { Shell } from './shell';

export const INSTRUMENT_LABEL: Record<InstrumentName, string> = {
  strings: 'Strings', chords: 'Chords', stretch: 'Stretch', voice: 'Voice', time: 'Time', beat: 'Beat', harmonics: 'Harmonics', sculpt: 'Sculpt',
};

/** Choosing Voice while it is open asks for a microphone that was missing or blocked again. */
export function pickInstrument(music: MusicMode, id: InstrumentName) {
  if (id === 'voice' && music.instrument === id) music.retryMicrophone(); else music.instrument = id;
}

/** Left edge in music mode: one button per instrument, the last two behind "More". */
export function createDock(sh: Shell, music: MusicMode) {
  const btns = INSTRUMENTS.map((id, i) => tile(id, INSTRUMENT_LABEL[id], `${INSTRUMENT_LABEL[id]} (${i + 1})`, () => pickInstrument(music, id)));
  const more = tile('more', 'More', 'More instruments', () => { expanded = !expanded; sync(); });
  const el = h('nav', { class: 'column left dock', 'data-edge': 'left', 'aria-label': 'Instruments' }, ...btns, more);
  let expanded = false, shown: InstrumentName | '' = '';
  function sync() {
    const extra = INSTRUMENTS.indexOf(music.instrument) >= MAIN_INSTRUMENTS; // the one in use always stays visible
    btns.forEach((b, i) => {
      const on = INSTRUMENTS[i] === music.instrument;
      setClass(b, 'on', on); setAttr(b, 'aria-pressed', String(on));
      b.hidden = i >= MAIN_INSTRUMENTS && !expanded && !on;
    });
    more.hidden = extra && expanded;
    more.lastElementChild!.textContent = expanded ? 'Less' : 'More';
    sh.layoutChanged();
  }
  return {
    el,
    update() { if (music.instrument !== shown) { shown = music.instrument; sync(); } },
  };
}
