/** Line-art hand diagrams, generated from joint positions so every pose shares one style. */
type P = readonly [number, number];
export type Pose = 'open' | 'spread' | 'fist' | 'pinch' | 'middlePinch' | 'point' | 'three' | 'rock' | 'phone' | 'thumbsDown' | 'relaxed';

// Right hand as its owner sees it (thumb on the left), in a 100 x 120 box.
const BASE = { t: [40, 92], i: [35, 60], m: [47, 56], r: [59, 58], p: [70, 64] } as const satisfies Record<string, P>;
type F = keyof typeof BASE;
const WIDTH: Record<F, number> = { t: 12, i: 11, m: 11.5, r: 11, p: 9.5 };
const STRAIGHT: Record<F, P[]> = {
  t: [BASE.t, [25, 79], [12, 65]], i: [BASE.i, [31, 40], [28, 21]], m: [BASE.m, [46.5, 33], [46, 12]],
  r: [BASE.r, [62, 36], [64, 17]], p: [BASE.p, [77, 48], [82, 33]],
};
const RELAXED: Record<F, P[]> = {
  t: [BASE.t, [26, 80], [17, 66]], i: [BASE.i, [30, 43], [29, 29]], m: [BASE.m, [47, 36], [49, 20]],
  r: [BASE.r, [63, 40], [66, 25]], p: [BASE.p, [78, 51], [83, 38]],
};
const FOLD: Record<F, [P, P]> = {
  t: [[31, 82], [53, 79]], i: [[36, 58], [38, 73]], m: [[47.5, 55], [48, 74]], r: [[59, 57], [58, 74]], p: [[69, 63], [67, 75]],
};
type Spec = { fold?: F[]; own?: Partial<Record<F, P[]>>; rest?: Record<F, P[]>; tips?: P[]; turn?: number };
const POSES: Record<Pose, Spec> = {
  open: {}, relaxed: { rest: RELAXED },
  spread: { own: { t: [BASE.t, [21, 82], [3, 73]], i: [BASE.i, [27, 41], [18, 23]], m: [BASE.m, [45, 33], [42, 12]], r: [BASE.r, [66, 37], [72, 18]], p: [BASE.p, [83, 51], [95, 39]] } },
  fist: { fold: ['i', 'm', 'r', 'p', 't'] },
  pinch: { rest: RELAXED, own: { t: [BASE.t, [24, 81], [16, 64]], i: [BASE.i, [21, 45], [14, 59]] }, tips: [[15, 61]] },
  middlePinch: { rest: RELAXED, own: { t: [BASE.t, [25, 81], [21, 65]], m: [BASE.m, [37, 37], [22, 58]], i: [BASE.i, [24, 38], [18, 23]] }, tips: [[21.5, 61]] },
  point: { fold: ['m', 'r', 'p', 't'] },
  three: { fold: ['p', 't'] },
  rock: { fold: ['m', 'r', 't'] },
  phone: { fold: ['i', 'm', 'r'], own: { t: [BASE.t, [21, 83], [3, 76]], p: [BASE.p, [83, 51], [94, 39]] } },
  thumbsDown: { fold: ['i', 'm', 'r', 'p'], own: { t: [BASE.t, [22, 86], [3, 83]] }, turn: -90 },
};
const path = (pts: readonly P[]) => 'M' + pts.map(p => p.join(' ')).join('L');
const PALM = 'M36 62L47 58L59 60L69 65L66 92L62 104L43 104L38 92Z';

/** One hand as an SVG group centred on (0,0). side 'left' mirrors it. `glow` marks finger tips that matter. */
export function hand(pose: Pose, o: { x: number; y: number; scale?: number; side?: 'left' | 'right'; turn?: number; glow?: F[]; dim?: boolean }): string {
  const s = POSES[pose], folded = new Set(s.fold), order: F[] = ['p', 'r', 'm', 'i', 't'];
  const line = (f: F) => s.own?.[f] ?? (s.rest ?? STRAIGHT)[f];
  const up = order.filter(f => !folded.has(f));
  // Outline first, fill second: overlapping strokes merge into one clean silhouette.
  const shape = (cls: string, grow: number) =>
    `<g class="${cls}"><path d="${PALM}" stroke-width="${10 + grow}"/><path d="M53 100V116" stroke-width="${20 + grow}" stroke-linecap="butt"/>` +
    up.map(f => `<path d="${path(line(f))}" stroke-width="${WIDTH[f] + grow}"/>`).join('') + '</g>';
  const over = order.filter(f => folded.has(f)).map(f =>
    `<path class="ho" d="${path(FOLD[f])}" stroke-width="${WIDTH[f] + 3}"/><path class="hf" d="${path(FOLD[f])}" stroke-width="${WIDTH[f]}"/>`).join('');
  const dots = [...(s.tips ?? []), ...(o.glow ?? []).map(f => folded.has(f) ? FOLD[f][1] : line(f).at(-1)!)]
    .map(p => `<circle class="tip" cx="${p[0]}" cy="${p[1]}" r="4"/>`).join('');
  const k = o.scale ?? 1, turn = (s.turn ?? 0) + (o.turn ?? 0);
  return `<g class="hand${o.dim ? ' dim' : ''}" transform="translate(${o.x} ${o.y}) scale(${o.side === 'left' ? -k : k} ${k}) rotate(${turn}) translate(-50 -66)">${shape('ho', 3)}${shape('hf', 0)}${over}${dots}</g>`;
}
/** Motion arrow; heads at the end, or at both ends. */
export function arrow(d: string, both = false): string {
  return `<path class="arr" d="${d}" marker-end="url(#jr-ah)"${both ? ' marker-start="url(#jr-ah)"' : ''}/>`;
}
export const markerDefs = `<svg class="defs" aria-hidden="true"><defs><marker id="jr-ah" viewBox="0 0 10 10" refX="6" refY="5" markerWidth="5.500" markerHeight="5.500" orient="auto-start-reverse"><path d="M1.500 1.500 7 5l-5.500 3.500" fill="none" stroke="#ffffff" stroke-width="1.800" stroke-linecap="round" stroke-linejoin="round"/></marker></defs></svg>`;
export const diagram = (inner: string, label: string) => `<svg class="diagram" viewBox="0 0 200 110" role="img" aria-label="${label}">${inner}</svg>`;

const L = 'left' as const;
const dash = (d: string) => `<path class="thin" d="${d}"/>`, mark = (d: string) => `<path class="arr" d="${d}"/>`;
const two = (a: Pose, b: Pose, opt: { gap?: number; y?: number; ta?: number; tb?: number; glowL?: F[]; glowR?: F[]; scale?: number } = {}) => {
  const g = opt.gap ?? 58, y = opt.y ?? 58, scale = opt.scale ?? 0.62;
  return hand(a, { x: 100 - g, y, scale, side: L, turn: opt.ta, glow: opt.glowL }) + hand(b, { x: 100 + g, y, scale, turn: opt.tb, glow: opt.glowR });
};
const cube = (x: number, y: number, r: number) => {
  const a = r * 0.866, b = r / 2;
  return `<path class="obj" d="M${x} ${y - r}l${a} ${b}v${r}l${-a} ${b}l${-a} ${-b}v${-r}zM${x - a} ${y - b}l${a} ${b}l${a} ${-b}M${x} ${y}v${r}"/>`;
};
const ends = (x0: number, y0: number, x1: number, y1: number) =>
  `<path class="string" d="M${x0} ${y0}L${x1} ${y1}"/>` + [[x0, y0], [x1, y1]].map(([x, y]) => `<path class="end" d="M${x} ${y - 5}l5 5-5 5-5-5z"/>`).join('');
/** Three cells of the loop box with a hand pinching at the middle one. */
const loops = (extra: string, cls = '', pose: Pose = 'pinch') => [20, 55, 90].map((y, i) => `<circle class="cell ${i === 1 ? cls : ''}" cx="120" cy="${y}" r="14"/>`).join('')
  + hand(pose, { x: 158, y: 60, scale: 0.72 }) + extra;

/** All gesture pictures of the help. */
export const PICTURES = {
  grab: diagram(cube(66, 52, 22) + hand('pinch', { x: 112, y: 62, scale: 0.8 }) + arrow('M148 26C168 32 178 46 176 66'), 'Pinch next to an object and move it'),
  scale2: diagram(cube(100, 52, 20) + two('pinch', 'pinch', { gap: 44 }) + arrow('M34 20 14 14') + arrow('M166 20 186 14'), 'Pinch with both hands and pull apart'),
  moveScene: diagram(dash('M20 96 60 74H140L180 96M60 74 72 62H128L140 74') + two('pinch', 'pinch', { gap: 46, y: 46, scale: 0.55 }) + arrow('M80 26H120', true), 'Pinch with both hands in empty space and move'),
  doublePinch: diagram(hand('pinch', { x: 66, y: 60, scale: 0.8 }) + mark('M31 45a13 13 0 0 0 0 22') + mark('M23 39a21 21 0 0 0 0 34') + `<circle class="obj" cx="142" cy="52" r="22"/><path class="thin" d="M142 30a10 22 0 0 0 0 44a10 22 0 0 0 0-44M120 52H164"/>`, 'Pinch twice quickly'),
  explode: diagram(two('spread', 'spread', { gap: 62 }) + cube(100, 26, 8) + cube(88, 52, 8) + cube(112, 52, 8) + cube(100, 78, 8), 'Spread both open hands apart'),
  remove: diagram(hand('thumbsDown', { x: 74, y: 50, scale: 0.8 }) + arrow('M62 84V102') + `<circle class="thin" cx="146" cy="50" r="17"/><path class="arr" d="M146 33a17 17 0 1 1-16 11"/>` + '<path class="obj" d="m140 44 12 12M152 44l-12 12"/>', 'Hold a thumbs down'),
  throw: diagram(hand('open', { x: 48, y: 62, scale: 0.74, turn: 18 }) + dash('M84 58 112 46M88 72 116 60M82 44 104 34') + cube(146, 38, 16) + arrow('M166 30 188 20'), 'Let go while moving'),
  look: diagram('<path class="obj" d="M52 8H148V58H52z"/>' + cube(100, 34, 13) + '<circle class="obj" cx="100" cy="84" r="12"/><path class="obj" d="M78 112c2-12 12-15 22-15s20 3 22 15"/>' + arrow('M80 84H54') + arrow('M120 84H146') + dash('M92 74 62 58M108 74 138 58'), 'Lean your head to look around'),
  stringMake: diagram(ends(56, 54, 144, 54) + two('pinch', 'pinch', { gap: 68 }) + arrow('M24 100H8') + arrow('M176 100H192'), 'Pinch with both hands and pull apart'),
  stringPluck: diagram(ends(20, 40, 180, 40) + hand('point', { x: 112, y: 76, scale: 0.7 }) + arrow('M64 78C60 56 60 40 66 18'), 'Swipe a finger through the string'),
  stringTune: diagram(ends(20, 46, 118, 46) + hand('pinch', { x: 142, y: 53, scale: 0.7 }) + arrow('M100 88H64', true), 'Pinch an end of the string and stretch it'),
  stringMove: diagram(ends(20, 46, 180, 46) + hand('pinch', { x: 124, y: 53, scale: 0.7 }) + arrow('M66 76V104', true) + arrow('M52 90H80', true), 'Pinch the middle of the string and move it'),
  stringDelete: diagram(dash('M20 46H180') + hand('fist', { x: 100, y: 58, scale: 0.72 }) + mark('m160 70 14 14M174 70l-14 14'), 'Close a fist on the string'),
  chords: diagram(two('three', 'point', { gap: 46, scale: 0.74 }) + arrow('M100 88V26', true), 'The fingers you hold up choose the chord'),
  stretch: diagram(two('pinch', 'pinch', { gap: 66 }) + '<path class="wave" d="M64 54C72 28 80 28 88 54S104 80 112 54S128 28 136 54"/>' + arrow('M22 98H8') + arrow('M178 98H192'), 'Pinch both hands and pull the wave'),
  voice: diagram(two('open', 'open', { gap: 62, scale: 0.6 }) + dash('M66 56H134') + arrow('M8 76V34', true) + arrow('M192 76V34', true) + '<path class="obj" d="M94 74a6 6 0 0 1 12 0v10a6 6 0 0 1-12 0z"/><path class="thin" d="M88 84a12 12 0 0 0 24 0M100 96v8"/>', 'Sing, and shape your voice with both hands'),
  harmonics: diagram(two('spread', 'spread', { gap: 50, y: 66, glowL: ['t', 'i', 'm', 'r', 'p'], glowR: ['t', 'i', 'm', 'r', 'p'], scale: 0.58 }) + '<path class="wave thinw" d="M15 14V4M32 14V8M100 14V2M168 14V7M185 14V4"/>', 'Every finger is an overtone'),
  time: diagram(two('fist', 'fist', { gap: 68 }) + '<path class="wave" d="M66 50v8M74 40v28M83 32v44M92 44v20M101 36v36M110 46v16M118 38v32M127 47v14M135 51v6"/>' + arrow('M20 98H8') + arrow('M180 98H192'), 'Make fists and pull time apart'),
  sculpt: diagram('<path class="wave" d="M8 92C34 92 40 78 58 78S78 40 98 40s18 44 44 44 26 8 50 8"/>' + hand('pinch', { x: 124, y: 46, scale: 0.68 }) + arrow('M76 44V18', true), 'Pinch the spectrum and pull it'),
  beat: diagram(hand('pinch', { x: 142, y: 60, scale: 0.78, glow: ['m', 'r', 'p'] }) + hand('open', { x: 56, y: 62, scale: 0.62, side: L }) + arrow('M12 78V28', true), 'Tap fingers on the thumb to drum'),
  loopTap: diagram(loops('', 'rec'), 'Pinch a loop cell'),
  loopHold: diagram(loops(mark('M120 55m0-14a14 14 0 1 1-13 9')), 'Hold the pinch to clear'),
  loopDrag: diagram(loops(arrow('M96 55H40', true), 'on'), 'Pinch and drag sideways for volume'),
  loopDub: diagram(loops(mark('M120 49v12M114 55h12'), 'on', 'middlePinch'), 'Pinch with the middle finger to overdub'),
  drop: diagram(two('fist', 'fist', { gap: 42, y: 44, scale: 0.56 }) + arrow('M18 84V22') + arrow('M182 22V84') + '<path class="wave thinw" d="M88 92 96 74 104 92 112 74"/>', 'Raise both arms, then drop them'),
  swipeSide: diagram(hand('open', { x: 44, y: 60, scale: 0.62, turn: -12, dim: true }) + hand('open', { x: 158, y: 60, scale: 0.72, turn: 10 }) + arrow('M70 34C92 24 108 24 128 34'), 'Swing an open hand to one side'),
  swipeMusic: diagram(['M8 34h40v44H8z', 'M152 34h40v44h-40z'].map(d => `<path class="obj" d="${d}"/>`).join('') + hand('open', { x: 100, y: 58, scale: 0.72 }) + arrow('M70 20H36') + arrow('M130 20H164'), 'Left for the next instrument, right for the one before'),
  swipeBoth: diagram(hand('open', { x: 40, y: 64, scale: 0.6, side: L, turn: 8 }) + hand('open', { x: 128, y: 64, scale: 0.6, turn: 8 }) + arrow('M28 16H84') + arrow('M116 16H172'), 'Swing both open hands the same way'),
  swipeUp: diagram(hand('open', { x: 100, y: 68, scale: 0.72 }) + arrow('M150 92V22'), 'Swing one open hand up'),
  switchInst: diagram(hand('rock', { x: 52, y: 60, scale: 0.74, glow: ['i', 'p'] }) + hand('phone', { x: 144, y: 60, scale: 0.74, glow: ['t', 'p'] }), 'Rock sign and phone sign'),
} as const;
export type PictureName = keyof typeof PICTURES;
