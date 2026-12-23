/** Chords and harmony voices of the current key. Pure functions on midi numbers. */
import type { ScaleName } from '../core/types';
import { NOTE_NAMES, SCALES, snapMidi } from '../core/scales';

type Quality = 'major' | 'minor';
/** [semitones above the key, quality] for the shapes 1..5 fingers, rock, pinky. Counting 1-2-3-4 already is a song. */
const DEGREES: Record<'major' | 'minor' | 'dorian' | 'phrygian', readonly (readonly [number, Quality])[]> = {
  major: [[0, 'major'], [7, 'major'], [9, 'minor'], [5, 'major'], [2, 'minor'], [4, 'minor'], [10, 'major']],
  minor: [[0, 'minor'], [8, 'major'], [3, 'major'], [10, 'major'], [5, 'minor'], [7, 'minor'], [7, 'major']],
  dorian: [[0, 'minor'], [5, 'major'], [10, 'major'], [3, 'major'], [7, 'minor'], [2, 'minor'], [7, 'major']],
  phrygian: [[0, 'minor'], [1, 'major'], [3, 'major'], [10, 'minor'], [8, 'major'], [5, 'minor'], [0, 'major']],
};
/** The seven-note scale behind each selectable one: chords and thirds need it. */
const PARENT: Record<ScaleName, keyof typeof DEGREES> = {
  minorPentatonic: 'minor', majorPentatonic: 'major', minor: 'minor', major: 'major', dorian: 'dorian', phrygian: 'phrygian', chromatic: 'minor',
};
export const SHAPES = 7;

export interface Chord {
  name: string; short: string;
  /** left hand: low and open */ low: readonly number[];
  /** right hand: close, an octave higher */ high: readonly number[];
  /** for the robot voice */ carrier: readonly number[];
}
export function chordsOf(key: number, scale: ScaleName): Chord[] {
  return DEGREES[PARENT[scale]].map(([semi, quality]) => {
    const pc = (key + semi) % 12, third = quality === 'minor' ? 3 : 4, n = NOTE_NAMES[pc];
    const root = 40 + ((pc - 4 + 12) % 12); // E2..D#3
    // The right hand stays inside one octave: neighbouring chords share notes and move by small steps.
    const high = [0, third, 7].map(i => 60 + ((pc + i) % 12)).sort((a, b) => a - b);
    return { name: `${n} ${quality}`, short: quality === 'minor' ? `${n}m` : n, low: [root, root + 7, root + 12, root + 12 + third], high: [...high, high[0] + 12], carrier: [root + 12, ...high] };
  });
}

/** Steps up the scale for the 1st, 2nd, 3rd added voice: a third, a fifth, an octave. */
const VOICE_STEPS = [2, 4, 7] as const;
/** Semitones from the sung note to harmony voice `i`, staying in the key. */
export function harmonyInterval(sung: number, i: number, key: number, scale: ScaleName): number {
  const parent = PARENT[scale], steps = SCALES[parent], base = snapMidi(sung, key, parent);
  const at = steps.indexOf((((base - key) % 12) + 12) % 12), to = at + VOICE_STEPS[i];
  return steps[to % 7] + 12 * Math.floor(to / 7) - steps[at];
}
