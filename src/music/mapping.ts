/** Pure gesture -> parameter functions. No Three.js, and no state but the seat. */
import type { ScaleName, ScreenInfo, Vec3, ViewName } from '../core/types';
import { clamp, invLerp, lerp, remap, smoothstep } from '../core/math';
import { effectiveEye, HAND_Z_NEUTRAL, NEUTRAL_EYE, unprojectFrom } from '../core/projection';
import { softSnap } from '../core/scales';

/** Where hands are put into the room from: the user's seat, or straight ahead with the camera picture. Set once per frame. */
const seat: Vec3 = { ...NEUTRAL_EYE };
export const setSeat = (at: Readonly<Vec3> | undefined, parallax: number): void => { effectiveEye(at ?? NEUTRAL_EYE, parallax, seat); };
/** World -> "stage" coordinates: what the point covers on the glass from the seat, -1..1 at the window edges.
 *  Independent of depth and of head parallax, so pitch does not drift when the user leans or pushes a hand in. */
export function toStage(p: Vec3, s: ScreenInfo, out: { x: number; y: number }): void {
  const k = seat.z / Math.max(0.5, seat.z - p.z);
  out.x = ((seat.x + (p.x - seat.x) * k) * 2) / s.width;
  out.y = ((seat.y + (p.y - seat.y) * k) * 2) / s.height;
}
export const fromStage = (x: number, y: number, z: number, s: ScreenInfo, out: Vec3): Vec3 =>
  unprojectFrom(seat, (x * s.width) / 2, (y * s.height) / 2, z, out);

/** Where the user sees a world point in the window, in CSS pixels from the top-left corner. */
export function toPx(p: Vec3, eye: Vec3, s: ScreenInfo, out: { x: number; y: number }): void {
  const k = eye.z / Math.max(0.05, eye.z - p.z);
  out.x = (0.5 + (eye.x + (p.x - eye.x) * k) / s.width) * s.pxWidth;
  out.y = (0.5 - (eye.y + (p.y - eye.y) * k) / s.height) * s.pxHeight;
}
/** Distance between two stage points as a fraction of the window width. */
export const stageDistance = (ax: number, ay: number, bx: number, by: number, s: ScreenInfo): number =>
  Math.hypot((ax - bx) / 2, ((ay - by) / 2) * (s.height / s.width));

/** Signed 0..1 response with a flat centre: 0 inside `dead`, +-1 at `full`. */
export const deadzone = (v: number, dead: number, full: number): number =>
  Math.sign(v) * clamp((Math.abs(v) - dead) / (full - dead));

export const wrapAngle = (a: number): number => {
  while (a > Math.PI) a -= 2 * Math.PI;
  while (a < -Math.PI) a += 2 * Math.PI;
  return a;
};

/** 1 when pushed to the screen, about 0.6 at rest, 0 pulled right back. In the room that is away from the user (-z), in the
 *  mirrored camera picture it is toward the viewer (+z). */
export const pushAmount = (z: number, view: ViewName = 'room'): number => {
  const d = view === 'ar' ? HAND_Z_NEUTRAL - z : z - HAND_Z_NEUTRAL;
  return smoothstep(2.6, -2.2, d);
};

// ── strings ──────────────────────────────────────────────────────────
/** String length as a fraction of the window width: short = E5, almost the whole width = E2. */
const SHORT = 0.1, LONG = 0.8, TOP = 76, SPAN = 36;
export const lengthMidi = (l: number): number => TOP - (SPAN * (l - SHORT)) / (LONG - SHORT);
/** Speed of the plucking finger (window widths per second) -> velocity */
export const pluckVelocity = (speed: number): number => lerp(0.3, 1, smoothstep(0.1, 1.9, speed));

// ── voice ────────────────────────────────────────────────────────────
export const voiceDelay = (dist: number): number => 0.8 * smoothstep(0.34, 0.8, dist);
/** left height (stage) where another harmony voice joins; below the first there is none */
export const HARMONY_EDGES = [0.12, 0.4, 0.64] as const;
export const harmonyLevel = (y: number): number => remap(y, 0.05, 0.75, 0.35, 0.9);
/** right height: semitones, with a wide band of "as sung" in the middle */
export const PITCH_STEPS = [-12, -7, -5, 0, 5, 7, 12] as const;
export const PITCH_EDGES = [-0.74, -0.56, -0.38, 0.4, 0.58, 0.76] as const;
/** closing the right hand turns the voice into a robot; an open or relaxed one leaves it alone */
export const robotAmount = (openness: number): number => 1 - smoothstep(0.12, 0.6, openness);
export const formantShift = (roll: number): number => deadzone(-roll, 0.4, 1.2);

// ── stretch ──────────────────────────────────────────────────────────
export const STRETCH_MIN = 0.07;
export const STRETCH_MAX = 0.78;
export const STRETCH_SEMITONES = 36;
export const stretchBase = (key: number): number => 36 + key;
export const stretchMidi = (dist: number, key: number): number =>
  stretchBase(key) + STRETCH_SEMITONES * invLerp(STRETCH_MIN, STRETCH_MAX, dist);
/** Line tilt (radians, 0 = level) -> pitch bend in semitones. Holding the string roughly level never detunes it. */
export const tiltBend = (tilt: number): number => {
  const v = deadzone(tilt, 0.3, 1.15);
  return Math.sign(v) * v * v * 2;
};
/** Finger curl -> how "open" that finger is, with flat ends so fully in / fully out are easy to hit. */
export const fingerOpen = (curl: number): number => smoothstep(0.22, 0.78, 1 - curl);

// ── harmonics ────────────────────────────────────────────────────────
export const harmonicBase = (key: number): number => (key > 7 ? 24 : 36) + key;
export const harmonicRoot = (y: number, key: number, scale: ScaleName, snap: number): number =>
  softSnap(harmonicBase(key) + 24 * invLerp(-0.42, 0.72, y), key, scale, snap);
export const DETENT_DISTANCE = 0.42;
/** Palm distance -> partial stretch 0.6..1.6, with a flat magnetic zone at exactly 1 (natural harmonics). */
export function partialStretch(dist: number): number {
  const v = dist - DETENT_DISTANCE, dead = 0.055;
  if (Math.abs(v) <= dead) return 1;
  const t = v > 0 ? clamp((v - dead) / 0.28) : clamp((-v - dead) / 0.22);
  const e = t * (0.35 + 0.65 * t);
  return v > 0 ? 1 + 0.6 * e : 1 - 0.4 * e;
}
/** Partial slot for a finger: left pinky..thumb = 0..4, right thumb..pinky = 5..9, i.e. low -> high from left to right. */
export const partialSlot = (right: boolean, finger: number): number => (right ? 5 + finger : 4 - finger);

// ── time ─────────────────────────────────────────────────────────────
/** Distance at which time stands still for a grab that started at d0. */
export const freezeDistance = (d0: number): number => Math.max(d0 + 0.12, Math.min(0.84, Math.max(d0 * 2.3, d0 + 0.26)));
/** Pulling the ribbon wider plays it slower (width x2 = half speed) until it freezes; squeezing plays it faster. */
export function timeSpeed(dist: number, d0: number): number {
  const r = dist / Math.max(0.02, d0);
  if (Math.abs(r - 1) < 0.07) return 1;
  if (r > 1) return ((1.07 / r) * (1 - smoothstep(0.72, 1, invLerp(d0, freezeDistance(d0), dist))));
  return 1 + 2.5 * clamp((0.93 - r) / 0.75);
}
/** Height change since the grab -> semitones, locked to scale steps. Zero has a wide plateau. */
export function timePitch(dy: number, key: number, scale: ScaleName, snap: number): number {
  const semis = clamp(deadzone(dy, 0.09, 1.1) * 24, -24, 24);
  return clamp(softSnap(60 + key + semis, key, scale, snap) - (60 + key), -24, 24);
}
export const grainSize = (roll: number): number => clamp(0.11 * 2 ** (deadzone(roll, 0.12, 1.3) * 2.4), 0.02, 0.4);

// ── sculpt ───────────────────────────────────────────────────────────
export const EQ_CENTRES = [60, 150, 350, 800, 1800, 4000, 8000, 14000] as const;
export const EQ_NAMES = ['60', '150', '350', '800', '1.8k', '4k', '8k', '14k'] as const;
export const DB_MIN = -24;
export const DB_MAX = 18;
/** Hz -> 0..1 on the analyser's log axis (40 Hz..16 kHz). */
export const freqAxis = (hz: number): number => Math.log(hz / 40) / Math.log(400);
const EQ_AXIS = EQ_CENTRES.map(freqAxis);
/** 0..1 log axis -> fractional EQ band 0..7. */
export function axisBand(t: number): number {
  if (t <= EQ_AXIS[0]) return 0;
  for (let i = 1; i < 8; i++) if (t <= EQ_AXIS[i]) return i - 1 + (t - EQ_AXIS[i - 1]) / (EQ_AXIS[i] - EQ_AXIS[i - 1]);
  return 7;
}
export const bandAxis = (i: number): number => EQ_AXIS[i];
/** How much band `i` follows when the terrain is pulled at fractional band `centre`. */
export const pullWeight = (i: number, centre: number): number => Math.exp(-((i - centre) ** 2) / 0.9);
/** Sideways travel (stage units) + twist (radians) of a two-hand pinch -> frequency shift in Hz. */
export function shiftHz(dx: number, twist: number): number {
  const v = clamp(deadzone(dx, 0.07, 0.75) - deadzone(twist, 0.18, 1.1), -1, 1);
  return Math.sign(v) * v * v * 900;
}

// ── beat ─────────────────────────────────────────────────────────────
/** Peak pinch-closing speed (strength/s) -> velocity. Slow, careful pinches still give a solid hit. */
export const pinchVelocity = (rate: number): number => lerp(0.45, 1, smoothstep(2, 16, rate));
/** What readout() says while the hands already show the same thing: the HUD must not repeat it, but learns that the instrument is in use. */
export const AT_HAND = ' ';
export const strikeVelocity = (speed: number): number => lerp(0.4, 1, smoothstep(1.2, 9, speed));
export const grooveDensity = (y: number): number => remap(y, -0.35, 0.7, 0, 1);

// ── arms ─────────────────────────────────────────────────────────────
/** Arm raise that only counts when the arm is also reaching: a bent arm playing at shoulder height stays low. */
export const armLift = (raise: number, extension: number): number =>
  raise > 0 ? raise * smoothstep(0.4, 0.72, extension) : raise;
/** Without a visible arm only a palm at the very top of the picture counts as raised. */
export const handLift = (y: number): number => clamp(y * 0.7, -1, 1);
