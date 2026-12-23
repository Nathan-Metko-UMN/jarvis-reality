/**
 * Groove tables. Each step holds [density at which it appears, velocity]; 'generate' fades a step in from
 * a ghost note to its full velocity just above that density, so a hand moving the density never causes jumps.
 * Lanes: K kick, S snare, H hat, O open hat, C clap, T tom, R rim, X crash.
 */
interface Style { name: string; swing: number; lanes: Partial<Record<keyof typeof LANE, string>> }
const LANE = { K: 0, S: 1, H: 2, O: 3, C: 4, T: 5, R: 6, X: 7 };

// One "<density 0-9><velocity 0-9>" pair per step, '..' = never. Density d means it enters at about d / 10.
const STYLES: Style[] = [
  { name: 'House', swing: 0.12, lanes: {
    K: '09 .. .. .. 09 .. .. .. 09 .. .. .. 09 .. 83 ..',
    C: '.. .. .. .. 29 .. .. .. .. .. .. .. 29 .. .. 84',
    O: '.. .. 37 .. .. .. 37 .. .. .. 37 .. .. .. 37 ..',
    H: '55 74 .. 63 55 74 .. 63 55 74 .. 63 55 74 .. 63',
    T: '.. .. .. .. .. .. .. .. .. .. .. .. .. 94 95 96' } },
  { name: 'Techno', swing: 0, lanes: {
    K: '09 .. .. .. 09 .. .. .. 09 .. .. .. 09 .. .. 83',
    H: '53 43 .. 43 53 43 .. 43 53 43 .. 43 53 43 .. 43',
    O: '.. .. 28 .. .. .. 28 .. .. .. 28 .. .. .. 28 ..',
    C: '.. .. .. .. 48 .. .. .. .. .. .. .. 48 .. .. ..',
    T: '.. .. 74 .. .. 85 .. .. .. .. 75 .. .. 86 .. 95',
    S: '.. .. .. .. .. .. .. 92 .. .. .. .. .. 93 94 96' } },
  { name: 'Breakbeat', swing: 0.1, lanes: {
    K: '09 .. 38 .. .. .. .. .. .. .. 18 65 .. .. .. ..',
    S: '.. .. .. .. 09 .. .. 53 .. 43 .. .. 09 .. .. 74',
    H: '27 74 26 .. 27 84 26 .. 27 .. 26 .. 27 84 .. ..',
    O: '.. .. .. .. .. .. .. .. .. .. .. .. .. .. 57 ..',
    T: '.. .. .. .. .. .. .. .. .. .. .. .. .. .. 95 96' } },
  { name: 'Boom bap', swing: 0.55, lanes: {
    K: '09 .. .. 65 .. .. .. 37 .. .. 18 .. .. .. .. 85',
    S: '.. .. .. .. 09 .. .. .. .. 73 .. .. 09 .. .. 63',
    H: '27 .. 25 74 27 .. 25 .. 27 .. 25 74 27 .. .. ..',
    O: '.. .. .. .. .. .. .. .. .. .. .. .. .. .. 56 ..',
    R: '.. .. .. .. .. 84 .. .. .. .. .. .. .. 94 .. ..' } },
  { name: 'Trap', swing: 0, lanes: {
    K: '09 .. .. .. .. .. .. 48 .. .. 28 .. .. .. 67 ..',
    C: '.. .. .. .. .. .. .. .. 09 .. .. .. .. .. .. ..',
    S: '.. .. .. .. .. .. .. .. 58 .. .. .. .. .. .. 93',
    H: '17 65 17 54 17 65 17 54 17 65 17 54 17 .. 75 86',
    O: '.. .. .. .. .. .. .. .. .. .. .. .. .. 77 .. ..',
    T: '.. .. .. .. .. 94 .. .. .. .. .. 95 .. .. .. ..' } },
  { name: 'Halftime', swing: 0.15, lanes: {
    K: '09 .. .. 57 .. .. 38 .. .. .. 67 .. .. .. .. ..',
    S: '.. .. .. .. .. .. .. .. 09 .. .. .. .. 73 .. 84',
    H: '27 .. 25 .. 27 .. 25 63 27 .. 25 .. 27 .. .. 75',
    O: '.. .. .. .. .. .. .. .. .. .. .. .. .. .. 57 ..',
    T: '.. .. .. .. .. .. .. .. .. .. .. .. 86 .. 97 ..' } },
  { name: 'Electro', swing: 0, lanes: {
    K: '09 .. .. .. .. .. 28 .. .. .. 38 .. .. .. .. 75',
    S: '.. .. .. .. 09 .. .. .. .. .. .. .. 09 .. .. ..',
    C: '.. .. .. .. 47 .. .. .. .. .. .. .. 47 .. 84 ..',
    H: '27 65 26 65 27 65 .. .. 27 65 26 65 27 65 26 65',
    O: '.. .. .. .. .. .. 56 .. .. .. .. .. .. .. .. ..',
    T: '.. .. .. .. .. .. .. 85 .. 85 .. .. .. .. 96 97' } },
  { name: 'Drum & bass', swing: 0, lanes: {
    K: '09 .. .. .. .. .. .. .. .. .. 09 .. .. .. .. ..',
    S: '.. .. .. .. 19 .. .. 53 .. 63 .. .. 19 .. .. 74',
    H: '27 .. 25 44 27 .. 25 44 27 .. 25 44 27 .. .. 84',
    O: '.. .. .. .. .. .. .. .. .. .. .. .. .. .. 66 ..',
    T: '.. 95 .. .. .. .. .. .. .. .. .. 95 .. .. .. ..' } },
];

/** Order in which steps of equal density enter: strong positions first, spread over half a tenth. */
const ENTRY = [0, 8, 4, 12, 1, 9, 5, 13, 2, 10, 6, 14, 3, 11, 7, 15];
interface Hit { lane: number; step: number; at: number; vel: number }
const parsed: Hit[][] = STYLES.map(s => Object.entries(s.lanes).flatMap(([k, row]) =>
  row.split(' ').flatMap((c, step) => (c === '..' ? [] : [{ lane: LANE[k as keyof typeof LANE], step, at: +c[0] && +c[0] / 10 + ENTRY[step] / 320, vel: +c[1] / 9 }]))));
// A crash on the one marks the very top of the range in every style.
for (const h of parsed) h.push({ lane: LANE.X, step: 0, at: 0.92, vel: 0.75 });

export const STYLE_NAMES: readonly string[] = STYLES.map(s => s.name);
export const styleSwing = (style: number) => STYLES[style].swing;
export const styleIndex = (style: number) => {
  const n = STYLES.length, i = Math.round(style) || 0;
  return ((i % n) + n) % n;
};

/** Overwrites `pattern` (8 lanes x 16 steps). Deterministic; more density only ever adds or strengthens hits. */
export function fillPattern(pattern: Float32Array[], density: number, style: number): void {
  for (const lane of pattern) lane.fill(0);
  const d = Math.min(1, Math.max(0, density || 0));
  if (d < 0.01) return;
  for (const h of parsed[styleIndex(style)]) {
    if (d < h.at) continue;
    const grow = h.at === 0 ? 1 : 0.4 + 0.6 * Math.min(1, (d - h.at) / Math.min(0.08, 1 - h.at));
    // The whole groove leans in slightly as it gets busier.
    pattern[h.lane][h.step] = Math.min(1, h.vel * grow * (0.86 + 0.14 * d));
  }
}
