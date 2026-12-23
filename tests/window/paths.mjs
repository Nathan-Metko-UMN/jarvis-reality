// Head movements for the window test. Metres, seconds; origin = middle of the screen, x = the user's right, y = up, z = toward the user.
export const FPS = 30;
/** The number in every picture: so many blocks of so many pixels. */
export const BITS = 12, BLOCK = 24;
/** A 14 inch 16:10 laptop with the camera 7 mm above the picture, and where its user sits. */
export const LAPTOP = { inches: 14, px: [1440, 900], width: 14 * 0.0254 * 16 / Math.hypot(16, 10), height: 14 * 0.0254 * 10 / Math.hypot(16, 10), fov: 78 };
export const CAMERA = [0, LAPTOP.height / 2 + 0.007, 0];
/** FILM=name TILT=15: another film, by a camera that looks down by so many degrees, as on top of a monitor. */
export const FILM = process.env.FILM ?? 'head', TILT = Number(process.env.TILT ?? 0);
export const HOME = [0.01, 0.045, 0.55];
const add = (a, b) => a.map((v, i) => v + b[i]);
/** Places at rest, relative to HOME. */
export const PLACES = [[0, 0, 0], [-0.05, 0, 0], [-0.12, 0, 0], [0.05, 0, 0], [0.12, 0, 0], [0, 0.06, 0], [0, -0.05, 0], [0, 0, -0.12], [0, 0, 0.15], [-0.1, 0.04, -0.1], [0.1, -0.03, 0.12]];
const HOLD = 2.2, ease = x => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
/** Every movement gets the eye and the turn of the head at a time. */
export const MOVES = {
  'slow sway': [10, t => ({ d: [0.09 * Math.sin(2 * Math.PI * 0.25 * t), 0, 0] })],
  'sway': [8, t => ({ d: [0.08 * Math.sin(2 * Math.PI * 0.5 * t), 0.01 * Math.sin(2 * Math.PI * t), 0] })],
  'quick sway': [6, t => ({ d: [0.05 * Math.sin(2 * Math.PI * t), 0, 0] })],
  'up and down': [6, t => ({ d: [0, 0.04 * Math.sin(2 * Math.PI * 0.4 * t), 0] })],
  'lean in and out': [8, t => ({ d: [0, 0, -0.1 * Math.sin(2 * Math.PI * 0.25 * t)] })],
  'peek left and stay': [5, t => ({ d: [-0.12 * ease((t - 0.5) / 0.6), 0, 0] })],
  'come back': [4, t => ({ d: [-0.12 * (1 - ease((t - 0.5) / 0.6)), 0, 0] })],
  'small movements': [8, t => ({ d: [0.012 * Math.sin(1.9 * t) + 0.008 * Math.sin(4.3 * t + 1), 0.006 * Math.sin(2.7 * t + 2), 0.01 * Math.sin(1.3 * t)] })],
  // The eyes swing around the neck, 11 cm behind and 14 cm below them.
  'only turning the head': [6, t => { const a = 0.35 * Math.sin(2 * Math.PI * 0.4 * t); return { d: [0.11 * Math.sin(a), 0, 0.11 * (1 - Math.cos(a))], yaw: -a }; }],
  'only nodding': [6, t => { const a = 0.22 * Math.sin(2 * Math.PI * 0.4 * t); return { d: [0, 0.11 * Math.sin(-a) + 0.14 * (Math.cos(a) - 1), 0.11 * (1 - Math.cos(a)) - 0.14 * Math.sin(a)], pitch: a }; }],
};
/** { frames: [{ eye, yaw, pitch }], parts: [{ name, from, to }] } */
export function script() {
  const frames = [], parts = [];
  const part = (name, seconds, f) => { const from = frames.length; for (let i = 0; i < seconds * FPS; i++) { const p = f(i / FPS); frames.push({ eye: add(HOME, p.d).map(v => +v.toFixed(5)), yaw: +(p.yaw ?? 0).toFixed(4), pitch: +(p.pitch ?? 0).toFixed(4) }); } parts.push({ name, from, to: frames.length }); };
  part('start', 16, () => ({ d: [0, 0, 0] }));
  PLACES.forEach((p, i) => part(`place ${i}`, HOLD, t => { const q = PLACES[i - 1] ?? [0, 0, 0], k = ease(t / 0.7); return { d: p.map((v, a) => q[a] + (v - q[a]) * k) }; }));
  part('back', 2, t => { const q = PLACES.at(-1), k = 1 - ease(t / 0.8); return { d: q.map(v => v * k) }; });
  for (const [name, [s, f]] of Object.entries(MOVES)) { part(name, s, f); part('rest', 1.2, t => { const e = f(s), k = 1 - ease(t / 0.6); return { d: e.d.map(v => v * k), yaw: (e.yaw ?? 0) * k, pitch: (e.pitch ?? 0) * k }; }); }
  return { frames, parts };
}
