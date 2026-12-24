/** One hand of the user: filtering, recognition and the public HandState with its one-frame edges. */
import { clamp, damp, invLerp } from '../core/math';
import { effectiveEye, projectToScreen, unprojectFrom, unprojectNeutral, NEUTRAL_EYE } from '../core/projection';
import type { GestureName, HandState, PinchState, Quat, ScreenInfo, Side, Vec3, ViewName } from '../core/types';
import { Glide, OneEuro, OutlierGate, tune } from './filters';
import { createFeatures, measure, PALM_POINTS, type HandFeatures } from './handGeometry';
import { meetingPoint, synthesizeHand } from './handModel';

/** Thumb-to-fingertip distance / palm size. Touching tips measure 0.1 to 0.4, a relaxed hand 0.5 and more. */
const PINCH_ON = 0.38, PINCH_SURE = 0.29, PINCH_OFF = 0.46, PINCH_WIDE = 0.6;
/** How fast "how open it was" is forgotten, per second. */
const TOP_FALL = 0.4;
/** Below this the fingertip is tucked into the palm: a fist, not a pinch. */
const REACH_MIN = 0.55;
export const GRACE_MS = 200;
/** Seconds of evidence that change the gesture, and the most that one sighting counts: two always have to agree. */
const PROOF = 0.05, ONE_LOOK = 0.045;
const AXES = ['x', 'y', 'z'] as const;
const NAMES: readonly GestureName[] = ['none', 'open', 'fist', 'point', 'peace', 'three', 'four', 'thumbsUp', 'thumbsDown', 'rock', 'phone', 'pinch', 'gun'];

const newPinch = (): PinchState => ({ strength: 0, down: false, pressed: false, released: false, heldFor: 0 });

export function createHandState(side: Side): HandState {
  const palm = { x: side === 'right' ? 1 : -1, y: -0.5, z: -2.5 };
  return {
    side, present: false, appeared: false, vanished: false, confidence: 0, seen: { at: -1, x: 0, y: 0, distance: 0.5, scale: 6 },
    points: Array.from({ length: 21 }, () => ({ ...palm })), palm: { ...palm }, velocity: { x: 0, y: 0, z: 0 },
    pinchPoint: { ...palm }, cursor: { x: 0.5, y: 0.5 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, roll: 0,
    curl: [0, 0, 0, 0, 0], extended: [true, true, true, true, true], tap: [0, 0, 0, 0, 0], spread: 0, openness: 1,
    pinch: [newPinch(), newPinch(), newPinch(), newPinch()], gesture: 'none', gestureHeld: 0,
  };
}

/** Finger strike detector: fires on the way down, as soon as a fast bend slows, so drums feel immediate. */
class Tap {
  speed = 0; private value = 0; private peak = 0; private low = 0; private top = 0; private wait = 0;
  private armed = true; private primed = false;
  reset() { this.primed = false; this.peak = 0; this.armed = true; this.wait = 0; }
  constructor(private readonly minLift: number) {}
  /** Returns the peak speed (rad/s) on the sample where a strike lands, else 0. `curled`: the finger ended up fully bent. */
  step(v: number, dt: number, curled: boolean): number {
    if (!this.primed || dt > 0.15) { this.value = this.low = v; this.speed = this.peak = 0; this.primed = true; return 0; }
    this.speed = (v - this.value) / dt;
    this.value = v;
    this.wait -= dt;
    if (!this.armed) {
      this.low = Math.min(this.low, v);
      // Re-arm once the finger has clearly lifted again.
      if (this.speed < 1 && v < this.top - 0.12 && this.wait <= 0) { this.armed = true; this.low = v; this.peak = 0; }
      return 0;
    }
    if (this.speed > 3.2) { this.peak = Math.max(this.peak, this.speed); return 0; }
    if (this.peak === 0) { this.low = this.speed < 0.5 ? v : Math.min(this.low, v); return 0; }
    const lift = v - this.low, peak = this.peak;
    this.peak = 0; this.low = v;
    if (lift < this.minLift) return 0;
    this.armed = false; this.wait = 0.09; this.top = v;
    // Bending all the way is a change of hand shape, not a tap.
    if (curled) return 0;
    return peak;
  }
}

/** Recognition state advanced once per camera sample. */
export class Recognizer {
  readonly f: HandFeatures = createFeatures();
  readonly extended: [boolean, boolean, boolean, boolean, boolean] = [true, true, true, true, true];
  /** 0 = none, 1..4 = the finger currently pinched against the thumb */
  pinched = 0;
  /** Edges since the consumer last looked, per finger. */
  readonly toggles = new Int32Array(4);
  readonly taps = new Float64Array(5);
  gesture: GestureName = 'none';
  /** Seconds a pinch must read as open before it is let go. Raised where the model often opens a closed pinch for a
   *  moment: at the border of the picture and while the hands overlap. */
  releaseAfter = 0.03;
  private readonly detectors = Array.from({ length: 5 }, (_, i) => new Tap(i ? 0.38 : 0.5));
  private candidate = 0; private rest = -1; private closing = 0; private fistFor = 0; private low = 0;
  /** Seconds since the tips first read as closed / as open again, -1: they do not. */
  private nearFor = -1; private signs = 0; private openFor = -1;
  /** How far open each finger was lately. */
  private readonly top = new Float64Array(4);
  /** Thumb to each finger, palm lengths; less for the finger that bends toward it. */
  readonly gap = new Float64Array(4);
  /** speed of the palm, units/s, eased */
  pace = 0;
  private readonly proof = new Float64Array(NAMES.length);
  private readonly pending = new Float64Array(5);
  private pendingAge = 0;
  private quiet = 0.25; private age = 0;

  /** cautious: input comes from the model, whose first guesses about a new hand are poor. */
  constructor(private readonly cautious = true) {}

  reset() {
    this.extended.fill(true);
    this.rest = -1; this.closing = this.fistFor = 0;
    this.quiet = 0.25; this.age = 0;
    this.pinched = 0; this.toggles.fill(0);
    this.candidate = 0; this.nearFor = this.openFor = -1;
    this.top.fill(0); this.proof.fill(0);
    this.gesture = 'none';
    this.taps.fill(0); this.pending.fill(0);
    for (const d of this.detectors) d.reset();
  }

  /** p: 63 world values (origin and scale free), dt: seconds since this hand's previous sample, tips: thumb to fingertips
   *  as seen in the picture, which sees sideways gaps better than the metric hand and gaps in depth not at all. */
  step(p: ArrayLike<number>, side: Side, dt: number, tips?: ArrayLike<number>, pace = 0) {
    this.pace = pace;
    const f = measure(p, side, this.f);
    if (tips) for (let i = 0; i < 4; i++) f.pinch[i] += (tips[i] - f.pinch[i]) * 0.65;
    for (let i = 0; i < 5; i++) {
      const on = i === 0 ? 0.22 : 0.3, off = i === 0 ? 0.36 : 0.45;
      if (f.curl[i] < on) this.extended[i] = true; else if (f.curl[i] > off) this.extended[i] = false;
    }
    this.stepPinch(dt);
    this.stepTaps(dt);
    this.vote(dt);
  }

  /** The new shape replaces the old one once it has more evidence. Old evidence fades within a few hundredths of a second. */
  private vote(dt: number) {
    const now = NAMES.indexOf(this.classify()), was = NAMES.indexOf(this.gesture), { proof } = this, fade = Math.exp(-dt / 0.06);
    for (let i = 0; i < proof.length; i++) if (i !== now) proof[i] *= fade;
    proof[now] = Math.min(0.08, proof[now] + Math.min(dt, ONE_LOOK));
    if (this.pinched || (proof[now] > PROOF && proof[now] > proof[was])) this.gesture = NAMES[now];
  }

  private pinchable(i: number): boolean {
    const f = this.f;
    if (f.reach[i] < REACH_MIN || f.curl[i + 1] > 0.92) return false;
    // A straight finger seen beside the thumb is usually just foreshortened: it has to come closer to count.
    if (f.reach[i] > 0.93 && f.pinch[i] > PINCH_SURE) return false;
    // Peace sign and pointing hold curled fingers down with the thumb.
    if (i > 0) {
      const others = i === 1 ? this.extended[1] && !this.extended[3] && !this.extended[4]
        : this.extended[1] && this.extended[2] && f.curl[i === 2 ? 4 : 3] > 0.55;
      if (others && f.reach[i] < 0.8) return false;
    }
    return true;
  }

  /**
   * Pinches, judged in seconds because results come 10 to 30 times a second. Touching tips read 0.1 to 0.4 apart depending
   * on the hand, half closed ones 0.4 to 0.6: the distance alone cannot tell, so a pinch also needs the closing movement,
   * and letting go is measured from how close the tips came.
   */
  private stepPinch(dt: number) {
    const c = this.f.curl, { top, gap: d } = this, bent = c[1] + c[2] + c[3] + c[4];
    // Gone for a few pictures: whatever the fingers did meanwhile, nobody saw it.
    if (dt > 0.2) this.age = 0;
    this.age += dt;
    // The pinching finger is bent more than its neighbours: that separates a touch from two tips that happen to line up.
    for (let i = 0; i < 4; i++) d[i] = this.f.pinch[i] - 0.2 * clamp(c[i + 1] - (bent - c[i + 1]) / 3, -0.2, 0.35);
    let best = 0, bestD = Infinity;
    const moving = clamp(this.pace - 0.7);
    for (let i = 0; i < 4; i++) {
      top[i] = Math.max(d[i], this.age <= dt ? 0 : top[i] - (TOP_FALL + 4 * moving * Math.max(0, top[i] - d[i])) * dt);
      // Fingers next to the pinching one tag along; the index wins unless another is clearly closer.
      const v = d[i] + (i === 0 ? 0 : 0.03);
      if (v < bestD && this.pinchable(i)) { best = i + 1; bestD = v; }
    }
    // While the whole hand closes to a fist or opens from one, the thumb sweeps past the fingertips.
    const rest = (c[2] + c[3] + c[4]) / 3;
    const rate = this.rest < 0 ? 0 : Math.min(6, Math.max(-6, (rest - this.rest) / dt));
    this.closing += (rate - this.closing) * (1 - Math.exp(-dt / 0.045));
    this.rest = rest;
    const fist = Math.min(c[1], c[2], c[3], c[4]) > 0.72;
    this.fistFor = fist ? 0.12 : this.fistFor - dt;
    const blocked = (rest > 0.35 && Math.abs(this.closing) > 1.1) || this.fistFor > 0;

    if (this.pinched) {
      const i = this.pinched - 1, v = d[i];
      this.low = Math.min(this.low + 0.25 * dt, v);
      const moved = best > 0 && best !== this.pinched && d[best - 1] < PINCH_ON && d[best - 1] < v - 0.12;
      const off = clamp(this.low + 0.2, PINCH_OFF, PINCH_WIDE), wide = v > PINCH_WIDE;
      if (!(v > off || moved || (fist && this.f.reach[i] < REACH_MIN))) { this.openFor = -1; return; }
      // The first sighting starts the clock; a single one may always be a slip of the model, and in a blurred, moving hand
      // several in a row are. A resting hand that is suddenly wide open has let go.
      this.openFor = this.openFor < 0 ? 0 : this.openFor + dt;
      if (v > this.low + 0.3 && dt > 0.045 && this.releaseAfter < 0.1 && moving < 0.2) this.openFor = 1;
      if (this.openFor > 0 && this.openFor >= Math.max(this.releaseAfter, wide ? 0.03 : 0.06, 0.2 * moving)) {
        this.toggles[i]++; this.pinched = 0; this.openFor = this.nearFor = -1;
        for (let k = 0; k < 4; k++) top[k] = Math.max(d[k], PINCH_ON);
      }
      return;
    }
    const v = best ? d[best - 1] : 9, fell = best ? top[best - 1] - v : 0;
    // Evidence per second: how close the tips are and how far they came. A moving hand is seen worse and has to show more.
    let sign = (0.31 - v) / 0.08 + Math.min(4, (fell - 0.06) / 0.08) - 1.5 * moving;
    // Came into view already closed: nobody saw the fingers move.
    if (this.age < 0.6) sign = Math.max(sign, (0.34 - v) / 0.08 - 1.5 * moving);
    // Closed too slowly or behind the other hand: fingers that stay together on a resting hand are a pinch after a moment.
    if (v < 0.3) sign = Math.max(sign, 0.1 * (1 - 2 * moving));
    if (!best || blocked || sign <= 0 || v > 0.5) { this.nearFor = -1; this.candidate = 0; this.signs = 0; return; }
    if (best !== this.candidate || this.nearFor < 0) { this.nearFor = 0; this.signs = sign * Math.min(dt, 0.06) * 0.5; } else { this.nearFor += dt; this.signs += sign * Math.min(dt, 0.1); }
    this.candidate = best;
    // The first guesses about a hand that has just come into view are poor.
    if (this.signs >= 0.035 && !(this.cautious && this.age < 0.18 && this.nearFor < 0.1)) { this.pinched = best; this.toggles[best - 1]++; this.openFor = -1; this.low = v; }
  }

  private stepTaps(dt: number) {
    const { f, pending } = this;
    let hits = 0, bending = 0, unsure = false;
    for (let i = 0; i < 5; i++) {
      const d = this.detectors[i], v = d.step(f.flex[i], dt, i > 0 && f.curl[i] > 0.85);
      if (i > 0 && (v > 0 || d.speed > 5)) bending++;
      // In a fist the thumb rests on the fingers and slides about.
      if (v > 0 && !(i === 0 && f.openness < 0.35)) pending[i] = Math.max(pending[i], v);
      if (pending[i] > 0) { hits++; if (i < 2) unsure ||= f.pinch[0] < 0.55; else unsure ||= f.pinch[i - 1] < 0.55; }
    }
    // The model re-shapes the whole hand around a pinch and just after picking a hand up, and a hand closing into a
    // fist bends everything at once: none of these are finger strikes.
    if (this.pinched || this.candidate || bending >= 3) this.quiet = Math.max(this.quiet, 0.12); else this.quiet -= dt;
    if (this.quiet > 0) { pending.fill(0); hits = 0; }
    if (!hits) { this.pendingAge = 0; return; }
    // Near the thumb, or with several fingers down, one more sample tells a strike from a pinch or a fist.
    if ((unsure || hits >= 3) && this.pendingAge === 0) { this.pendingAge = dt; return; }
    // Neighbouring fingers move along a little; only fingers that clearly struck count.
    const hardest = Math.max(pending[0], pending[1], pending[2], pending[3], pending[4]);
    for (let i = 0; i < 5; i++) {
      if (pending[i] > hardest * 0.4) this.taps[i] = Math.max(this.taps[i], 0.2 + 0.8 * invLerp(3.2, 22, pending[i]));
      pending[i] = 0;
    }
    this.pendingAge = 0;
  }

  private classify(): GestureName {
    if (this.pinched) return 'pinch';
    const [t, i, m, r, p] = this.extended, c = this.f.curl;
    if (i && m && r && p) return t || c[0] < 0.6 ? 'open' : 'four';
    if (i && m && r) return 'three';
    if (i && m) return t && c[0] < 0.08 && !r && !p ? 'three' : r || p ? 'none' : 'peace';
    if (i && p) return m || r ? 'none' : 'rock';
    if (i) return m || r || p ? 'none' : t ? 'gun' : 'point';
    if (m || r) return 'none';
    if (p) return t ? 'phone' : 'none';
    if (Math.min(c[1], c[2], c[3], c[4]) < 0.5) return 'none';
    // A thumb pointing down cannot rest on a fist: there it counts long before it is stretched.
    if (c[0] < 0.45 && this.f.thumbUp < -0.3) return 'thumbsDown';
    if (t) return this.f.thumbUp > 0.5 ? 'thumbsUp' : 'fist';
    return 'fist';
  }
}

/** One hand as seen in one picture. HandMapper is one. */
export interface HandSample {
  /** palm (sx, sy) on the screen plane, z in the world */
  aim: ArrayLike<number>;
  /** 63 metric offsets from the palm centre, for recognition */
  local: ArrayLike<number>;
  /** the offsets to draw, see HandMapper.shape */
  shape: ArrayLike<number>;
  tips?: ArrayLike<number>;
  /** Turns a point given like `local` into one like `shape`. */
  place(x: number, y: number, z: number, out: Float64Array, at: number): void;
}
const N = 63, GRIP = 63;

/**
 * Where thumb and index meet, seen from the palm (its own axes). The hand points with this spot and not with the middle
 * between the two tips: that one wanders by half a finger while they close and open, and would drag along whatever it holds.
 */
function gripOf(side: Side): Vec3 {
  const p = synthesizeHand(side, { palm: { x: 0, y: 0, z: 0 } }, new Float64Array(63));
  return unturn(measure(p, side, createFeatures()).rotation, meetingPoint(side));
}
function turn(q: Quat, v: Vec3): Vec3 {
  const x = 2 * (q.y * v.z - q.z * v.y), y = 2 * (q.z * v.x - q.x * v.z), z = 2 * (q.x * v.y - q.y * v.x);
  return { x: v.x + q.w * x + q.y * z - q.z * y, y: v.y + q.w * y + q.z * x - q.x * z, z: v.z + q.w * z + q.x * y - q.y * x };
}
const unturn = (q: Quat, v: Vec3) => turn({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, v);

export interface ChannelOptions {
  /** Simulated hands are exact: no smoothing, no outlier rejection, no confirmation delay. */
  direct: boolean;
}

export class HandChannel {
  readonly state: HandState;
  readonly recognizer: Recognizer;
  /** screen-plane aim of the palm centre (x, y) and world depth z. Filtering here rather than in world space
   *  keeps depth noise from shaking where the hand points. */
  private readonly aimXY = new OneEuro(2, 2, 1, 0.5, 4);
  private readonly aimZ = new OneEuro(1);
  /** The 21 drawn offsets and, last, the one of the meeting point. */
  private readonly shape = new OneEuro(N + 3, 3, 1, 0.5, 1);
  /** The meeting point hangs on the measured turn of the hand, the least steady thing there is, and everything points with it. */
  private readonly hang = new OneEuro(3, 3, 0.5, 0.25, 1);
  private readonly fine = new OneEuro(63, 3, 5, 6);
  private readonly gaps = new OneEuro(4, 1, 6, 3);
  private readonly gateXY = new OutlierGate(2, 1.1);
  private readonly gateZ = new OutlierGate(1, 1.4);
  private readonly glideAim = new Glide(3);
  private readonly glideShape = new Glide(N + 3, false);
  private readonly drawn = new Float64Array(N + 3);
  private readonly grip: Vec3;
  private readonly aim = new Float64Array(3);
  private readonly one = new Float64Array(1);
  private readonly lastPalm: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly palmNow: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly eye: Vec3 = { x: 0, y: 0, z: 0 };
  private lastT = -1; private lastSeen = -1; private seenCount = 0;
  private view: ViewName = 'room'; private jumped = false; private turned = false;
  private live = false; private confidence = 0; private rejected = 0; private firm = 0; private pace = 0;

  constructor(readonly side: Side, private readonly opt: ChannelOptions) {
    this.state = createHandState(side);
    this.recognizer = new Recognizer(!opt.direct);
    this.grip = gripOf(side);
  }
  /** Something may be hanging on this hand. */
  get holding() { return this.live && (this.recognizer.pinched > 0 || this.recognizer.gesture === 'fist'); }

  configure(smoothing: number, view: ViewName) {
    // Over the live picture any lag shows at once, while a little jitter hides in it.
    if (view === 'ar') smoothing *= 0.5;
    tune(this.aimXY, smoothing, [3.2, 2.2], [1.6, 1.8]);
    tune(this.aimZ, smoothing, [1.4, 0.7], [0.35, 0.3]);
    tune(this.shape, smoothing, [3, 3.4], [0.65, 1.7]);
  }

  /** t: capture time (ms), now: arrival time (ms) */
  push(sample: HandSample, view: ViewName, confidence: number, t: number, now: number, releaseAfter = 0.03) {
    const { aim, local, tips } = sample;
    this.recognizer.releaseAfter = releaseAfter;
    if (view !== this.view) {
      // Same hand, different coordinates: start the position filters afresh, keep pinches and gestures.
      this.view = view;
      for (const x of [this.aimXY, this.aimZ, this.shape, this.hang, this.gateXY, this.gateZ, this.glideAim, this.glideShape]) x.reset();
      this.jumped = this.turned = true;
    }
    const gap = this.lastSeen < 0 ? Infinity : now - this.lastSeen;
    if (!this.live && gap > 250) { this.seenCount = 0; this.restart(); }
    const dt = this.lastT < 0 ? 1 / 30 : Math.max(0.004, (t - this.lastT) / 1000);
    if (!this.opt.direct) {
      this.one[0] = aim[2];
      const okXY = this.gateXY.accept(aim, dt), okZ = this.gateZ.accept(this.one, dt);
      if (!okXY) {
        // Still seen, just not believed yet. Never doubt for long.
        if (++this.rejected < 3) { this.lastSeen = now; return; }
        this.gateXY.reset(); this.gateXY.accept(aim, dt);
      }
      this.rejected = 0;
      const z = okZ ? aim[2] : this.aimZ.x[0];
      const xy = this.aimXY.step(aim, dt), far = Math.hypot(xy[0] - this.aim[0], xy[1] - this.aim[1]) / dt;
      this.pace += ((this.seenCount ? Math.min(30, far) : 0) - this.pace) * (1 - Math.exp(-dt / 0.05));
      this.aim[0] = xy[0]; this.aim[1] = xy[1];
      this.one[0] = z;
      this.aim[2] = this.aimZ.step(this.one, dt)[0];
      this.recognizer.step(this.fine.step(local, dt), this.side, dt, tips && this.gaps.step(tips, dt), this.pace);
      this.point(sample, dt);
      this.glideAim.push(this.aim, dt, (now - t) / 1000);
      const all = this.shape.step(this.drawn, dt), at = this.hang.step(this.drawn.subarray(N), dt);
      for (let i = 0; i < 3; i++) all[N + i] = at[i];
      this.glideShape.push(all, dt);
    } else {
      this.recognizer.step(local, this.side, dt);
      this.point(sample, 0);
      this.glideAim.snap(aim);
      this.glideShape.snap(this.drawn);
    }
    this.lastT = t; this.lastSeen = now; this.confidence = confidence;
    this.seenCount++;
    if (!this.live && (this.opt.direct || this.seenCount >= 2)) this.live = true;
  }

  /** Copies the drawn offsets and adds the meeting point, whose place on this hand is learned while it pinches. */
  private point(sample: HandSample, dt: number) {
    const { local, shape } = sample;
    const q = this.recognizer.f.rotation, g = this.grip, { drawn } = this;
    this.firm = this.recognizer.pinched === 1 && this.recognizer.f.pinch[0] < PINCH_ON ? this.firm + dt : 0;
    if (this.firm > 0.12 && !this.opt.direct) {
      const m = unturn(q, { x: (local[12] + local[24]) / 2, y: (local[13] + local[25]) / 2, z: (local[14] + local[26]) / 2 }), k = 1 - Math.exp(-dt / 1.5);
      for (const a of AXES) g[a] += clamp(m[a] - g[a], -0.3, 0.3) * k;
    }
    const at = turn(q, g);
    for (let i = 0; i < N; i++) drawn[i] = shape[i];
    sample.place(at.x, at.y, at.z, drawn, GRIP);
  }

  private restart() {
    for (const x of [this.aimXY, this.aimZ, this.shape, this.hang, this.fine, this.gaps, this.gateXY, this.gateZ, this.glideAim, this.glideShape, this.recognizer]) x.reset();
    this.lastT = -1; this.rejected = 0;
  }
  /** Make the hand disappear at the next update without waiting for the grace period. */
  drop() { this.live = false; this.lastSeen = -1; }

  update(dt: number, now: number, graceMs: number, screen: ScreenInfo, headEye: Vec3, parallax: number, seat: Readonly<Vec3> = NEUTRAL_EYE) {
    const s = this.state, r = this.recognizer;
    if (this.live && now - this.lastSeen > graceMs) this.live = false;
    s.appeared = this.live && !s.present;
    s.vanished = !this.live && s.present;
    s.present = this.live;
    s.confidence = this.live ? this.confidence : 0;

    if (!this.live) {
      for (const p of s.pinch) { p.released = s.vanished && p.down; p.pressed = false; if (p.down) { p.down = false; p.heldFor = 0; } else p.heldFor += dt; p.strength = 0; }
      if (s.vanished) { r.pinched = 0; r.toggles.fill(0); s.gesture = 'none'; s.gestureHeld = 0; } else s.gestureHeld += dt;
      s.tap.fill(0); s.velocity.x = s.velocity.y = s.velocity.z = 0;
      return;
    }

    // Several edges between two renders are played back one per update; a full press+release pair is never lost.
    for (let i = 0; i < 4; i++) {
      const p = s.pinch[i];
      p.gap = r.gap[i];
      p.pressed = p.released = false;
      while (r.toggles[i] > 2) r.toggles[i] -= 2;
      if (r.toggles[i] > 0) {
        r.toggles[i]--;
        p.down = !p.down; p.heldFor = 0;
        if (p.down) p.pressed = true; else p.released = true;
      } else p.heldFor += dt;
    }
    for (let i = 0; i < 5; i++) { s.tap[i] = r.taps[i]; r.taps[i] = 0; }

    const snap = s.appeared || this.opt.direct;
    const aim = this.glideAim.step(dt), local = this.glideShape.step(dt);
    const palm = this.view === 'ar' ? unprojectNeutral(aim[0], aim[1], aim[2], this.palmNow) : unprojectFrom(effectiveEye(seat, parallax, this.eye), aim[0], aim[1], aim[2], this.palmNow);
    if (s.appeared || this.jumped) Object.assign(this.lastPalm, palm);
    this.jumped = false;
    if (dt > 0) {
      const k = damp(28, dt);
      for (const a of AXES) {
        const v = clamp((palm[a] - this.lastPalm[a]) / dt, -80, 80);
        s.velocity[a] = s.appeared ? 0 : s.velocity[a] + (v - s.velocity[a]) * k;
        this.lastPalm[a] = palm[a];
      }
    }
    s.palm.x = palm.x; s.palm.y = palm.y; s.palm.z = palm.z;
    for (let i = 0; i < 22; i++) {
      const o = i < 21 ? s.points[i] : s.pinchPoint;
      if (this.view === 'ar') unprojectNeutral(aim[0] + local[i * 3], aim[1] + local[i * 3 + 1], aim[2] + local[i * 3 + 2], o);
      else { o.x = palm.x + local[i * 3]; o.y = palm.y + local[i * 3 + 1]; o.z = palm.z + local[i * 3 + 2]; }
    }
    const c = projectToScreen(s.pinchPoint, effectiveEye(headEye, parallax, this.eye), screen);
    s.cursor.x = c.x; s.cursor.y = c.y;

    // Recognition values step at camera rate: ease them so they can drive sound and visuals directly.
    const f = r.f, k = snap ? 1 : damp(32, dt);
    for (let i = 0; i < 5; i++) { s.curl[i] += (f.curl[i] - s.curl[i]) * k; s.extended[i] = r.extended[i]; }
    s.spread += (f.spread - s.spread) * k;
    s.openness += (f.openness - s.openness) * k;
    for (let i = 0; i < 4; i++) {
      const tucked = invLerp(REACH_MIN - 0.15, REACH_MIN, f.reach[i]);
      const target = s.pinch[i].down ? Math.max(0.75, invLerp(0.8, PINCH_SURE, f.pinch[i])) : invLerp(0.8, PINCH_SURE, f.pinch[i]) * tucked;
      s.pinch[i].strength += (target - s.pinch[i].strength) * k;
    }
    // In the mirror (see handMapping.ts) S R S turns the other way about x and y.
    const q = f.rotation, m = this.view === 'ar' ? -1 : 1;
    goal.x = q.x * m; goal.y = q.y * m; goal.z = q.z; goal.w = q.w;
    slerp(s.rotation, goal, this.turned ? 1 : k);
    this.turned = false;
    s.roll = wrap(s.roll + wrap(f.roll - s.roll) * k);
    if (s.gesture !== r.gesture) { s.gesture = r.gesture; s.gestureHeld = 0; } else s.gestureHeld += dt;
  }
}

/** Palm-centre offsets and neutral-eye aim from 21 world points. */
export function toAimAndLocal(world: ArrayLike<number>, aim: Float64Array, local: Float64Array) {
  let x = 0, y = 0, z = 0;
  for (const i of PALM_POINTS) { x += world[i * 3] / 5; y += world[i * 3 + 1] / 5; z += world[i * 3 + 2] / 5; }
  for (let i = 0; i < 21; i++) { local[i * 3] = world[i * 3] - x; local[i * 3 + 1] = world[i * 3 + 1] - y; local[i * 3 + 2] = world[i * 3 + 2] - z; }
  const k = NEUTRAL_EYE.z / (NEUTRAL_EYE.z - z);
  aim[0] = x * k; aim[1] = y * k; aim[2] = z;
}

const goal: Quat = { x: 0, y: 0, z: 0, w: 1 };
export const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
function slerp(a: Quat, b: Quat, t: number) {
  const d = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w, s = d < 0 ? -1 : 1;
  a.x += (b.x * s - a.x) * t; a.y += (b.y * s - a.y) * t; a.z += (b.z * s - a.z) * t; a.w += (b.w * s - a.w) * t;
  const l = Math.hypot(a.x, a.y, a.z, a.w) || 1;
  a.x /= l; a.y /= l; a.z /= l; a.w /= l;
}
