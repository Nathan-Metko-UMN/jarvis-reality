/** One hand of the user: filtering, recognition and the public HandState with its one-frame edges. */
import { clamp, damp, invLerp } from '../core/math';
import { effectiveEye, projectToScreen, unprojectNeutral, NEUTRAL_EYE } from '../core/projection';
import type { GestureName, HandState, PinchState, Quat, ScreenInfo, Side, Vec3, ViewName } from '../core/types';
import { Glide, OneEuro, OutlierGate, tune } from './filters';
import { createFeatures, measure, PALM_POINTS, type HandFeatures } from './handGeometry';

/** Thumb-to-fingertip distance / palm size. Touching tips measure 0.1 to 0.35, an open hand 0.75 and more. */
const PINCH_ON = 0.34, PINCH_SURE = 0.22, PINCH_OFF = 0.5;
/** Below this the fingertip is tucked into the palm: a fist, not a pinch. */
const REACH_MIN = 0.55;
export const GRACE_MS = 200;
const VOTES = 5;
const AXES = ['x', 'y', 'z'] as const;
const NAMES: readonly GestureName[] = ['none', 'open', 'fist', 'point', 'peace', 'three', 'four', 'thumbsUp', 'thumbsDown', 'rock', 'phone', 'pinch', 'gun'];

const newPinch = (): PinchState => ({ strength: 0, down: false, pressed: false, released: false, heldFor: 0 });

export function createHandState(side: Side): HandState {
  const palm = { x: side === 'right' ? 1 : -1, y: -0.5, z: -2.5 };
  return {
    side, present: false, appeared: false, vanished: false, confidence: 0,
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
  private candidate = 0; private candidateFrames = 0; private rest = -1; private closing = 0; private fistFor = 0; private openFrames = 0; private openTime = 0;
  private readonly votes = new Int8Array(VOTES); private voteAt = 0;
  private readonly tally = new Int8Array(NAMES.length);
  private readonly pending = new Float64Array(5);
  private pendingAge = 0;
  private quiet = 0.25; private samples = 0;

  /** cautious: input comes from the model, whose first guesses about a new hand are poor. */
  constructor(private readonly cautious = true) {}

  reset() {
    this.extended.fill(true);
    this.rest = -1; this.closing = this.fistFor = 0;
    this.quiet = 0.25; this.samples = 0;
    this.pinched = 0; this.toggles.fill(0);
    this.candidate = this.candidateFrames = this.openFrames = this.openTime = 0;
    this.votes.fill(0);
    this.gesture = 'none';
    this.taps.fill(0); this.pending.fill(0);
    for (const d of this.detectors) d.reset();
  }

  /** p: 63 world values (origin and scale free), dt: seconds since this hand's previous sample. */
  step(p: ArrayLike<number>, side: Side, dt: number) {
    const f = measure(p, side, this.f);
    this.samples++;
    for (let i = 0; i < 5; i++) {
      const on = i === 0 ? 0.22 : 0.3, off = i === 0 ? 0.36 : 0.45;
      if (f.curl[i] < on) this.extended[i] = true; else if (f.curl[i] > off) this.extended[i] = false;
    }
    this.stepPinch(dt);
    this.stepTaps(dt);
    this.votes[this.voteAt] = NAMES.indexOf(this.classify());
    this.voteAt = (this.voteAt + 1) % VOTES;
    this.tally.fill(0);
    for (const v of this.votes) if (++this.tally[v] >= 3) { this.gesture = NAMES[v]; break; }
  }

  private pinchable(i: number): boolean {
    const f = this.f;
    if (f.reach[i] < REACH_MIN || f.curl[i + 1] > 0.92) return false;
    // A straight finger seen beside the thumb is usually just foreshortened: it has to come closer to count.
    if (f.reach[i] > 0.88 && f.pinch[i] > PINCH_SURE) return false;
    // Peace sign and pointing hold curled fingers down with the thumb.
    if (i > 0) {
      const others = i === 1 ? this.extended[1] && !this.extended[3] && !this.extended[4]
        : this.extended[1] && this.extended[2] && f.curl[i === 2 ? 4 : 3] > 0.55;
      if (others && f.reach[i] < 0.8) return false;
    }
    return true;
  }

  private stepPinch(dt: number) {
    const d = this.f.pinch;
    let best = 0, bestD = Infinity;
    for (let i = 0; i < 4; i++) {
      // Fingers next to the pinching one tag along; the index wins unless another is clearly closer.
      const v = d[i] + (i === 0 ? 0 : 0.03);
      if (v < bestD && this.pinchable(i)) { best = i + 1; bestD = v; }
    }
    // While the whole hand closes to a fist or opens from one, the thumb sweeps past the fingertips.
    const c = this.f.curl, rest = (c[2] + c[3] + c[4]) / 3;
    const rate = this.rest < 0 ? 0 : Math.min(6, Math.max(-6, (rest - this.rest) / dt));
    this.closing += (rate - this.closing) * 0.5;
    this.rest = rest;
    this.fistFor = Math.min(c[1], c[2], c[3], c[4]) > 0.85 ? 0.12 : this.fistFor - dt;
    const sweeping = rest > 0.35 && Math.abs(this.closing) > 1.1;
    const near = best > 0 && d[best - 1] < PINCH_ON && (this.pinched > 0 || !(sweeping || this.fistFor > 0));

    if (this.pinched) {
      const i = this.pinched - 1;
      const fist = this.f.reach[i] < REACH_MIN - 0.12 && this.f.openness < 0.2;
      const open = d[i] > PINCH_OFF || fist, moved = near && best !== this.pinched && d[best - 1] < d[i] - 0.1;
      this.openFrames = open || moved ? this.openFrames + 1 : 0;
      this.openTime = open || moved ? this.openTime + dt : 0;
      if (this.openFrames >= 2 && this.openTime >= this.releaseAfter) {
        this.toggles[i]++; this.pinched = 0;
        this.openFrames = this.candidateFrames = 0; this.openTime = 0;
      }
      return;
    }
    this.candidateFrames = near && best === this.candidate ? this.candidateFrames + 1 : near ? 1 : 0;
    this.candidate = near ? best : 0;
    if (near && (this.candidateFrames >= (this.cautious && this.samples < 6 ? 3 : 2) || (d[best - 1] < PINCH_SURE && !(this.cautious && this.samples < 6)))) {
      this.pinched = best;
      this.toggles[best - 1]++;
      this.openFrames = 0; this.openTime = 0;
    }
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
    if (t) return this.f.thumbUp > 0.5 ? 'thumbsUp' : this.f.thumbUp < -0.5 ? 'thumbsDown' : 'fist';
    return 'fist';
  }
}

export interface ChannelOptions {
  /** Simulated hands are exact: no smoothing, no outlier rejection, no confirmation delay. */
  direct: boolean;
}

export class HandChannel {
  readonly state: HandState;
  readonly recognizer: Recognizer;
  /** screen-plane aim of the palm centre (x, y) and world depth z. Filtering here rather than in world space
   *  keeps depth noise from shaking where the hand points. */
  private readonly aimXY = new OneEuro(2);
  private readonly aimZ = new OneEuro(1);
  private readonly shape = new OneEuro(63, 3);
  private readonly fine = new OneEuro(63, 3, 5, 6);
  private readonly gateXY = new OutlierGate(2, 1.1);
  private readonly gateZ = new OutlierGate(1, 1.4);
  private readonly glideAim = new Glide(3, 45);
  private readonly glideShape = new Glide(63, 40, false);
  private readonly tmp = new Float64Array(63);
  private readonly aim = new Float64Array(3);
  private readonly one = new Float64Array(1);
  private readonly lastPalm: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly palmNow: Vec3 = { x: 0, y: 0, z: 0 };
  private readonly eye: Vec3 = { x: 0, y: 0, z: 0 };
  private lastT = -1; private lastSeen = -1; private seenCount = 0;
  private view: ViewName = 'room'; private jumped = false;
  private live = false; private confidence = 0; private rejected = 0;

  constructor(readonly side: Side, private readonly opt: ChannelOptions) {
    this.state = createHandState(side);
    this.recognizer = new Recognizer(!opt.direct);
  }

  configure(smoothing: number, view: ViewName) {
    // Over the live picture any lag shows at once, while a little jitter hides in it.
    if (view === 'ar') smoothing *= 0.5;
    tune(this.aimXY, smoothing, [3.2, 2.2], [0.7, 0.9]);
    tune(this.aimZ, smoothing, [1.4, 0.7], [0.35, 0.3]);
    tune(this.shape, smoothing, [4.5, 5], [1.2, 2.5]);
  }

  /** t: capture time (ms), now: arrival time (ms). aim = palm (sx, sy, z); local = 63 metric offsets from the palm
   *  centre, for recognition; shape = the offsets to draw, see HandMapper.shape. */
  push(aim: ArrayLike<number>, local: ArrayLike<number>, shape: ArrayLike<number>, view: ViewName, confidence: number, t: number, now: number, releaseAfter = 0.03) {
    this.recognizer.releaseAfter = releaseAfter;
    if (view !== this.view) {
      // Same hand, different coordinates: start the position filters afresh, keep pinches and gestures.
      this.view = view;
      for (const x of [this.aimXY, this.aimZ, this.shape, this.gateXY, this.gateZ, this.glideAim, this.glideShape]) x.reset();
      this.jumped = true;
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
      const xy = this.aimXY.step(aim, dt);
      this.aim[0] = xy[0]; this.aim[1] = xy[1];
      this.one[0] = z;
      this.aim[2] = this.aimZ.step(this.one, dt)[0];
      this.recognizer.step(this.fine.step(local, dt), this.side, dt);
      this.glideAim.push(this.aim, dt);
      this.glideShape.push(this.shape.step(shape, dt), dt);
    } else {
      this.recognizer.step(local, this.side, dt);
      this.glideAim.snap(aim);
      this.glideShape.snap(shape);
    }
    this.lastT = t; this.lastSeen = now; this.confidence = confidence;
    this.seenCount++;
    if (!this.live && (this.opt.direct || this.seenCount >= 2)) this.live = true;
  }

  private restart() {
    for (const x of [this.aimXY, this.aimZ, this.shape, this.fine, this.gateXY, this.gateZ, this.glideAim, this.glideShape, this.recognizer]) x.reset();
    this.lastT = -1; this.rejected = 0;
  }
  /** Make the hand disappear at the next update without waiting for the grace period. */
  drop() { this.live = false; this.lastSeen = -1; }

  update(dt: number, now: number, graceMs: number, screen: ScreenInfo, headEye: Vec3, parallax: number) {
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
    const palm = unprojectNeutral(aim[0], aim[1], aim[2], this.palmNow);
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
    for (let i = 0; i < 21; i++) {
      const o = s.points[i];
      if (this.view === 'ar') unprojectNeutral(aim[0] + local[i * 3], aim[1] + local[i * 3 + 1], aim[2] + local[i * 3 + 2], o);
      else { o.x = palm.x + local[i * 3]; o.y = palm.y + local[i * 3 + 1]; o.z = palm.z + local[i * 3 + 2]; }
    }
    const a = s.points[4], b = s.points[8];
    s.pinchPoint.x = (a.x + b.x) / 2; s.pinchPoint.y = (a.y + b.y) / 2; s.pinchPoint.z = (a.z + b.z) / 2;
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
    slerp(s.rotation, f.rotation, k);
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

export const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
function slerp(a: Quat, b: Quat, t: number) {
  const d = a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w, s = d < 0 ? -1 : 1;
  a.x += (b.x * s - a.x) * t; a.y += (b.y * s - a.y) * t; a.z += (b.z * s - a.z) * t; a.w += (b.w * s - a.w) * t;
  const l = Math.hypot(a.x, a.y, a.z, a.w) || 1;
  a.x /= l; a.y /= l; a.z /= l; a.w /= l;
}
