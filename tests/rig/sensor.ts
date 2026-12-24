/**
 * Camera + hand model: turns true joints into what MediaPipe would report, a while later.
 *
 * The error sizes come from MediaPipe's own output on the rendered clips (dev/tracking-clip.ts), compared joint by joint
 * with the known truth: 2300 hands, tests/out/tracking/raw-*.json. All in palm lengths (9 cm; 165 px at 46 cm):
 *   fixed offset per joint     image 0.04, depth 0.35    metric 0.09, depth 0.11
 *   slow wander (about 0.3 s)  open 0.022 / depth 0.05   closed 0.045 / depth 0.08
 *   frame-to-frame jitter      open 0.006 / depth 0.013  closed 0.014 / depth 0.028
 *   touching fingertips read 0.3 to 0.45 apart instead of 0.14, and arrive there about two frames late
 *   hands over each other: the one behind is missing for as long as they overlap
 *   hands side by side (clip of two pinching hands 1.3 to 4 palm lengths apart, 750 pictures): up to 2.3 lengths one of
 *   them is lost 0.6 times a second and comes back at 1.6 a second, a tenth of the labels are wrong; from 2.9 on neither
 *   a moving hand (four clips of drags, 800 pictures): what counts is how far it moved since the last picture, in palm
 *   lengths. At 0.1 nothing, at 0.2 it is missed in 15 % and a closed pinch reads open in 40 %, at 0.35 in 35 % and 85 %
 * A webcam picture of a real hand in room light is worse than a rendering, hence USUAL.grain.
 */
import type { Side } from '../../src/core/types';
import type { RawFace, RawHand } from '../../src/tracking/protocol';
import { PALM, PALM_M } from './hand';
import type { Rng } from './rng';

/** A webcam. The app is never told which one it has: it goes on assuming 70 degrees. */
export interface Lens { w: number; h: number; /** across the picture, degrees */ fov: number; /** it looks up by this many degrees, as in the lid of a laptop; negative: down from a monitor */ up?: number; /** metres by which the user sits higher than usual, seen from the camera: about 0.15 for a lid, less than 0 for a monitor */ high?: number; /** seconds a picture is exposed */ exposure?: number; /** size of the model's mistakes */ grain?: number }
const USUAL: Required<Lens> = { w: 1280, h: 720, fov: 70, up: 0, high: 0, exposure: 0.025, grain: 1.3 };
/** What the app assumes. */
export const FOV = 70;
let lens = USUAL;
/** Picture size and focal length in pixels of the camera in use. */
export let CW = USUAL.w, CH = USUAL.h, FOCAL = 0;
let sinUp = 0, cosUp = 1;
/** Changes the camera, for everything that follows in this process. */
export function useLens(l?: Partial<Lens>) {
  lens = { ...USUAL, ...l }; CW = lens.w; CH = lens.h; FOCAL = CW / 2 / Math.tan((lens.fov * Math.PI) / 360);
  sinUp = Math.sin((lens.up * Math.PI) / 180); cosUp = Math.cos((lens.up * Math.PI) / 180);
}
useLens();

export interface Condition { name: string; /** hand results per second */ rate: number; /** capture to arrival, ms: mean and spread */ delay: [number, number]; /** frames drawn per second */ app: number; /** no camera mistakes at all */ ideal?: boolean; lens?: Partial<Lens> }
export const CONDITIONS: readonly Condition[] = [
  { name: '30/s', rate: 30, delay: [38, 6], app: 60 },
  { name: '20/s', rate: 20, delay: [70, 14], app: 60 },
  { name: '12/s', rate: 12, delay: [115, 25], app: 30 },
  { name: '7/s', rate: 7, delay: [185, 40], app: 30 },
  // Only with --ideal: what still fails here is the app's rule or the rig's script, not the tracking.
  { name: 'ideal', rate: 60, delay: [15, 1], app: 60, ideal: true },
  // Only with --cameras: the same people and gestures in front of other webcams. A dim room makes most of them slow and blurred.
  { name: 'usual', rate: 30, delay: [45, 8], app: 60, lens: {} },
  { name: 'narrow', rate: 30, delay: [45, 8], app: 60, lens: { w: 1280, h: 720, fov: 54 } },
  { name: 'wide', rate: 30, delay: [45, 8], app: 60, lens: { w: 1280, h: 720, fov: 92 } },
  { name: '4:3', rate: 30, delay: [45, 8], app: 60, lens: { w: 640, h: 480, fov: 58, grain: 1.5 } },
  { name: 'lid', rate: 30, delay: [45, 8], app: 60, lens: { w: 1280, h: 720, fov: 76, up: 14, high: 0.15 } },
  { name: 'above', rate: 30, delay: [45, 8], app: 60, lens: { w: 1280, h: 720, fov: 70, up: -14, high: -0.13 } },
  { name: 'dim', rate: 15, delay: [75, 12], app: 60, lens: { w: 1280, h: 720, fov: 74, exposure: 0.06, grain: 1.9 } },
];
/** A hand at one moment. joints: user frame, third value = distance from the camera (hand.ts). */
export interface Seen { side: Side; joints: Float64Array }

/** Camera pixel (raw, not mirrored) of a point in the user frame: the user's right is on the LEFT of the raw picture. */
export const toImage = (x: number, y: number, dist: number, o: { u: number; v: number }) => { y += lens.high; const d = dist * cosUp + y * sinUp, h = y * cosUp - dist * sinUp; o.u = 0.5 - (x * FOCAL) / d / CW; o.v = 0.5 - (h * FOCAL) / d / CH; return o; };

/** The joints as the camera has them, along its own axes. */
function tilted(j: Float64Array) {
  if (!sinUp && !lens.high) return j;
  const o = new Float64Array(63);
  for (let i = 0; i < 63; i += 3) { o[i] = j[i]; const y = j[i + 1] + lens.high; o[i + 1] = y * cosUp - j[i + 2] * sinUp; o[i + 2] = j[i + 2] * cosUp + y * sinUp; }
  return o;
}
/** What an ideal model would say. */
export function perfect(s: Seen): RawHand {
  const j = tilted(s.joints), image = new Float32Array(63), world = new Float32Array(63);
  let cx = 0, cy = 0, cz = 0;
  for (let i = 0; i < 21; i++) { cx += j[i * 3] / 21; cy += j[i * 3 + 1] / 21; cz += j[i * 3 + 2] / 21; }
  for (let i = 0; i < 21; i++) {
    image[i * 3] = 0.5 - (j[i * 3] * FOCAL) / j[i * 3 + 2] / CW; image[i * 3 + 1] = 0.5 - (j[i * 3 + 1] * FOCAL) / j[i * 3 + 2] / CH; image[i * 3 + 2] = ((j[i * 3 + 2] - j[2]) * FOCAL) / j[2] / CW;
    world[i * 3] = -(j[i * 3] - cx); world[i * 3 + 1] = -(j[i * 3 + 1] - cy); world[i * 3 + 2] = j[i * 3 + 2] - cz;
  }
  return { image, world, label: s.side, score: 0.97 };
}

/** share of the errors in which a joint goes its own way, bending the finger */
const LOOSE = 0.22;
const TIPS = [4, 8, 12, 16, 20];
/** Errors of one hand: fixed + wandering + jitter, shared along each finger as in the measurements. */
class Fault {
  /** [fixed, slow, jitter] for hand, finger and joint; x y z image, x y z metric */
  private readonly fixed = new Float64Array(63 * 2); private readonly slowF = new Float64Array(6 * 6); private readonly slowJ = new Float64Array(63 * 2);
  readonly out = new Float64Array(63 * 2);
  private floor: number; private floorWander = 0; private scale: number; private scaleWander = 0;
  /** the shape the model still believes in */
  belief: Float64Array | null = null;
  constructor(private readonly rng: Rng) {
    // Whole fingers are off together: a straight finger stays straight, only somewhere else.
    for (let w = 0; w < 2; w++) for (let a = 0; a < 3; a++) {
      const S = w ? (a === 2 ? 0.09 : 0.07) : a === 2 ? 0.28 : 0.035, at = w * 63 + a; this.fixed[at] = rng.g() * S * 0.6;
      for (let f = 0; f < 5; f++) { const all = rng.g(); for (let q = 0; q < 4; q++) this.fixed[at + (1 + f * 4 + q) * 3] = S * ((0.45 + 0.3 * q) * all + LOOSE * rng.g()); }
    }
    this.floor = rng.between(0.06, 0.3); this.scale = rng.between(0.94, 1.06);
  }
  /** closed 0..1: how much of the hand hides itself. extra: blur, border, overlap. */
  step(dt: number, closed: number, extra: number) {
    const { rng, out, slowF, slowJ, fixed } = this, k = Math.exp(-dt / 0.3), n = Math.sqrt(1 - k * k), worse = (1 + 1.1 * closed) * lens.grain * extra, jit = (1 + 1.4 * closed) * lens.grain * extra;
    for (let i = 0; i < 36; i++) slowF[i] = slowF[i] * k + rng.g() * n;
    for (let i = 0; i < 126; i++) slowJ[i] = slowJ[i] * k + rng.g() * n;
    for (let w = 0; w < 2; w++) for (let a = 0; a < 3; a++) {
      const S = (a === 2 ? (w ? 0.05 : 0.08) : w ? 0.022 : 0.016) * worse, J = (a === 2 ? (w ? 0.013 : 0.03) : w ? 0.0062 : 0.005) * jit;
      const all = rng.g(), of = w * 18 + a * 6;
      for (let f = 0; f < 5; f++) {
        const fin = rng.g();
        for (let q = 0; q < 4; q++) {
          // The further out on the finger, the more it is off.
          const i = 1 + f * 4 + q, c = w * 63 + i * 3 + a, reach = 0.55 + 0.25 * q;
          out[c] = fixed[c] * (0.7 + 0.5 * closed) + S * (0.45 * slowF[of] + reach * (0.8 * slowF[of + 1 + f] + LOOSE * slowJ[c])) + J * (0.5 * all + reach * (0.75 * fin + 0.3 * rng.g()));
        }
      }
      const c = w * 63 + a; out[c] = fixed[c] + S * 0.6 * slowF[of] + J * (0.5 * all + 0.6 * rng.g());
    }
    this.floorWander = this.floorWander * k + rng.g() * n; this.scaleWander = this.scaleWander * k + rng.g() * n;
  }
  gap(d: number) { const f = Math.max(0.08, this.floor + 0.06 * this.floorWander); return d > 0.8 ? d : Math.sqrt(d * d + Math.max(0, f * f - 0.0196) * (1 - d / 0.8)); }
  get size() { return this.scale + 0.02 * this.scaleWander; }
}

export class Sensor {
  private readonly faults: Record<Side, Fault>; private readonly was: Record<Side, { u: number; v: number; t: number; lost: number } | null> = { left: null, right: null };
  /** lost beside the other hand, and not found again yet */
  private readonly away: Record<Side, boolean> = { left: false, right: false };
  /** counters for the report */
  asked = 0; missed = 0; outside = 0;
  constructor(private readonly rng: Rng, private readonly noisy = true) { this.faults = { left: new Fault(rng), right: new Fault(rng) }; }

  /** t: seconds. speed is taken from the movement since the last picture. */
  look(hands: readonly Seen[], t: number): RawHand[] {
    const found: { raw: RawHand; u: number; v: number; size: number; dist: number }[] = [], { rng } = this;
    const at = hands.map((h) => centre(h.joints));
    hands.forEach((h, k) => {
      this.asked++;
      const c = at[k], last = this.was[h.side], raw = perfect(h);
      let palmIn = 0, allIn = 0;
      for (let i = 0; i < 21; i++) { const u = raw.image[i * 3], v = raw.image[i * 3 + 1]; if (u > 0 && u < 1 && v > 0 && v < 1) { allIn++; if ((PALM as readonly number[]).includes(i)) palmIn++; } }
      // The model needs most of the palm in the picture.
      if (palmIn < 3 || allIn < 10) { this.outside++; this.was[h.side] = null; this.away[h.side] = false; return; }
      if (!this.noisy) { found.push({ raw, ...c }); return; }
      const dt = last ? Math.max(0.005, t - last.t) : 0.033, moved = last ? Math.hypot((c.u - last.u) * CW, (c.v - last.v) * CH) : 0, S = c.size;
      // Movement smears the hand over the exposure (about 1/40 s indoors) and shifts it inside the crop the model looks at.
      const blur = ((moved / dt) * lens.exposure) / S, shift = moved / S;
      const other = at.find((_, i) => i !== k), sep = other ? (2 * Math.hypot((c.u - other.u) * CW, (c.v - other.v) * CH)) / (S + other.size) : 9, over = Math.max(0, 1 - sep / 1.05), beside = Math.min(1, Math.max(0, (2.9 - sep) / 0.6));
      this.was[h.side] = { u: c.u, v: c.v, t, lost: 0 };
      let gone = rng.u() < 0.002 + 0.5 * sig((blur - 0.75) / 0.12) + Math.min(0.75, 1.3 * Math.max(0, shift - 0.1));
      // Overlapping hands: the one behind disappears, until they part.
      if (over > 0 && other && c.dist > other.dist && rng.u() < 0.92) gone = this.away[h.side] = true;
      // Side by side it may be lost as well, and is then only found again after a while.
      else if (this.away[h.side]) { if (rng.u() < 1 - Math.exp(-dt * (beside > 0 ? 1.6 : 6))) this.away[h.side] = false; else gone = true; }
      else if (beside > 0 && !this.away[h.side === 'left' ? 'right' : 'left'] && rng.u() < 1 - Math.exp(-dt * 0.3 * beside)) gone = this.away[h.side] = true;
      if (last && last.lost > 0 && rng.u() < 0.25) gone = true;
      if (allIn < 16 && rng.u() < 0.35) gone = true;
      // A fist has little to recognise: on the clips a quarter of them were missed, and a drawn fist is a hard one.
      if (rolled(h.joints) && rng.u() < 0.07) gone = true;
      if (gone) { this.missed++; this.was[h.side]!.lost = 1; return; }
      this.spoil(raw, h, this.faults[h.side], dt, S, rng.u() < Math.min(0.9, 3 * (shift - 0.07)) ? rng.between(0.2, 0.5) : 0, 1 + 1.6 * Math.min(1, blur) + 1.5 * Math.max(0, over) + (allIn < 21 ? 0.8 : 0) + (last ? 0 : 1.2));
      // The label rarely flips, more often when the hand is seen from the edge or lies over the other one.
      const j = h.joints, edge = Math.abs(j[17 * 3] - j[5 * 3]) / PALM_M < 0.25;
      if (rng.u() < (edge ? 0.06 : 0.002) + (over > 0 ? 0.25 : 0.1 * beside)) raw.label = h.side === 'left' ? 'right' : 'left';
      raw.score = Math.min(0.999, Math.max(0.5, 0.97 - 0.3 * Math.max(0, over) - 0.1 * Math.min(1, blur) + 0.03 * rng.g()));
      found.push({ raw, ...c });
    });
    if (this.noisy && rng.u() < 0.5) found.reverse();
    return found.map((f) => f.raw);
  }

  /** apart: how far the model tears thumb and index finger apart this time, palm lengths */
  private spoil(raw: RawHand, h: Seen, f: Fault, dt: number, S: number, apart: number, extra: number) {
    const j = h.joints, { image: im, world: w } = raw;
    let bent = 0;
    for (const i of [8, 12, 16, 20]) bent += Math.max(0, 1 - Math.hypot(j[i * 3] - j[(i - 3) * 3], j[i * 3 + 1] - j[(i - 3) * 3 + 1], j[i * 3 + 2] - j[(i - 3) * 3 + 2]) / (0.8 * PALM_M)) / 4;
    const tip = Math.hypot(j[12] - j[24], j[13] - j[25], j[14] - j[26]) / PALM_M;
    // Fingers pointing at the camera hide behind their own tips; a hand seen from its edge hides half of itself.
    const wide = Math.hypot(j[17 * 3] - j[5 * 3], j[17 * 3 + 1] - j[5 * 3 + 1]) / Math.hypot(j[17 * 3] - j[5 * 3], j[17 * 3 + 1] - j[5 * 3 + 1], j[17 * 3 + 2] - j[5 * 3 + 2]);
    const closed = Math.min(1.6, bent + Math.max(0, 0.7 - tip) * 1.1 + Math.max(0, 0.6 - wide) * 1.5);
    f.step(dt, closed, extra);
    // The shape follows the real one with a short lag, longer where fingertips hide each other.
    const old = f.belief, now = Float64Array.from(w), k = old ? 1 - Math.exp(-dt / (tip < 0.7 ? 0.035 : 0.012)) : 1;
    if (old) for (let i = 0; i < 63; i++) now[i] = old[i] + (w[i] - old[i]) * k;
    f.belief = Float64Array.from(now);
    // Touching fingertips are never reported as touching: both are pushed apart along the line between them.
    for (const q of TIPS.slice(1)) {
      const a = 12, b = q * 3, dx = now[a] - now[b], dy = now[a + 1] - now[b + 1], dz = now[a + 2] - now[b + 2], d = Math.hypot(dx, dy, dz) / PALM_M;
      if (d > 0.8) continue;
      const add = ((f.gap(d) - d) / Math.max(0.05, d)) / 2;
      now[a] += dx * add; now[a + 1] += dy * add; now[a + 2] += dz * add; now[b] -= dx * add; now[b + 1] -= dy * add; now[b + 2] -= dz * add;
    }
    if (apart && tip < 0.4) { const l = Math.hypot(now[24] - now[15], now[25] - now[16], now[26] - now[17]) || 1; for (let a = 0; a < 3; a++) now[24 + a] += ((now[24 + a] - now[15 + a]) / l) * apart * PALM_M; }
    const size = f.size, px = S / PALM_M, o = f.out;
    for (let i = 0; i < 63; i++) {
      const a = i % 3, moved = now[i] - w[i], e = o[i] * 0.85 + o[63 + i] * 0.15;
      // Picture and metric points share their errors only partly.
      im[i] += (moved * px * (a === 2 ? 0.6 : 1) + e * S) / (a === 1 ? CH : CW);
      w[i] = (now[i] + (o[63 + i] * 0.9 + (a === 2 ? 0.1 : 0.25) * o[i]) * PALM_M) * size;
    }
  }
}
/** all four fingertips tucked in */
const rolled = (j: Float64Array) => [8, 12, 16, 20].every((i) => Math.hypot(j[i * 3] - j[(i - 3) * 3], j[i * 3 + 1] - j[(i - 3) * 3 + 1], j[i * 3 + 2] - j[(i - 3) * 3 + 2]) < 0.45 * PALM_M);
const sig = (x: number) => 1 / (1 + Math.exp(-x));
/** Palm centre in the picture and palm length in pixels, whatever way the hand is turned. */
function centre(j: Float64Array) {
  let x = 0, y = 0, d = 0; for (const i of PALM) { x += j[i * 3] / 5; y += j[i * 3 + 1] / 5; d += j[i * 3 + 2] / 5; }
  const o = toImage(x, y, d, { u: 0, v: 0 }), l = [5, 9, 17].reduce((s, i) => s + Math.hypot(j[i * 3] - j[0], j[i * 3 + 1] - j[1], j[i * 3 + 2] - j[2]), 0) / 3;
  return { u: o.u, v: o.v, size: (l * FOCAL) / d, dist: d };
}

/** The user's face straight in front of the camera, `dist` metres away, moved by x, y metres (user frame). */
export function face(x: number, y: number, dist: number, rng: Rng, noise = 1): RawFace {
  const image = new Float32Array(28), o = { u: 0, v: 0 }, n = () => rng.g() * 0.0004 * noise;
  // eye corners 45 mm either side; then per iris its centre and four rim points
  const put = (i: number, dx: number, dy: number) => { toImage(x + dx, y + dy, dist, o); image[i * 2] = o.u + n(); image[i * 2 + 1] = o.v + n(); };
  put(0, 0.0455, 0); put(1, 0.0165, 0); put(2, -0.0165, 0); put(3, -0.0455, 0);
  const R = 0.00585;
  for (const [at, sx] of [[4, 0.0315], [9, -0.0315]] as const) { put(at, sx, 0); put(at + 1, sx - R, 0); put(at + 2, sx, R); put(at + 3, sx + R, 0); put(at + 4, sx, -R); }
  // canonical face -> camera, centimetres, OpenGL axes, for the 63 degree lens MediaPipe assumes
  const k = (FOCAL / CH) * 2 * Math.tan((63 * Math.PI) / 360);
  const matrix = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -x * 100, y * 100 - 2.6, (-dist * 100) / k - 3.3, 1]);
  return { image, matrix, jawOpen: 0.05, smile: 0.1, browRaise: 0.1, blinkLeft: 0.1, blinkRight: 0.1 };
}
