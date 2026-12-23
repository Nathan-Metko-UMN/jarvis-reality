import type { ScaleName } from './types';
export const SCALES: Record<ScaleName, readonly number[]> = {
  minorPentatonic: [0, 3, 5, 7, 10], majorPentatonic: [0, 2, 4, 7, 9],
  minor: [0, 2, 3, 5, 7, 8, 10], major: [0, 2, 4, 5, 7, 9, 11],
  dorian: [0, 2, 3, 5, 7, 9, 10], phrygian: [0, 1, 3, 5, 7, 8, 10],
  chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
};
export const NOTE_NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'] as const;
export const midiToHz = (m: number) => 440 * 2 ** ((m - 69) / 12);
export const hzToMidi = (hz: number) => 69 + 12 * Math.log2(hz / 440);
export const noteName = (midi: number) => { const m = Math.round(midi); return NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1); };

/** Nearest scale note to a fractional midi note. */
export function snapMidi(midi: number, key: number, scale: ScaleName): number {
  const steps = SCALES[scale]; let best = midi, dist = Infinity;
  const base = Math.floor((midi - key) / 12) * 12 + key;
  for (let o = -12; o <= 12; o += 12) for (const s of steps) {
    const c = base + o + s, d = Math.abs(c - midi);
    if (d < dist) { dist = d; best = c; }
  }
  return best;
}
/** amount 0 = untouched, 1 = hard snap; between: plateaus around notes with glides between them. */
export function softSnap(midi: number, key: number, scale: ScaleName, amount: number): number {
  const n = snapMidi(midi, key, scale);
  if (amount >= 1) return n;
  const d = midi - n, w = 1 + amount * 6;
  return n + Math.sign(d) * Math.abs(d) * Math.min(1, Math.abs(d) ** (w - 1));
}
