/** Virtual people: how big their hands are, how they sit, and how they move. Movement is planned the way arms move
 *  (minimum jerk, slightly curved, overlapping pieces), never played back from fixed poses. */
import type { Side } from '../../src/core/types';
import { articulate, euler, turn, type Quat, type Shape, type V3 } from './hand';
import type { Rng } from './rng';

export interface Traits {
  name: string;
  /** hand size and finger length, 1 = average adult */
  size: number; fingers: number;
  /** comfortable distance from the camera, metres */
  distance: number;
  /** duration of every movement, 1 = average */
  slow: number;
  /** end point scatter of a reach as a fraction of its length */
  scatter: number;
  /** seconds to close / open a pinch */
  close: [number, number]; open: [number, number];
  /** how completely an "open" hand opens and a "fist" closes, 0 = perfectly */
  lazy: number;
  /** seconds between starting to open the fingers and starting to pull the hand away */
  leave: [number, number];
  /** tremor, metres */
  tremor: number;
  /** natural lean of the hand, radians; mirrored for the left */
  pitch: number; yaw: number; roll: number;
}
export const PEOPLE: readonly Traits[] = [
  { name: 'careful', size: 0.92, fingers: 1, distance: 0.5, slow: 1.15, scatter: 0.025, close: [0.22, 0.45], open: [0.2, 0.35], lazy: 0.35, leave: [0.15, 0.4], tremor: 0.0005, pitch: -0.12, yaw: 0.25, roll: 0.08 },
  { name: 'average', size: 1, fingers: 1, distance: 0.55, slow: 1, scatter: 0.04, close: [0.15, 0.3], open: [0.13, 0.25], lazy: 0.55, leave: [0, 0.2], tremor: 0.0006, pitch: -0.2, yaw: 0.3, roll: 0.15 },
  { name: 'hasty', size: 1.08, fingers: 1.04, distance: 0.45, slow: 0.72, scatter: 0.06, close: [0.09, 0.18], open: [0.08, 0.15], lazy: 0.8, leave: [-0.06, 0.08], tremor: 0.0006, pitch: -0.3, yaw: 0.2, roll: 0.2 },
  { name: 'leaning back', size: 1.1, fingers: 0.96, distance: 0.72, slow: 1.05, scatter: 0.055, close: [0.18, 0.4], open: [0.15, 0.3], lazy: 0.9, leave: [-0.03, 0.2], tremor: 0.0008, pitch: 0.05, yaw: 0.4, roll: 0.25 },
];

const mj = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * x * (10 + x * (6 * x - 15)));
interface Piece { t0: number; dur: number; d: number; bump: boolean }
/** One coordinate: a resting value plus overlapping movements. */
class Channel {
  goal: number; private base: number; private readonly pieces: Piece[] = [];
  constructor(v: number) { this.goal = this.base = v; }
  to(v: number, t0: number, dur: number) { this.by(v - this.goal, t0, dur); }
  by(d: number, t0: number, dur: number) { this.goal += d; this.pieces.push({ t0, dur: Math.max(1e-3, dur), d, bump: false }); }
  /** out and back again: the sideways bow of a reach */
  bump(d: number, t0: number, dur: number) { this.pieces.push({ t0, dur, d, bump: true }); }
  shift(d: number) { this.goal += d; this.base += d; }
  at(t: number): number {
    let v = this.base;
    for (let i = this.pieces.length - 1; i >= 0; i--) {
      const q = this.pieces[i], x = (t - q.t0) / q.dur;
      if (q.bump) { if (x > 1.5) this.pieces.splice(i, 1); else if (x > 0 && x < 1) v += q.d * Math.sin(Math.PI * mj(x)) ** 2; }
      else if (x > 1.5) { this.base += q.d; v += q.d; this.pieces.splice(i, 1); }
      else v += q.d * mj(x);
    }
    return v;
  }
}

export type Anchor = 'touch' | 'index' | 'palm' | 'wrist';
export type Hold = 'relaxed' | 'open' | 'fist' | 'point' | number[];
const HOLDS: Record<string, number[]> = { open: [0.04, 0.04, 0.03, 0.04, 0.06], fist: [0.95, 0.97, 0.98, 0.98, 0.97], point: [0.85, 0.04, 0.95, 0.96, 0.95] };
const FINGERS = [0, 1, 2, 3];

export class Hand {
  /** in view at all */
  up = false;
  private readonly pos: Channel[]; private readonly rot: Channel[]; private readonly curl: Channel[]; private readonly spread: Channel; private readonly touch: Channel[];
  private readonly local = new Float64Array(63);
  private pivot: V3 = [0, 0, 0]; private anchorName: Anchor = 'palm';
  private readonly wob: { a: number; w: number; p: number }[][];
  readonly relaxed: number[];
  constructor(readonly side: Side, readonly who: Traits, private readonly rng: Rng, private readonly clock: { t: number }) {
    const m = side === 'right' ? 1 : -1, r = () => rng.g();
    this.relaxed = [0.28, 0.26, 0.32, 0.38, 0.4].map((c) => Math.max(0.12, c + 0.05 * r()));
    this.pos = [new Channel(m * 0.14), new Channel(-0.05), new Channel(who.distance + 0.02 * r())];
    this.rot = [new Channel(who.pitch + 0.08 * r()), new Channel(m * (who.yaw + 0.1 * r())), new Channel(m * (who.roll + 0.06 * r()))];
    this.curl = this.relaxed.map((c) => new Channel(c)); this.spread = new Channel(0.35 + 0.12 * r());
    this.touch = FINGERS.map(() => new Channel(0));
    // 8-11 Hz tremor and slow wander of an unsupported arm
    this.wob = [0, 1, 2].map((a) => [[8.5, 1], [10.2, 0.8], [0.35, 3.5], [0.9, 2]].map(([hz, k]) => ({ a: k * who.tremor * (a === 2 ? 1.4 : 1) * rng.between(0.5, 1.2), w: 2 * Math.PI * hz * rng.between(0.85, 1.15), p: rng.between(0, 6.28) })));
  }

  // ── reading ──
  shape(t = this.clock.t): Shape { return { curl: this.curl.map((c) => c.at(t)), spread: this.spread.at(t), touch: this.touch.map((c) => c.at(t)) }; }
  quat(t = this.clock.t): Quat { return euler(this.rot[0].at(t), this.rot[1].at(t), this.rot[2].at(t)); }
  /** where the anchor is going to end up: x, y, distance from the camera */
  get goal(): V3 { return [this.pos[0].goal, this.pos[1].goal, this.pos[2].goal]; }
  /** The 21 joints now: x (user's right), y (up), distance from the camera. */
  joints(out: Float64Array, t = this.clock.t): Float64Array { return this.pose(out, this.shape(t), [this.pos[0].at(t), this.pos[1].at(t), this.pos[2].at(t)], this.quat(t), t); }
  /** The same hand somewhere else in the same shape: what a person imagines before moving there. */
  imagine(out: Float64Array, at: V3, shape: Shape): Float64Array { return this.pose(out, shape, at, euler(this.rot[0].goal, this.rot[1].goal, this.rot[2].goal), NaN); }
  /** Shape once everything planned so far is done, with an index pinch closed (or as given). */
  plannedShape(touch = this.touch[0].goal): Shape { return { curl: this.curl.map((c) => c.goal), spread: this.spread.goal, touch: [touch, 0, 0, 0] }; }
  /** On the way to something people already bring index finger and thumb closer together, some more than others. */
  ready(dur = 0.35): number { this.touch[0].to(Math.max(0.05, 0.5 - 0.3 * this.who.lazy + 0.06 * this.rng.g()), this.clock.t, dur); return dur; }
  private pose(out: Float64Array, s: Shape, at: V3, q: Quat, t: number): Float64Array {
    const l = articulate(this.side, s, this.who.size, this.who.fingers, this.local), o: V3 = [0, 0, 0];
    turn(q, this.pivot[0], this.pivot[1], this.pivot[2], o);
    // User z points at the user, away from the camera, so it adds to the distance.
    const c = [at[0] - o[0], at[1] - o[1], at[2] - o[2]];
    if (t === t) for (let a = 0; a < 3; a++) for (const w of this.wob[a]) c[a] += w.a * Math.sin(w.w * t + w.p);
    for (let i = 0; i < 21; i++) { turn(q, l[i * 3], l[i * 3 + 1], l[i * 3 + 2], o); out[i * 3] = c[0] + o[0]; out[i * 3 + 1] = c[1] + o[1]; out[i * 3 + 2] = c[2] + o[2]; }
    return out;
  }
  /** Which part of the hand the person is thinking of: movements and turns are planned for that part. */
  anchor(name: Anchor) {
    if (name === this.anchorName) return;
    this.anchorName = name;
    const l = articulate(this.side, name === 'touch' ? this.plannedShape(1) : this.shape(), this.who.size, this.who.fingers, this.local);
    const at = (i: number): V3 => [l[i * 3], l[i * 3 + 1], l[i * 3 + 2]];
    const next: V3 = name === 'palm' ? [0, 0, 0] : name === 'wrist' ? at(0) : name === 'index' ? at(8) : [0, 1, 2].map((a) => (at(4)[a] + at(8)[a]) / 2) as V3;
    const q = this.quat(), o: V3 = [0, 0, 0], n: V3 = [0, 0, 0];
    turn(q, ...this.pivot, o); turn(q, ...next, n);
    for (let a = 0; a < 3; a++) this.pos[a].shift(n[a] - o[a]);
    this.pivot = next;
  }

  // ── moving. Every call returns the seconds it takes. ──
  /** How long a reach takes (Fitts): far and small targets take longer. */
  private fitts(d: number, width: number) { return this.who.slow * (0.16 + 0.13 * Math.log2(1 + d / Math.max(0.004, width))) * this.rng.between(0.88, 1.14); }
  /** Reach so that the anchor arrives at x, y, distance (metres), with the scatter and the curved path of a real arm. */
  reach(x: number, y: number, z: number, o: { width?: number; dur?: number; delay?: number; exact?: boolean } = {}): number {
    const g = this.goal, d: V3 = [x - g[0], y - g[1], z - g[2]], len = Math.hypot(...d), t0 = this.clock.t + (o.delay ?? 0);
    const dur = o.dur ?? this.fitts(len, o.width ?? 0.03), sd = o.exact ? 0 : this.who.scatter * len;
    for (let a = 0; a < 3; a++) this.pos[a].by(d[a] + sd * this.rng.g() * (a === 2 ? 1.5 : 1), t0, dur);
    if (len > 0.03 && !o.exact) {
      const bow = len * this.rng.between(-0.05, 0.14);
      this.pos[0].bump((-d[1] / len) * bow, t0, dur); this.pos[1].bump((d[0] / len) * bow, t0, dur); this.pos[2].bump(bow * this.rng.between(-0.6, 0.6), t0, dur);
    }
    return dur + (o.delay ?? 0);
  }
  nudge(x: number, y: number, z: number, o: { width?: number; dur?: number; delay?: number; exact?: boolean } = {}) { const g = this.goal; return this.reach(g[0] + x, g[1] + y, g[2] + z, o); }
  /** Turn about the anchor, radians in the user frame. The hand never stays perfectly in place while it turns. */
  rotate(pitch: number, yaw: number, roll: number, dur: number, wander = 0.006): number {
    const t = this.clock.t;
    this.rot[0].by(pitch, t, dur); this.rot[1].by(yaw, t, dur); this.rot[2].by(roll, t, dur);
    for (let a = 0; a < 3; a++) this.pos[a].by(wander * this.rng.g(), t, dur);
    return dur;
  }
  /** Take a hand shape; each finger with its own timing. */
  hold(h: Hold, dur = 0.25 * this.who.slow): number {
    const t = this.clock.t, r = this.rng, lazy = this.who.lazy, want = h === 'relaxed' ? this.relaxed : Array.isArray(h) ? h : HOLDS[h];
    for (let i = 0; i < 5; i++) {
      // Asked for straight or closed, people stop somewhat short of it.
      const c = h === 'relaxed' ? want[i] : want[i] < 0.5 ? want[i] + lazy * r.between(0.02, 0.2) : want[i] - lazy * r.between(0, 0.13);
      this.curl[i].to(c, t + r.between(0, 0.05), dur * r.between(0.85, 1.2));
    }
    for (const c of this.touch) if (c.goal) c.to(0, t, dur * 0.8);
    this.spread.to(h === 'open' ? r.between(0.35, 0.85) : 0.35, t, dur);
    return dur * 1.2 + 0.05;
  }
  /** Close finger 1..4 onto the thumb. depth < 1: stops short of touching. The other fingers go along a little. */
  pinch(finger = 1, o: { dur?: number; depth?: number } = {}): number {
    const t = this.clock.t, r = this.rng, dur = o.dur ?? r.between(...this.who.close);
    this.touch[finger - 1].to((o.depth ?? 1) * (1 - 0.06 * this.who.lazy * r.u()), t, dur);
    for (let i = 1; i < 5; i++) if (i !== finger) this.curl[i].by(r.between(0, 0.12), t, dur * 1.3);
    // The closing fingers pull the hand along by a few millimetres.
    for (let a = 0; a < 3; a++) this.pos[a].by(0.0025 * r.g(), t, dur);
    return dur;
  }
  /** Open it again. The fingers spring wider than they were, and the wrist gives a little. */
  release(o: { dur?: number; /** how closed the fingers stay, for the next tap */ to?: number } = {}): number {
    const t = this.clock.t, r = this.rng, dur = o.dur ?? r.between(...this.who.open);
    for (const c of this.touch) if (c.goal) c.to(o.to ?? 0, t, dur);
    for (let i = 0; i < 5; i++) this.curl[i].to(this.relaxed[i] * r.between(0.5, 1), t, dur * r.between(0.9, 1.4));
    for (let a = 0; a < 3; a++) this.pos[a].by(0.004 * r.g(), t, dur);
    return dur;
  }
  curlBy(i: number, d: number, dur: number, delay = 0) { this.curl[i].by(d, this.clock.t + delay, dur); return dur; }
  /** 0..1 how far the index finger and the thumb have closed right now */
  get closed() { return this.touch[0].at(this.clock.t); }
  place(x: number, y: number, z?: number) { const g = this.goal; this.pos[0].shift(x - g[0]); this.pos[1].shift(y - g[1]); if (z !== undefined) this.pos[2].shift(z - g[2]); }
  set(h: Hold) { this.hold(h, 0.001); }
}

export class Person {
  readonly left: Hand; readonly right: Hand;
  constructor(readonly traits: Traits, readonly rng: Rng, clock: { t: number }) {
    this.left = new Hand('left', traits, rng, clock); this.right = new Hand('right', traits, rng, clock);
  }
  /** seconds from seeing something to acting on it */
  get reaction() { return this.rng.between(0.2, 0.32) * (0.6 + 0.4 * this.traits.slow); }
}
