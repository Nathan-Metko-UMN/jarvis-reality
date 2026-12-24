import { Matrix4, Quaternion, Vector3 } from 'three';
import type { HandState, Quat, ScreenInfo, Side, Vec3 } from '../core/types';
import { NEUTRAL_EYE, ROOM_DEPTH } from '../core/projection';
import { clamp, damp, lerp, smoothstep } from '../core/math';

export const MIN_SCALE = 0.1;
export const MAX_SCALE = 12;

/** Anything that can be held. Origin = centre of its bounds. */
export interface Body {
  readonly position: Vector3;
  readonly quaternion: Quaternion;
  /** uniform; use setScale so render state follows */
  readonly size: number;
  setScale(s: number): void;
  /** half extents before scaling, in the body's own axes */
  readonly half: Vector3;
  readonly velocity: Vector3;
  readonly spin: Vector3;
  explode: number;
  /** false while appearing/disappearing in a way that must not be touched */
  readonly grabbable: boolean;
  hovered: boolean;
  /** number of hands holding it */
  held: number;
}

export interface Pose { body: Body; p: Vector3; q: Quaternion; s: number }
export const poseOf = (body: Body): Pose => ({ body, p: body.position.clone(), q: body.quaternion.clone(), s: body.size });

export type GrabKind = 'pinch' | 'fist';
/** open: let go on purpose. lost: the hand stayed out of sight. ended: undo, deletion or a change of mode took it away. */
export type ReleaseReason = 'open' | 'lost' | 'ended';
export interface ReleaseInfo { thrown: boolean; reason: ReleaseReason; kind: GrabKind; /** seconds it was held */ held: number }

export interface InteractionHost {
  readonly bodies: readonly Body[];
  readonly selected: Body | null;
  onGrab(body: Body, side: Side, hands: number, at: Vector3, kind: GrabKind): void;
  onRelease(body: Body, side: Side, info: ReleaseInfo): void;
  /** Bodies moved by the user; `before` holds the poses they had. */
  onMoved(before: Pose[]): void;
  onDoublePinch(body: Body): void;
  onDelete(body: Body): void;
  onExplodeEnd(body: Body, from: number): void;
}

/** Metres per second and metres of the HAND: the arm is the same whatever the camera and the screen. Measured on the test rig, throws
 *  move at 0.7 to 1.9 m/s for 7 to 25 cm; of the hands that put something down, 95 in 100 stay below 0.45 m/s and 5 cm. */
const THROW_SPEED = 0.55, THROW_WAY = 0.06;
const THROW_MAX = 9;
const DAMPING = 2;
/** Play between hand and model, [hand moving, hand resting]: noise smaller than this never reaches the model, and a
 *  moving hand is followed closely. Depth is by far the noisiest axis. */
const PLAY_XY = [0.005, 0.035] as const, PLAY_Z = 0.2, PLAY_ROT = [0.05, 0.2] as const, PLAY_SPAN = 0.7, PLAY_SCALE = [0.008, 0.025] as const;
/** The model turns further than the wrist, which only has some 45 degrees of comfort each way. */
const TURN_GAIN = 1.25;
const LOST_SECONDS = 1.2;      // a held model waits this long for its hand to come back
const REGRIP_SECONDS = 0.5;    // and this long for the returned hand to prove that it is still closed
const DELETE_SECONDS = 1.2;
const MEANT_SECONDS = 0.1;
const FIST_CLOSED = 0.3;
const STILL_CLOSED = 0.42, DOUBT_SECONDS = 0.45;
const TAP_SECONDS = 0.35, DOUBLE_GAP = 0.45, TAP_MOVE = 0.18;
const SPREAD_STILL = 0.35, SPREAD_START = 0.45;

/** A model closer than this fills the picture. */
const NEAREST = 1.5;

const AXIS_X = new Vector3(1, 0, 0), AXIS_Y = new Vector3(0, 1, 0), AXIS_Z = new Vector3(0, 0, 1);
const v1 = new Vector3(), v2 = new Vector3(), v3 = new Vector3(), v4 = new Vector3();
const q1 = new Quaternion(), q2 = new Quaternion();
const m1 = new Matrix4();
const angleOf = (q: Quaternion) => 2 * Math.acos(Math.min(1, Math.abs(q.w)));
/** Follow with play: moves `at` only as far as needed to be within `slack` of `to`. */
const trail = (at: number, to: number, slack: number, k = 1) => { const d = to - at; return Math.abs(d) > slack ? at + (d - Math.sign(d) * slack) * k : at; };

/** From hand to hand. How deep each hand is, is only known to within 10 to 20 cm, but how it changes is known better: both
 *  count as equally deep when the hold begins, or that error would swallow most of the turn and the stretch.
 *  Measured near the fingertips: tips that meet have no direction, but palms are too far apart to scale by. */
const between = (a: HandCtl, z: HandCtl, dz: number, out: Vector3) => out.set(z.point.x - a.point.x + (a.off.x - z.off.x) / 4, z.point.y - a.point.y + (a.off.y - z.off.y) / 4, dz);

/** World units a hand moves for one real metre, where it is now. */
const metres = (c: HandCtl) => (c.scale * Math.max(0.3, NEUTRAL_EYE.z - c.raw.z)) / NEUTRAL_EYE.z;

/** World-axis half extents of an oriented box. */
export function worldHalf(b: Body, out: Vector3): Vector3 {
  const e = m1.makeRotationFromQuaternion(b.quaternion).elements, h = b.half, s = b.size;
  return out.set(
    (Math.abs(e[0]) * h.x + Math.abs(e[4]) * h.y + Math.abs(e[8]) * h.z) * s,
    (Math.abs(e[1]) * h.x + Math.abs(e[5]) * h.y + Math.abs(e[9]) * h.z) * s,
    (Math.abs(e[2]) * h.x + Math.abs(e[6]) * h.y + Math.abs(e[10]) * h.z) * s);
}

function closestInBox(b: Body, p: Vector3, out: Vector3): Vector3 {
  out.copy(p).sub(b.position).applyQuaternion(q1.copy(b.quaternion).invert());
  const h = b.half, s = b.size;
  out.set(clamp(out.x, -h.x * s, h.x * s), clamp(out.y, -h.y * s, h.y * s), clamp(out.z, -h.z * s, h.z * s));
  return out.applyQuaternion(b.quaternion).add(b.position);
}

/**
 * How well a hand at `p` "touches" the body, Infinity = not at all, lower = better. Depth is the least accurate axis
 * and what the user judges by is the picture, so the hand is first slid along the line of sight to the body's depth;
 * how far that was only decides between models that cover each other.
 */
export function touchScore(b: Body, p: Vec3, eye: Vec3, slack = 1): number {
  if (eye.z - p.z < 0.3 || eye.z - b.position.z < 0.3) return Infinity;
  const wh = worldHalf(b, v4), away = eye.z - b.position.z, k = away / (eye.z - p.z);
  const depth = Math.min(1, Math.max(0, Math.abs(p.z - b.position.z) - wh.z) / 4);
  v1.set(eye.x + (p.x - eye.x) * k, eye.y + (p.y - eye.y) * k, b.position.z);
  const dist = v2.copy(v1).sub(b.position).length();
  const lateral = closestInBox(b, v1, v3).sub(v1).length();
  // the same reach on screen for near and far models
  const radius = Math.max(wh.x, wh.y), margin = (0.2 + 0.06 * Math.min(3, radius)) * slack * clamp(away / 6.5, 0.6, 1.8);
  if (lateral > margin) return Infinity;
  return lateral / margin + depth * 0.4 + 0.6 * dist / (radius + margin);
}

/** Thumb tip to index tip, in palm lengths. */
function tips(h: HandState): number {
  const p = h.points, a = p[4], b = p[8], c = p[0], d = p[9], palm = Math.hypot(c.x - d.x, c.y - d.y, c.z - d.z);
  return palm > 0.01 ? Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) / palm : 0;
}

const TRACE = 96;

class HandCtl {
  hover: Body | null = null;
  /** what was highlighted a moment ago: closing the fingers must not lose it */
  lastHover: Body | null = null;
  lastHoverAt = -9;
  hoverSince = -9;
  /** A pinch that may have been an accident, and for how long it has looked meant since. */
  unsure: Body | null = null;
  meantFor = 0;
  /** the hand was hardly moving when these fingers closed */
  calm = false;
  hold: Hold | null = null;
  kind: GrabKind = 'pinch';
  /** reference point of this frame, and the same after the play */
  readonly raw = new Vector3();
  readonly point = new Vector3();
  /** Reference minus palm. Fixed while something is held: the fingertips wander when they open, the palm does not. */
  readonly off = new Vector3();
  readonly rot = new Quaternion();
  readonly steady = new Quaternion();
  /** how far the model is to be turned this frame */
  readonly turn = new Quaternion();
  private spin = 0;
  /** 1 = the hand rests, 0 = it is on its way; eased, so that the play closes without a jump */
  rest = 1;
  /** the same for the wrist: a turn has to be meant before it starts */
  private twist = 0;
  private readonly lazy = new Quaternion();
  private lazyFor = 0;
  private readonly lockAt = new Vector3();
  private slackRot: number = PLAY_ROT[1];
  /** screen units for one metre of this hand */
  scale = 6;
  present = false;
  absentFor = 1;
  sinceAbsent = 0;
  /** set when the reference point jumped: holds must re-anchor instead of following */
  jumped = true;
  /** The held model follows. False while the hand is out of sight or has not yet proved that it is still closed. */
  grip = false;
  /** has been seen open since it appeared or last made a fist: only then does closing it mean something */
  opened = false;
  offFor = 0;
  /** units/s of the palm across the screen */
  speed = 0;
  readonly slow = new Vector3();
  stillFor = 0;
  emptyPinch = false;
  openFor = 0;
  /** Just let go of something. Until it has left, an open hand beside a model means nothing. */
  leaving = false;
  pressAt = -9;
  pressMove = 0;
  readonly pressPos = new Vector3();
  tapBody: Body | null = null;
  tapAt = -9;
  double = false;
  delTarget: Body | null = null;
  delTime = 0;
  delMiss = 0;
  delLatch = false;
  // how far open the gripping fingers were, to find out when they began to let go
  private readonly tt = new Float64Array(TRACE);
  private readonly gap = new Float64Array(TRACE);
  private n = 0;
  constructor(readonly side: Side) {}

  forget() { this.n = 0; }
  record(t: number, h: HandState) {
    const i = this.n++ % TRACE;
    this.tt[i] = t; this.gap[i] = this.kind === 'pinch' ? tips(h) : h.openness;
  }
  /** When the fingers began to open. A release is only recognised 0.1 to 0.25 s later, and by then the hand is leaving. */
  openedAt(t: number): number {
    const last = this.n - 1, first = Math.max(0, this.n - TRACE);
    let min = Infinity, i = last;
    for (let k = last; k >= first && t - this.tt[k % TRACE] < 0.8; k--) min = Math.min(min, this.gap[k % TRACE]);
    const lim = min + Math.max(0.1, 0.25 * (this.gap[last % TRACE] - min));
    while (i > first && this.gap[i % TRACE] > lim && t - this.tt[i % TRACE] < 0.45 + this.offFor) i--;
    return i < 0 ? t : i === last ? this.tt[i % TRACE] : this.tt[i % TRACE] - 0.04;
  }

  /** Speed-dependent smoothing, then play: at rest nothing moves at all, a real turn follows within about 50 ms. */
  rotate(r: Quat, dt: number, fresh: boolean) {
    q1.set(r.x, r.y, r.z, r.w).normalize();
    this.turn.identity();
    const a = fresh ? 9 : this.rot.angleTo(q1);
    // the model sometimes flips an edge-on palm over: take the new reading as the new zero
    if (a > 1.2) { this.rot.copy(q1); this.steady.copy(q1); this.lazy.copy(q1); this.lock(); this.spin = 0; return; }
    this.spin += (a / Math.max(dt, 1e-3) - this.spin) * damp(9, dt);
    this.rot.slerp(q1, damp(5 + 5 * this.spin, dt));
    this.lazy.slerp(this.rot, damp(4, dt));
    this.lazyFor = this.lazy.angleTo(this.rot) < 0.1 ? this.lazyFor + dt : 0;
    let d = this.steady.angleTo(this.rot);
    // Carrying a hand along tilts the forearm by itself: the further it went, the more it takes to mean a turn.
    const need = PLAY_ROT[1] + 0.32 * Math.min(1.6, Math.hypot(this.raw.x - this.lockAt.x, this.raw.y - this.lockAt.y));
    if (this.twist) { if (this.lazyFor > 0.35) this.lock(); else this.slackRot += (PLAY_ROT[0] - this.slackRot) * damp(7, dt); }
    else if (d > need) { this.twist = 1; this.slackRot = PLAY_ROT[1]; this.steady.slerp(this.rot, 1 - PLAY_ROT[1] / d); d = PLAY_ROT[1]; }
    else if (this.rest > 0.9 && this.lazyFor > 0.35 && need > PLAY_ROT[1] + 0.05) { this.steady.copy(this.rot); this.lock(); }  // arrived: how it is tilted now is the new zero
    if (!this.twist || d <= this.slackRot) return;
    q2.copy(this.steady).slerp(this.rot, (d - this.slackRot) / d);
    q1.copy(this.steady).invert().premultiply(q2);
    this.steady.copy(q2);
    this.turn.slerp(q1, TURN_GAIN);   // slerp extrapolates beyond 1
  }
  lock() { this.twist = 0; this.slackRot = PLAY_ROT[1]; this.lockAt.copy(this.raw); }
}

class Hold {
  body!: Body;
  readonly hands: HandCtl[] = [];
  before!: Pose;
  since = 0;
  /** which hands drove the last frame, to notice changes */
  mask = 0;
  readonly rel = new Vector3();
  readonly carry = new Vector3();
  /** when two hands last held it */
  pairAt = -9;
  // two hands
  dist0 = 1; s0 = 1; ratio = 1; dz = 0; dz0 = 0;
  readonly q0 = new Quaternion();
  readonly dq = new Quaternion();
  readonly dir = new Vector3();
  /** from hand to hand when both were last seen holding it, and when that was */
  readonly line = new Vector3();
  lineAt = -9;
  readonly turn = new Quaternion();
  // where it was during the last moments
  private readonly ht = new Float64Array(TRACE);
  private readonly hs = new Float64Array(TRACE);
  private readonly hp = Array.from({ length: TRACE }, () => new Vector3());
  private readonly hq = Array.from({ length: TRACE }, () => new Quaternion());
  private n = 0;
  start(body: Body, t: number) { this.body = body; this.hands.length = 0; this.since = t; this.mask = -1; this.n = 0; this.pairAt = this.lineAt = -9; }
  forget() { this.n = 0; }
  record(t: number, p = this.body.position) {
    const i = this.n++ % TRACE, b = this.body;
    this.ht[i] = t; this.hs[i] = b.size; this.hp[i].copy(p); this.hq[i].copy(b.quaternion);
  }
  /** index of the newest pose that is not younger than t, or the oldest one known; -1 = none */
  private at(t: number): number {
    const first = Math.max(0, this.n - TRACE);
    let i = this.n - 1;
    while (i > first && this.ht[i % TRACE] > t) i--;
    return i < 0 ? -1 : i % TRACE;
  }
  /** how far it came since t */
  way(t: number): number {
    const i = this.at(t);
    if (i < 0) return 0;
    const a = this.hp[i], b = this.hp[(this.n - 1) % TRACE];
    return Math.hypot(b.x - a.x, b.y - a.y);
  }
  /** when the movement began that is still under way at t */
  startOf(t: number): number {
    let u = t;
    while (t - u < 0.5 && this.motion(u - 0.02, v3, v4) > 1.2) u -= 0.02;
    return u;
  }
  poseAt(t: number, out: Settle): void {
    const i = this.at(t);
    if (i < 0) out.aim(this.body.position, this.body.quaternion, this.body.size);
    else out.aim(this.hp[i], this.hq[i], this.hs[i]);
  }
  /** Mean motion over the 0.12 s before `t`; returns the speed. */
  motion(t: number, vel: Vector3, spin: Vector3): number {
    vel.set(0, 0, 0); spin.set(0, 0, 0);
    const b = this.at(t), a = this.at(t - 0.12);
    if (a < 0 || t - this.ht[b] > 0.1) return 0;
    const dt = this.ht[b] - this.ht[a];
    if (dt < 0.05) return 0;
    vel.copy(this.hp[b]).sub(this.hp[a]).divideScalar(dt);
    vel.z *= 0.15;   // a fast hand is blurred, and then its depth jumps about
    q1.copy(this.hq[a]).invert().premultiply(this.hq[b]);
    if (q1.w < 0) q1.set(-q1.x, -q1.y, -q1.z, -q1.w);
    const r = angleOf(q1), s = Math.sin(r / 2);
    if (s > 1e-4) spin.set(q1.x, q1.y, q1.z).multiplyScalar(r / s / dt);
    return vel.length();
  }
}

/** A short ease to where a model belongs: back to where it was let go, or back into view. */
class Settle {
  body: Body | null = null;
  private t = 0; private time = 0.12;
  private readonly p0 = new Vector3(); private readonly q0 = new Quaternion(); private s0 = 1;
  readonly p1 = new Vector3(); readonly q1 = new Quaternion(); s1 = 1;
  aim(p: Vector3, q: Quaternion, s: number) { this.p1.copy(p); this.q1.copy(q); this.s1 = s; }
  begin(body: Body, seconds: number) {
    this.body = body; this.t = 0; this.time = seconds;
    this.p0.copy(body.position); this.q0.copy(body.quaternion); this.s0 = body.size;
  }
  step(dt: number) {
    const b = this.body!;
    this.t = Math.min(1, this.t + dt / this.time);
    if (this.t >= 1) { b.position.copy(this.p1); b.quaternion.copy(this.q1); b.setScale(this.s1); this.body = null; return; }
    const k = 1 - (1 - this.t) ** 3;
    b.position.lerpVectors(this.p0, this.p1, k); b.quaternion.slerpQuaternions(this.q0, this.q1, k); b.setScale(this.s0 + (this.s1 - this.s0) * k);
  }
}

interface SceneGrab {
  /** where everything was when the gesture began (for undo) */
  readonly poses: Pose[];
  /** poses the current hand anchors refer to */
  base: Pose[];
  readonly pivot: Vector3; readonly mid0: Vector3; dist0: number; angle0: number; minS: number; maxS: number;
}

export class Interactor {
  readonly left = new HandCtl('left');
  readonly right = new HandCtl('right');
  private readonly ctls = [this.left, this.right];
  private readonly holds: Hold[] = [];
  private readonly spare = [new Hold(), new Hold()];
  private readonly settles = [new Settle(), new Settle(), new Settle(), new Settle()];
  private scene: SceneGrab | null = null;
  private spread: { body: Body; l0: number; r0: number; d0: number; y0: number; e0: number; armed: boolean; offFor: number } | null = null;
  private t = 0;
  /** when the hands were last in front of each other: which is which is a guess then, and a jump looks like a flick */
  private closeAt = -9;
  private screen: Pick<ScreenInfo, 'width' | 'height'> = { width: 3.32, height: 1.87 };
  /** delete countdown for the visuals */
  deleteTarget: Body | null = null;
  deleteProgress = 0;

  constructor(private readonly host: InteractionHost) {}

  get orbiting() { return this.scene !== null; }
  get spreading() { return this.spread?.armed === true; }

  update(hands: Record<Side, HandState>, eye: Vec3, screen: Pick<ScreenInfo, 'width' | 'height'>, capture: Record<Side, boolean>, dt: number): void {
    this.t += dt; this.screen = screen;
    for (const c of this.ctls) this.readHand(c, hands[c.side], dt);
    const l = this.left, r = this.right;
    if (l.absentFor < 1 && r.absentFor < 1 && Math.abs(l.raw.x - r.raw.x) < 1.8 && Math.abs(l.raw.y - r.raw.y) < 1.8) this.closeAt = this.t;
    for (const c of this.ctls) this.updateHover(c, hands[c.side], eye, capture[c.side]);
    for (const c of this.ctls) this.updateGrab(c, hands[c.side], eye, capture[c.side], dt);
    for (let i = this.holds.length - 1; i >= 0; i--) this.moveHold(this.holds[i], dt);
    this.updateScene();
    this.updateDelete(hands, dt);
    this.updateSpread(hands, capture, dt);
    this.simulate(screen, dt);
    for (const b of this.host.bodies) { b.hovered = false; b.held = 0; }
    for (const c of this.ctls) if (c.hover && !c.hold) c.hover.hovered = true;
    for (const h of this.holds) h.body.held = h.hands.length;
  }

  /** Let go of everything (mode change, undo, removal). */
  releaseAll(only?: Body): void {
    for (const c of this.ctls) {
      if (c.hold && (!only || c.hold.body === only)) this.letGo(c, 'ended');
      if (!only || c.hover === only) c.hover = null;
      if (!only || c.lastHover === only) c.lastHover = null;
      if (!only || c.tapBody === only) c.tapBody = null;
      if (!only || c.delTarget === only) { c.delTarget = null; c.delTime = 0; }
      if (!only) c.emptyPinch = false;
    }
    this.endScene();
    for (const s of this.settles) if (!only || s.body === only) s.body = null;
    if (!only || this.spread?.body === only) this.spread = null;
    if (!only || this.deleteTarget === only) { this.deleteTarget = null; this.deleteProgress = 0; }
  }

  // ───────────── hands ─────────────

  private readHand(c: HandCtl, h: HandState, dt: number): void {
    const wasPresent = c.present;
    c.present = h.present;
    c.jumped = false;
    if (!h.present) { c.absentFor += dt; c.sinceAbsent = 0; c.openFor = c.stillFor = 0; c.leaving = c.opened = false; c.turn.identity(); return; }
    c.sinceAbsent += dt;
    c.scale = h.seen.scale;
    const px = c.raw.x, py = c.raw.y, pz = c.raw.z;
    if (!c.hold && !c.emptyPinch) c.off.set(h.pinchPoint.x - h.palm.x, h.pinchPoint.y - h.palm.y, h.pinchPoint.z - h.palm.z);
    c.raw.set(h.palm.x + c.off.x, h.palm.y + c.off.y, h.palm.z + c.off.z);
    if (!wasPresent) { c.jumped = true; c.speed = 0; c.slow.copy(c.raw); }
    else {
      const x = c.raw.x - px, y = c.raw.y - py;
      if (Math.hypot(x, y, c.raw.z - pz) > 1.6 + 45 * dt) c.jumped = true;    // tracker re-acquired somewhere else
      c.pressMove = Math.max(c.pressMove, Math.hypot(c.pressPos.x - c.raw.x, c.pressPos.y - c.raw.y));
      if (dt > 0 && !c.jumped) c.speed += (Math.hypot(x, y) / dt - c.speed) * damp(12, dt);
    }
    // Resting = staying near its own recent average; the momentary speed of a still hand is mostly noise.
    c.slow.lerp(v1.set(h.palm.x, h.palm.y, h.palm.z), c.jumped ? 1 : damp(4, dt));
    c.stillFor = Math.hypot(c.slow.x - h.palm.x, c.slow.y - h.palm.y) < 0.16 ? c.stillFor + dt : 0;
    c.absentFor = 0;
    const away = Math.hypot(c.slow.x - h.palm.x, c.slow.y - h.palm.y);
    if (away > 0.11) c.rest -= c.rest * damp(10, dt); else if (c.stillFor > 0.25) c.rest = Math.min(1, c.rest + 4 * dt);
    c.rotate(h.rotation, dt, !wasPresent);
    if (c.jumped) c.point.copy(c.raw);
    else {
      const p = c.point, r = c.raw, play = lerp(PLAY_XY[0], PLAY_XY[1], c.rest);
      p.x = trail(p.x, r.x, play); p.y = trail(p.y, r.y, play); p.z = trail(p.z, r.z, PLAY_Z, damp(16, dt));
    }
    if (h.openness > 0.45 && h.gesture !== 'fist') c.opened = true;
    c.openFor = h.openness > 0.6 && !h.pinch[0].down && !h.pinch[1].down && h.gesture !== 'fist' ? c.openFor + dt : 0;
  }

  private updateHover(c: HandCtl, h: HandState, eye: Vec3, captured: boolean): void {
    if (c.hold) { c.hover = c.hold.body; return; }
    const early = c.emptyPinch && this.t - c.pressAt > 0.2, joins = early ? this.joins(c) : null;
    if (!c.present || captured || early && !joins) { c.hover = null; return; }
    // Fingers on their way to closing: whatever is highlighted now stays highlighted.
    const closing = c.hover !== null && (h.pinch[0].strength > 0.4 || h.openness < 0.4);
    let best: Body | null = null, bestScore = Infinity;
    for (const b of this.host.bodies) {
      if (!b.grabbable || joins && b !== joins) continue;
      const mine = b === c.hover;
      // a held model is easy to reach with the second hand: it is usually gripped beside its edge
      const slack = b.held ? 2.4 : mine ? closing ? 2 : 1.35 : 1;
      let s = Math.min(touchScore(b, h.pinchPoint, eye, slack), touchScore(b, h.palm, eye, slack) + 0.15);
      if (s === Infinity) continue;
      if (mine) s -= closing ? 9 : 0.35;
      if (s < bestScore) { bestScore = s; best = b; }
    }
    if (best !== c.hover) c.hoverSince = this.t;
    c.hover = best;
    if (best) { c.lastHover = best; c.lastHoverAt = this.t; }
  }

  /** Both hands closed around a model, this one a moment before the other and a little beside it: it belongs to the grip. */
  private joins(c: HandCtl): Body | null {
    const o = c === this.left ? this.right : this.left;
    return o.hold && o.pressAt > c.pressAt && this.t - c.pressAt < 1 && this.t - o.pressAt < 0.4 ? o.hold.body : null;
  }

  private updateGrab(c: HandCtl, h: HandState, eye: Vec3, captured: boolean, dt: number): void {
    const fist = h.gesture === 'fist';
    // Index or middle finger starts a hold; once held, any finger on the thumb keeps it.
    const pressed = h.pinch[0].pressed && h.pinch[0].down || h.pinch[1].pressed && h.pinch[1].down;
    const pinched = h.pinch[0].down || h.pinch[1].down || h.pinch[2].down || h.pinch[3].down;
    if (c.hold) {
      if (!c.present) { c.grip = false; c.offFor = 0; if (c.absentFor >= LOST_SECONDS) this.letGo(c, 'lost'); }
      else if (pinched || fist) {
        if (c.kind !== (pinched ? 'pinch' : 'fist')) { c.kind = pinched ? 'pinch' : 'fist'; c.forget(); }
        c.grip = true; c.offFor = 0;
        c.record(this.t, h);
      } else {
        c.offFor += dt;
        // Just back in sight: recognition needs a few pictures, the model waits where it is.
        const back = !c.grip && c.sinceAbsent < REGRIP_SECONDS && h.gesture !== 'open';
        c.record(this.t, h);
        // Letting go opens the whole hand. While it stays closed, this is a pinch turning into a fist or a misread picture.
        const closed = h.openness < STILL_CLOSED && tips(h) < 0.85;
        if (!back && !(closed && c.offFor < DOUBT_SECONDS)) this.letGo(c, 'open');
      }
    } else if (c.present && !captured) {
      const closed = fist && c.opened && h.openness < FIST_CLOSED;   // a relaxed hand is half closed all the time
      if (pressed || closed) {
        c.pressAt = this.t;
        const recent = c.lastHover && this.t - c.lastHoverAt < 0.25 && c.lastHover.grabbable && this.host.bodies.includes(c.lastHover) ? c.lastHover : null;
        const body = c.hover ?? recent;
        // The second of two quick taps is meant, whatever it looks like.
        if (body && pressed && !(c.tapBody === body && this.t - c.tapAt < DOUBLE_GAP) && this.doubt(c, h, body, eye) >= 1) { c.unsure = body; c.meantFor = 0; c.calm = c.speed < 0.12 * metres(c); c.pressMove = 0; c.pressPos.copy(c.raw); }
        else if (body) this.take(c, body, pressed ? 'pinch' : 'fist');
        else if (pressed) { c.emptyPinch = true; c.off.set(h.pinchPoint.x - h.palm.x, h.pinchPoint.y - h.palm.y, h.pinchPoint.z - h.palm.z); }
      } else if (c.unsure) {
        if (!pinched || c.unsure !== (c.hover ?? c.lastHover) || !this.host.bodies.includes(c.unsure)) {
          if (!pinched && this.t - c.pressAt < TAP_SECONDS && c.pressMove < TAP_MOVE) { c.tapBody = c.unsure; c.tapAt = this.t; }
          c.unsure = null;
        }
        else if ((c.meantFor = this.doubt(c, h, c.unsure, eye) < 0.8 ? c.meantFor + dt : 0) > MEANT_SECONDS) this.take(c, c.unsure, 'pinch');
      } else if (c.emptyPinch && c.hover && !this.scene && (this.t - c.pressAt < 0.2 || this.joins(c) === c.hover)) this.take(c, c.hover, 'pinch'); // closed a touch too early
    }
    if (c.emptyPinch && (!pinched || !c.present)) c.emptyPinch = false;
    if (!c.present || captured) c.unsure = null;
    if (fist && (c.hold || h.openness < FIST_CLOSED)) c.opened = false;
  }

  /**
   * Hands that talk pinch by accident. Who means it has slowed down over the model, keeps the other hand still and brings the
   * fingers right together. 1 and more is doubt: then the pinch has to go on looking meant for a moment before it takes
   * anything. On the test rig that asks 7 in 100 real pinches to wait, and 69 in 100 accidental ones.
   */
  private doubt(c: HandCtl, h: HandState, b: Body, eye: Vec3): number {
    const other = c === this.left ? this.right : this.left, over = (v: number, from: number, by: number) => Math.max(0, (v - from) / by), waited = this.t - c.pressAt;
    let sum = over(0.3 - (this.t - c.hoverSince), 0, 0.3);
    // Who closed the fingers at rest and then pulls has long decided.
    if (!(c.unsure && c.calm)) sum += over(c.speed / metres(c), 0.08, 0.1);
    if (other.present && !other.hold) sum += over(other.speed / metres(other), 0.08, 0.12);
    // Some closed fingers always read a little apart, so this counts only at first.
    if (waited < 0.35) { const gap = Math.min(...h.pinch.map((q) => (q.down ? q.gap ?? 0 : 9))); if (gap < 9) sum += over(gap, 0.32, 0.05); }
    if (!b.held) {
      // Where the hand points, seen from the eye, as in touchScore.
      const wh = worldHalf(b, v1), away = eye.z - b.position.z, k = away / Math.max(0.3, eye.z - c.raw.z), least = 0.2 * clamp(away / 6.5, 0.6, 1.8);
      sum += over(Math.max(Math.abs(eye.x + (c.raw.x - eye.x) * k - b.position.x) / Math.max(least, wh.x), Math.abs(eye.y + (c.raw.y - eye.y) * k - b.position.y) / Math.max(least, wh.y)), 1, 0.4);
    }
    return sum;
  }

  private take(c: HandCtl, body: Body, kind: GrabKind): void {
    c.kind = kind; c.hover = body; c.unsure = null; c.emptyPinch = false; c.grip = true; c.offFor = 0; c.leaving = false;
    c.forget();
    // `off` keeps its value from the moment before: from here on the palm leads
    c.point.copy(c.raw); c.jumped = true; c.lock(); c.steady.copy(c.rot);
    c.double = kind === 'pinch' && c.tapBody === body && this.t - c.tapAt < DOUBLE_GAP;
    c.pressAt = this.t; c.pressMove = 0; c.pressPos.copy(c.raw);
    for (const s of this.settles) if (s.body === body) s.body = null;
    let hold: Hold | undefined;
    for (const x of this.holds) if (x.body === body) hold = x;
    if (!hold) {
      hold = this.spare.pop() ?? new Hold();
      hold.start(body, this.t);
      hold.before = poseOf(body);
      this.holds.push(hold);
      body.velocity.set(0, 0, 0); body.spin.set(0, 0, 0);
    }
    hold.hands.push(c); hold.mask = -1; hold.lineAt = -9;
    c.hold = hold;
    body.held = hold.hands.length;
    if (this.spread?.body === body) this.spread = null;
    this.host.onGrab(body, c.side, hold.hands.length, c.point, kind);
  }

  private letGo(c: HandCtl, reason: ReleaseReason): void {
    const hold = c.hold!, body = hold.body, open = reason === 'open';
    c.hold = null; c.hover = c.lastHover = body; c.lastHoverAt = -9; c.grip = false; c.leaving = true;
    const single = hold.mask === 1 || hold.mask === 2;
    hold.hands.splice(hold.hands.indexOf(c), 1); hold.mask = -1; hold.lineAt = -9;
    body.held = hold.hands.length;
    const last = !hold.hands.length, info: ReleaseInfo = { thrown: false, reason, kind: c.kind, held: this.t - c.pressAt };
    const tap = open && last && c.kind === 'pinch' && info.held < TAP_SECONDS && c.pressMove < TAP_MOVE;

    const settle = this.settleOf(body);
    if (tap) settle.aim(hold.before.p, hold.before.q, hold.before.s);
    else if (!open) settle.aim(body.position, body.quaternion, body.size);
    else {
      // Everything after the fingers began to open is the hand leaving, not the user placing something.
      // The movement of this very frame has not reached the model yet, and at 12 results a second it may be the only sign.
      if (last && !c.jumped && single) hold.record(this.t, v1.copy(hold.carry).add(c.point));
      const began = c.openedAt(this.t), then = hold.motion(began, v3, v4), now = hold.motion(this.t, v1, v2);
      const flick = (t: number) => hold.motion(t, v3, v4) + 0.5 * hold.motion(t - 0.1, v3, v4), fast = Math.max(flick(this.t), flick(this.t - 0.05));
      let peak = now;
      for (let k = 1; k <= 5; k++) { const v = hold.motion(this.t - 0.04 * k, v3, v4); if (v > peak) { peak = v; v1.copy(v3); v2.copy(v4); } }
      // A flick covers some distance and is on its way when the fingers open. A hand that puts something down stands still
      // first, however fast it then leaves: the later it sets off, the farther it has to come to count. After stretching with both hands, or with a hand in front of the other, nobody throws.
      const metre = metres(c), far = hold.way(this.t - 0.25), lead = hold.startOf(this.t) - began;
      if (last && c.sinceAbsent > 0.25 && this.t - hold.pairAt > 0.5 && this.t - this.closeAt > 1.2 && far > (THROW_WAY + 0.1 * clamp(lead, 0, 0.3)) * metre && peak > THROW_SPEED * metre && fast > 1.2 * THROW_SPEED * metre) {
        info.thrown = true;
        body.velocity.copy(v1).multiplyScalar(Math.min(1, THROW_MAX / peak));
        body.spin.copy(v2).clampLength(0, 3);
      } else hold.poseAt(then < 1.5 ? began : began + (this.t - began) * clamp((then - 1.5) / 2), settle);
    }
    if (!info.thrown) {
      if (last) this.keepInView(body, settle);
      const far = settle.p1.distanceTo(body.position), start = open || far > 1e-3;
      // judge and record the move by where it ends up
      if (start && far < 0.004 && !tap) { body.position.copy(settle.p1); body.quaternion.copy(settle.q1); body.setScale(settle.s1); }
      else if (start) settle.begin(body, far > 0.6 ? 0.35 : 0.14);
    }
    if (!last) { c.tapBody = null; this.host.onRelease(body, c.side, info); return; }

    this.holds.splice(this.holds.indexOf(hold), 1);
    if (this.spare.length < 2) this.spare.push(hold);
    const b = hold.before, s = settle;
    if (info.thrown || !tap && (s.body ? differs(b, s.p1, s.q1, s.s1) : moved(b))) this.host.onMoved([b]);
    this.host.onRelease(body, c.side, info);
    if (tap) {
      if (c.double) { c.tapBody = null; this.host.onDoublePinch(body); }
      else { c.tapBody = body; c.tapAt = this.t; }
    } else c.tapBody = null;
  }

  /** The body's own running ease (so that a second release continues it), or a free one, not started yet. */
  private settleOf(body: Body): Settle {
    let free: Settle | null = null;
    for (const s of this.settles) { if (s.body === body) { s.body = null; return s; } if (!s.body) free ??= s; }
    if (free) return free;
    const s = this.settles[0];
    s.step(9);
    return s;
  }

  /** The place from which hands are put into the room. What they can reach on the screen, a model may keep. */
  readonly seat: Vec3 = { ...NEUTRAL_EYE };
  private keepInView(b: Body, s: Settle): void {
    const { seat } = this, away = (seat.z - s.p1.z) / seat.z, wh = worldHalf(b, v1), k = s.s1 / b.size, cx = seat.x * (1 - away), cy = seat.y * (1 - away);
    const lx = reachable(this.screen.width / 2, wh.x * k, away), ly = reachable(this.screen.height / 2, wh.y * k, away);
    s.p1.x = clamp(s.p1.x, cx - lx, cx + lx); s.p1.y = clamp(s.p1.y, cy - ly, cy + ly);
  }

  // ───────────── holding ─────────────

  private moveHold(hold: Hold, dt: number): void {
    const b = hold.body;
    for (const s of this.settles) if (s.body === b) { hold.mask = -1; return; }   // one hand just let go: finish that first
    let a: HandCtl | null = null, z: HandCtl | null = null, mask = 0, jumped = false;
    for (const c of hold.hands) {
      if (!c.present || !c.grip) continue;
      if (a) z = c; else a = c;
      mask |= c.side === 'left' ? 1 : 2;
      jumped ||= c.jumped;
    }
    if (!a) { hold.mask = 0; hold.forget(); return; }
    if (z && a.side === 'right') { const s = a; a = z; z = s; }
    if (mask !== hold.mask || jumped) { this.anchor(hold, a, z); hold.mask = mask; hold.forget(); hold.record(this.t); return; }

    if (!z) {
      // The hand's place moves it and the wrist turns it about its own middle: neither disturbs the other.
      b.position.copy(hold.carry).add(a.point);
      b.quaternion.premultiply(a.turn).normalize();
    } else {
      hold.dz = trail(hold.dz, z.raw.z - a.raw.z - hold.dz0, PLAY_SPAN, damp(10, dt));
      const d = between(a, z, hold.dz, v1), len = Math.max(0.05, d.length());
      d.divideScalar(len);
      // The line between two hands that almost touch has no reliable direction.
      const w = smoothstep(0.2, 0.5, len);
      q2.setFromUnitVectors(hold.dir, d);
      if (w < 1) q2.slerp(q1.identity(), 1 - w);
      hold.turn.premultiply(q2).normalize();
      hold.dir.copy(d);
      const off = hold.dq.angleTo(hold.turn);
      if (off > 0.05) hold.dq.slerp(hold.turn, ((off - 0.05) / off) * damp(20, dt));
      hold.ratio = trail(hold.ratio, Math.max(0.3, len) / hold.dist0, lerp(PLAY_SCALE[0], PLAY_SCALE[1], Math.min(a.rest, z.rest)) * hold.ratio, damp(25, dt));
      const s = clamp(hold.s0 * hold.ratio, MIN_SCALE, MAX_SCALE);
      b.setScale(s);
      b.quaternion.copy(hold.dq).multiply(hold.q0).normalize();
      b.position.copy(hold.rel).multiplyScalar(s / hold.s0).applyQuaternion(hold.dq).add(hold.carry)
        .addScaledVector(a.point, 0.5).addScaledVector(z.point, 0.5);
    }
    b.position.z = clamp(b.position.z, -ROOM_DEPTH + 0.3, NEAREST);
    if (z) { hold.pairAt = hold.lineAt = this.t; between(a, z, 0, hold.line); }
    hold.record(this.t);
  }

  /** Express the current pose relative to the hand(s), so following continues from exactly here. */
  private anchor(hold: Hold, a: HandCtl, z: HandCtl | null): void {
    const b = hold.body;
    if (!z) { hold.carry.copy(b.position).sub(a.point); return; }
    const ref = v3.copy(a.point).add(z.point).multiplyScalar(0.5);
    // It grows and turns about its own middle and stays in place. One that is larger than the view does so about the
    // nearest spot under the hands instead, to look at a detail.
    const wh = worldHalf(b, v2), detail = smoothstep(1, 2.5, Math.max(wh.x, wh.y)), pivot = closestInBox(b, ref, v2);
    pivot.sub(b.position).multiplyScalar(detail).add(b.position);
    hold.rel.copy(b.position).sub(pivot);
    hold.carry.copy(pivot).sub(ref);
    hold.q0.copy(b.quaternion); hold.dq.identity(); hold.turn.identity();
    hold.dz0 = z.raw.z - a.raw.z; hold.dz = 0;
    const d = between(a, z, hold.dz, v1), len = Math.max(0.05, d.length());
    hold.dir.copy(d).divideScalar(len);
    hold.dist0 = Math.max(0.3, len); hold.s0 = b.size; hold.ratio = 1;
    // One of them was out of sight for a moment, as happens when they are close together. What they did meanwhile still counts.
    const was = hold.line.length();
    if (this.t - hold.lineAt > LOST_SECONDS || was < 0.3 || len > was * 2 || len < was / 2 || hold.line.dot(d) < 0.5 * was * len) return;
    hold.dir.copy(hold.line).divideScalar(was); hold.dist0 = was;
  }

  // ───────────── whole scene ─────────────

  private updateScene(): void {
    const l = this.left, r = this.right;
    if (!(l.emptyPinch && r.emptyPinch && l.present && r.present)) { this.endScene(); return; }
    const lp = l.point, rp = r.point;
    const dx = rp.x - lp.x, dy = rp.y - lp.y;
    const dist = Math.max(0.4, Math.hypot(dx, dy)), angle = Math.atan2(dy, dx);
    let g = this.scene;
    if (!g) {
      const bodies = this.host.bodies.filter((b) => b.grabbable && !b.held);
      if (!bodies.length) return;
      for (const e of this.settles) if (e.body) e.step(9);
      const poses = bodies.map(poseOf);
      g = this.scene = { poses, base: poses, pivot: new Vector3(), mid0: new Vector3(), dist0: 1, angle0: 0, minS: 0, maxS: Infinity };
      for (const b of bodies) { g.pivot.addScaledVector(b.position, 1 / bodies.length); b.velocity.set(0, 0, 0); b.spin.set(0, 0, 0); }
      this.anchorScene(g, dist, angle);
    } else if (l.jumped || r.jumped) {
      g.base = g.poses.map((p) => poseOf(p.body));
      this.anchorScene(g, dist, angle);
    }
    const mx = (lp.x + rp.x) / 2 - g.mid0.x, my = (lp.y + rp.y) / 2 - g.mid0.y;
    let roll = angle - g.angle0;
    roll = Math.atan2(Math.sin(roll), Math.cos(roll));
    if (Math.abs(roll) < 0.05) roll = 0; else roll -= Math.sign(roll) * 0.05;
    q2.setFromAxisAngle(AXIS_Y, mx * 0.9);
    q2.premultiply(q1.setFromAxisAngle(AXIS_X, clamp(-my * 0.7, -1.4, 1.4)));
    q2.premultiply(q1.setFromAxisAngle(AXIS_Z, roll));
    let k = dist / g.dist0;
    k = clamp(Math.abs(k - 1) < 0.03 ? 1 : k - Math.sign(k - 1) * 0.03, g.minS, g.maxS);
    for (const p of g.base) {
      p.body.position.copy(p.p).sub(g.pivot).multiplyScalar(k).applyQuaternion(q2).add(g.pivot);
      p.body.position.z = Math.min(p.body.position.z, NEAREST);
      p.body.quaternion.copy(q2).multiply(p.q).normalize();
      p.body.setScale(p.s * k);
    }
  }

  private endScene(): void {
    const s = this.scene;
    if (!s) return;
    this.scene = null;
    this.left.leaving = this.right.leaving = true;
    const changed = s.poses.filter(moved);
    if (changed.length) this.host.onMoved(changed);
  }

  private anchorScene(g: SceneGrab, dist: number, angle: number): void {
    g.mid0.copy(this.left.point).add(this.right.point).multiplyScalar(0.5);
    g.dist0 = dist; g.angle0 = angle; g.minS = 0; g.maxS = Infinity;
    for (const p of g.base) { g.minS = Math.max(g.minS, MIN_SCALE / p.s); g.maxS = Math.min(g.maxS, MAX_SCALE / p.s); }
  }

  // ───────────── gestures ─────────────

  private updateDelete(hands: Record<Side, HandState>, dt: number): void {
    this.deleteTarget = null; this.deleteProgress = 0;
    for (const c of this.ctls) {
      // held still over the model: a hand on its way elsewhere may look like a thumbs down for a moment
      const down = c.present && hands[c.side].gesture === 'thumbsDown' && !c.hold && c.stillFor > 0.15;
      if (!down) { c.delMiss += dt; if (c.delMiss > 0.2) { c.delTarget = null; c.delTime = 0; c.delLatch = false; } }
      if (c.delLatch) continue;
      if (down) {
        if (!c.delTarget && c.hover && !c.hover.held) { c.delTarget = c.hover; c.delTime = 0; }
        if (c.delTarget && c.hover === c.delTarget && !c.delTarget.held) { c.delTime += dt; c.delMiss = 0; }
        else if ((c.delMiss += dt) > 0.25) { c.delTarget = null; c.delTime = 0; }
      }
      const target = c.delTarget;
      if (!target) continue;
      const k = c.delTime / DELETE_SECONDS;
      if (k > this.deleteProgress) { this.deleteTarget = target; this.deleteProgress = Math.min(1, k); }
      if (c.delTime >= DELETE_SECONDS - 1e-6) {
        c.delLatch = true; c.delTarget = null; c.delTime = 0; c.delMiss = 0;
        this.releaseAll(target);
        this.host.onDelete(target);
      }
    }
  }

  private updateSpread(hands: Record<Side, HandState>, capture: Record<Side, boolean>, dt: number): void {
    const l = this.left, r = this.right, sel = this.host.selected;
    const open = l.openFor > 0 && r.openFor > 0, L = hands.left.palm, R = hands.right.palm;
    if (sel) for (const c of this.ctls) if (c.leaving) {
      const p = hands[c.side].palm, wh = worldHalf(sel, v1);
      if (Math.abs(p.x - sel.position.x) > wh.x + 1.6 || Math.abs(p.y - sel.position.y) > wh.y + 1.6 || hands[c.side].gesture === 'fist') c.leaving = false;
    }
    let s = this.spread;
    if (s) {
      if (open) s.offFor = 0; else s.offFor += dt;
      // Pulling apart is a sideways movement; hands that sink are being put down.
      const sank = l.jumped || r.jumped || Math.abs((L.y + R.y) / 2 - s.y0) > (s.armed ? 0.9 : 0.35);
      if (s.offFor > 0.18 || s.body !== sel || sank) {
        if (s.armed) this.host.onExplodeEnd(s.body, s.e0);
        l.leaving = r.leaving = true;
        this.spread = null;
        return;
      }
      if (!open) return;
    } else {
      // Both open hands rest on either side of the selected model, then pull: nothing else counts.
      if (!sel || sel.held || !sel.grabbable || this.scene || l.leaving || r.leaving || capture.left || capture.right) return;
      // Hands that hang there while somebody talks are half open. These have to be flat.
      if (Math.min(hands.left.openness, hands.right.openness) < 0.76) return;
      if (Math.min(l.openFor, r.openFor, l.stillFor, r.stillFor) < 0.2) return;
      const wh = worldHalf(sel, v1), x = sel.position.x, y = sel.position.y;
      if (L.x > x || R.x < x || x - L.x > wh.x + 1.2 || R.x - x > wh.x + 1.2 || Math.abs(L.y - y) > wh.y + 0.7 || Math.abs(R.y - y) > wh.y + 0.7) return;
      s = this.spread = { body: sel, l0: L.x, r0: R.x, d0: R.x - L.x, y0: (L.y + R.y) / 2, e0: sel.explode, armed: false, offFor: 0 };
    }
    const d = R.x - L.x;
    if (!s.armed) {
      // still waiting: the starting distance follows a slow drift
      if (Math.min(l.stillFor, r.stillFor) > SPREAD_STILL) { const k = damp(1.5, dt); s.d0 += (d - s.d0) * k; s.l0 += (L.x - s.l0) * k; s.r0 += (R.x - s.r0) * k; }
      // Both hands have to pull. One that only goes away takes nothing apart.
      const a = s.l0 - L.x, b = R.x - s.r0, m = Math.max(Math.abs(a), Math.abs(b));
      if (Math.abs(d - s.d0) > SPREAD_START && a * b > 0 && Math.min(Math.abs(a), Math.abs(b)) > 0.3 * m) { s.armed = true; s.d0 += Math.sign(d - s.d0) * SPREAD_START; }
    }
    if (s.armed) s.body.explode = clamp(s.e0 + (d - s.d0) / 2.2);
  }

  // ───────────── inertia ─────────────

  private simulate(screen: Pick<ScreenInfo, 'width' | 'height'>, dt: number): void {
    for (const s of this.settles) if (s.body) s.step(dt);
    const hx = screen.width / 2, hy = screen.height / 2, k = Math.exp(-DAMPING * dt);
    for (const b of this.host.bodies) {
      if (b.held) continue;
      const v = b.velocity, w = b.spin;
      if (v.x || v.y || v.z) {
        b.position.addScaledVector(v, dt);
        v.multiplyScalar(k);
        const { seat } = this, wh = worldHalf(b, v1), away = (seat.z - b.position.z) / seat.z, cx = seat.x * (1 - away), cy = seat.y * (1 - away), lx = reachable(hx, wh.x, away), ly = reachable(hy, wh.y, away);
        bounce(b.position, v, 'x', cx - lx, cx + lx, dt);
        bounce(b.position, v, 'y', cy - ly, cy + ly, dt);
        bounce(b.position, v, 'z', -ROOM_DEPTH + Math.min(3, wh.z) + 0.2, 0.6, dt);
        if (v.lengthSq() < 0.0025) v.set(0, 0, 0);
      }
      if (w.x || w.y || w.z) {
        const s = w.length();
        b.quaternion.premultiply(q1.setFromAxisAngle(v1.copy(w).divideScalar(s), s * dt)).normalize();
        w.multiplyScalar(k);
        if (s < 0.05) w.set(0, 0, 0);
      }
    }
  }
}

/** How far from the middle a model may end up: it may hang over the edge of the picture, but not so far that it could
 *  not be reached again. `half`: of the screen, `away`: how much more of the room is visible at the model's depth. */
const reachable = (half: number, extent: number, away: number) => Math.max(half * 0.5, half - (0.3 * extent) / away) * away;

function bounce(p: Vector3, v: Vector3, a: 'x' | 'y' | 'z', lo: number, hi: number, dt: number): void {
  const over = p[a] > hi ? p[a] - hi : p[a] < lo ? p[a] - lo : 0;
  if (!over) return;
  if (over * v[a] > 0) v[a] *= -0.45;
  p[a] -= over * damp(9, dt);
  // keep it awake until it is back inside
  if (Math.abs(over) > 0.02 && Math.abs(v[a]) < 0.06) v[a] = -Math.sign(over) * 0.06;
}

const differs = (a: Pose, p: Vector3, q: Quaternion, s: number) =>
  p.distanceToSquared(a.p) > 1e-4 || q.angleTo(a.q) > 0.01 || Math.abs(s / a.s - 1) > 0.005;
export const moved = (a: Pose): boolean => differs(a, a.body.position, a.body.quaternion, a.body.size);
