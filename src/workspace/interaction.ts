import { Matrix4, Quaternion, Vector3 } from 'three';
import type { HandState, ScreenInfo, Side, Vec3 } from '../core/types';
import { ROOM_DEPTH } from '../core/projection';
import { clamp, damp, smoothstep } from '../core/math';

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

export interface InteractionHost {
  readonly bodies: readonly Body[];
  readonly selected: Body | null;
  onGrab(body: Body, side: Side, hands: number, at: Vector3): void;
  onRelease(body: Body, side: Side, thrown: boolean): void;
  /** Bodies moved by the user; `before` holds the poses they had. */
  onMoved(before: Pose[]): void;
  onDoublePinch(body: Body): void;
  onDelete(body: Body): void;
  onExplodeEnd(body: Body, from: number): void;
}

const THROW_SPEED = 2.4;       // units/s; below this a release is a precise placement
const THROW_MAX = 13;
const DAMPING = 1.35;
const SLACK_XY = 0.012, SLACK_Z = 0.05;
const ROT_DEAD = 0.036;        // rad
const DELETE_SECONDS = 1;
const TAP_SECONDS = 0.32, DOUBLE_GAP = 0.45;

const AXIS_X = new Vector3(1, 0, 0), AXIS_Y = new Vector3(0, 1, 0), AXIS_Z = new Vector3(0, 0, 1);
const v1 = new Vector3(), v2 = new Vector3(), v3 = new Vector3(), v4 = new Vector3();
const q1 = new Quaternion(), q2 = new Quaternion();
const m1 = new Matrix4();
const angleOf = (q: Quaternion) => 2 * Math.acos(Math.min(1, Math.abs(q.w)));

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
 * and what the user judges by is the picture, so the hand is first slid along the line of sight to the body's depth.
 */
export function touchScore(b: Body, p: Vec3, eye: Vec3, slack = 1): number {
  const wh = worldHalf(b, v4);
  const depth = Math.max(0, Math.abs(p.z - b.position.z) - wh.z) / (2.6 * slack);
  if (depth > 1 || eye.z - p.z < 0.3 || eye.z - b.position.z < 0.3) return Infinity;
  const k = (eye.z - b.position.z) / (eye.z - p.z);
  v1.set(eye.x + (p.x - eye.x) * k, eye.y + (p.y - eye.y) * k, b.position.z);
  const dist = v2.copy(v1).sub(b.position).length();
  const lateral = closestInBox(b, v1, v3).sub(v1).length();
  const radius = Math.max(wh.x, wh.y), margin = (0.3 + 0.1 * Math.min(3, radius)) * slack;
  if (lateral > margin) return Infinity;
  return lateral / margin + depth * 0.5 + 0.6 * dist / (radius + margin);
}

type GrabKind = 'pinch' | 'fist';

class HandCtl {
  hover: Body | null = null;
  hold: Hold | null = null;
  kind: GrabKind = 'pinch';
  /** raw reference point of this frame, and the same after the jitter slack */
  readonly raw = new Vector3();
  readonly point = new Vector3();
  readonly rot = new Quaternion();
  readonly prevRot = new Quaternion();
  present = false;
  absentFor = 1;
  sinceAbsent = 0;
  /** set when the reference point jumped: holds must re-anchor instead of following */
  jumped = true;
  wasFist = true;
  fistOff = 0;
  emptyPinch = false;
  openFor = 0;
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
  constructor(readonly side: Side) {}
}

const HIST = 24;

class Hold {
  body!: Body;
  readonly hands: HandCtl[] = [];
  before!: Pose;
  /** which hands drove the last frame, to notice changes */
  mask = 0;
  // one hand
  readonly rotInv = new Quaternion();
  readonly q0 = new Quaternion();
  readonly dq = new Quaternion();
  readonly rel = new Vector3();
  readonly carry = new Vector3();
  // two hands
  dist0 = 1; s0 = 1; ratio = 1;
  readonly dir = new Vector3();
  readonly turn = new Quaternion();
  // throw estimation: pose history
  readonly ht = new Float64Array(HIST);
  readonly hp = Array.from({ length: HIST }, () => new Vector3());
  readonly hq = Array.from({ length: HIST }, () => new Quaternion());
  n = 0;
  clearHistory() { this.n = 0; }
  record(t: number) {
    const i = this.n++ % HIST;
    this.ht[i] = t; this.hp[i].copy(this.body.position); this.hq[i].copy(this.body.quaternion);
  }
  /** Mean motion over the last ~90 ms. */
  motion(t: number, vel: Vector3, spin: Vector3): boolean {
    vel.set(0, 0, 0); spin.set(0, 0, 0);
    if (this.n < 3) return false;
    const last = (this.n - 1) % HIST;
    let i = this.n - 1;
    const oldest = Math.max(0, this.n - HIST);
    while (i > oldest && t - this.ht[i % HIST] < 0.09) i--;
    i %= HIST;
    const dt = this.ht[last] - this.ht[i];
    if (dt < 0.04 || t - this.ht[last] > 0.12) return false;
    vel.copy(this.hp[last]).sub(this.hp[i]).divideScalar(dt);
    q1.copy(this.hq[i]).invert().premultiply(this.hq[last]);
    if (q1.w < 0) q1.set(-q1.x, -q1.y, -q1.z, -q1.w);
    const a = angleOf(q1), s = Math.sin(a / 2);
    if (s > 1e-4) spin.set(q1.x, q1.y, q1.z).multiplyScalar(a / s / dt);
    return true;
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
  private scene: SceneGrab | null = null;
  private spread: { body: Body; d0: number; e0: number; armed: boolean; offFor: number } | null = null;
  private pushed: { before: Pose; body: Body; t: number } | null = null;
  private t = 0;
  /** delete countdown for the visuals */
  deleteTarget: Body | null = null;
  deleteProgress = 0;

  constructor(private readonly host: InteractionHost) {}

  get orbiting() { return this.scene !== null; }
  get spreading() { return this.spread?.armed === true; }

  update(hands: Record<Side, HandState>, eye: Vec3, screen: Pick<ScreenInfo, 'width' | 'height'>, capture: Record<Side, boolean>, dt: number): void {
    this.t += dt;
    for (const c of this.ctls) this.readHand(c, hands[c.side], dt);
    for (const c of this.ctls) this.updateHover(c, hands[c.side], eye, capture[c.side]);
    for (const c of this.ctls) this.updateGrab(c, hands[c.side], capture[c.side], dt);
    for (let i = this.holds.length - 1; i >= 0; i--) this.moveHold(this.holds[i], dt);
    this.updateScene();
    this.updateDelete(hands, dt);
    this.updateSpread(hands, capture, dt);
    this.updatePush(hands, capture, dt);
    this.simulate(screen, dt);
    for (const b of this.host.bodies) { b.hovered = false; b.held = 0; }
    for (const c of this.ctls) if (c.hover && !c.hold) c.hover.hovered = true;
    for (const h of this.holds) h.body.held = h.hands.length;
  }

  /** Let go of everything (mode change, undo, removal). */
  releaseAll(only?: Body): void {
    for (const c of this.ctls) {
      if (c.hold && (!only || c.hold.body === only)) this.letGo(c, false);
      if (!only || c.hover === only) c.hover = null;
      if (!only || c.tapBody === only) c.tapBody = null;
      if (!only || c.delTarget === only) { c.delTarget = null; c.delTime = 0; }
      if (!only) c.emptyPinch = false;
    }
    this.scene = null;
    if (!only || this.spread?.body === only) this.spread = null;
    if (!only || this.pushed?.body === only) this.pushed = null;
    if (!only || this.deleteTarget === only) { this.deleteTarget = null; this.deleteProgress = 0; }
  }

  // ───────────── hands ─────────────

  private readHand(c: HandCtl, h: HandState, dt: number): void {
    const wasPresent = c.present;
    c.present = h.present;
    c.jumped = false;
    if (!h.present) { c.absentFor += dt; c.sinceAbsent = 0; c.openFor = 0; return; }
    c.sinceAbsent += dt;
    const src = c.hold && c.kind === 'fist' ? h.palm : h.pinchPoint;
    const px = c.raw.x, py = c.raw.y, pz = c.raw.z;
    c.raw.set(src.x, src.y, src.z);
    c.rot.set(h.rotation.x, h.rotation.y, h.rotation.z, h.rotation.w).normalize();
    if (!wasPresent) {
      c.jumped = true; c.wasFist = h.gesture === 'fist';
    } else {
      const move = Math.hypot(c.raw.x - px, c.raw.y - py, c.raw.z - pz);
      if (move > 1.6 + 45 * dt) c.jumped = true;             // tracker re-acquired somewhere else
      if (angleOf(q1.copy(c.prevRot).invert().multiply(c.rot)) > 1.3) c.jumped = true;
      c.pressMove = Math.max(c.pressMove, c.pressPos.distanceTo(c.raw));
    }
    c.absentFor = 0;
    c.prevRot.copy(c.rot);
    if (c.jumped) c.point.copy(c.raw);
    else {
      const p = c.point, r = c.raw;
      let d = r.x - p.x; if (Math.abs(d) > SLACK_XY) p.x += d - Math.sign(d) * SLACK_XY;
      d = r.y - p.y; if (Math.abs(d) > SLACK_XY) p.y += d - Math.sign(d) * SLACK_XY;
      d = r.z - p.z; if (Math.abs(d) > SLACK_Z) p.z += (d - Math.sign(d) * SLACK_Z) * damp(28, dt);
    }
    c.openFor = h.gesture === 'open' && !h.pinch[0].down ? c.openFor + dt : 0;
  }

  /** Re-seat the filtered point after switching between pinch point and palm. */
  private reseat(c: HandCtl, h: HandState): void {
    const s = c.kind === 'fist' ? h.palm : h.pinchPoint;
    c.raw.set(s.x, s.y, s.z); c.point.copy(c.raw); c.jumped = true;
  }

  private updateHover(c: HandCtl, h: HandState, eye: Vec3, captured: boolean): void {
    if (c.hold) { c.hover = c.hold.body; return; }
    if (!c.present || captured || c.emptyPinch) { c.hover = null; return; }
    let best: Body | null = null, bestScore = Infinity;
    for (const b of this.host.bodies) {
      if (!b.grabbable) continue;
      const mine = b === c.hover;
      // a held model is easy to reach with the second hand: it is usually gripped beside its edge
      const slack = b.held ? 2.2 : mine ? 1.25 : 1;
      let s = Math.min(touchScore(b, h.pinchPoint, eye, slack), touchScore(b, h.palm, eye, slack) + 0.15);
      if (s === Infinity) continue;
      if (mine) s -= 0.2;
      if (s < bestScore) { bestScore = s; best = b; }
    }
    c.hover = best;
  }

  private updateGrab(c: HandCtl, h: HandState, captured: boolean, dt: number): void {
    const pinch = h.pinch[0], fist = h.gesture === 'fist';
    if (c.hold) {
      let keep: boolean;
      if (!c.present) keep = pinch.down || c.kind === 'fist' ? c.absentFor < 1 : false;
      else if (c.kind === 'pinch') {
        keep = pinch.down;
        if (!keep && fist) { c.kind = 'fist'; c.fistOff = 0; this.reseat(c, h); keep = true; }
      } else if (fist) { c.fistOff = 0; keep = true; }
      else {
        c.fistOff += dt;
        keep = c.fistOff < 0.1 && h.openness < 0.55;
        if (!keep && pinch.down) { c.kind = 'pinch'; this.reseat(c, h); keep = true; }
      }
      if (!keep) this.letGo(c, true);
    } else if (c.present && !captured) {
      const pinched = pinch.pressed && pinch.down, closed = fist && !c.wasFist;
      if (pinched || closed) {
        if (c.hover) this.take(c, h, c.hover, pinched ? 'pinch' : 'fist');
        else if (pinched) c.emptyPinch = true;
      }
    }
    if (!pinch.down || !c.present) c.emptyPinch = false;
    if (c.present) c.wasFist = fist;
  }

  private take(c: HandCtl, h: HandState, body: Body, kind: GrabKind): void {
    c.kind = kind; c.fistOff = 0; c.hover = body;
    this.reseat(c, h);
    c.double = kind === 'pinch' && c.tapBody === body && this.t - c.tapAt < DOUBLE_GAP;
    c.pressAt = this.t; c.pressMove = 0; c.pressPos.copy(c.raw);
    let hold = this.holds.find((x) => x.body === body);
    if (!hold) {
      hold = new Hold();
      hold.body = body;
      // grabbing something that is still coasting from a push belongs to the same user action
      hold.before = this.pushed?.body === body ? this.pushed.before : poseOf(body);
      if (this.pushed?.body === body) this.pushed = null;
      this.holds.push(hold);
      body.velocity.set(0, 0, 0); body.spin.set(0, 0, 0);
    }
    hold.hands.push(c); hold.mask = -1;
    c.hold = hold;
    body.held = hold.hands.length;
    if (this.spread?.body === body) this.spread = null;
    this.host.onGrab(body, c.side, hold.hands.length, c.point);
  }

  private letGo(c: HandCtl, allowThrow: boolean): void {
    const hold = c.hold!;
    const body = hold.body;
    c.hold = null; c.hover = body;
    hold.hands.splice(hold.hands.indexOf(c), 1); hold.mask = -1;
    body.held = hold.hands.length;

    const tap = c.kind === 'pinch' && allowThrow && this.t - c.pressAt < TAP_SECONDS && c.pressMove < 0.3;
    if (hold.hands.length) { c.tapBody = null; this.host.onRelease(body, c.side, false); return; }
    this.holds.splice(this.holds.indexOf(hold), 1);

    let thrown = false;
    // Right after a dropout the measured speed is meaningless, so the model just stays where it is.
    if (allowThrow && !tap && c.present && c.sinceAbsent > 0.2 && hold.motion(this.t, v1, v2)) {
      v1.z *= 0.75;
      const speed = v1.length();
      if (speed > THROW_SPEED) {
        thrown = true;
        body.velocity.copy(v1).multiplyScalar(Math.min(1, THROW_MAX / speed));
        body.spin.copy(v2).clampLength(0, 7);
      }
    }
    if (tap && c.pressMove < 0.12) this.restore(hold.before);
    else if (thrown || moved(hold.before)) this.host.onMoved([hold.before]);
    this.host.onRelease(body, c.side, thrown);
    if (tap) {
      if (c.double) { c.tapBody = null; this.host.onDoublePinch(body); }
      else { c.tapBody = body; c.tapAt = this.t; }
    } else c.tapBody = null;
  }

  private restore(p: Pose): void { p.body.position.copy(p.p); p.body.quaternion.copy(p.q); p.body.setScale(p.s); }

  // ───────────── holding ─────────────

  private moveHold(hold: Hold, dt: number): void {
    const b = hold.body;
    let a: HandCtl | null = null, z: HandCtl | null = null, mask = 0, jumped = false;
    for (const c of hold.hands) {
      if (!c.present) continue;
      if (a) z = c; else a = c;
      mask |= c.side === 'left' ? 1 : 2;
      jumped ||= c.jumped;
    }
    if (!a) { hold.mask = 0; hold.clearHistory(); return; }
    if (z && a.side === 'right') { const s = a; a = z; z = s; }
    if (mask !== hold.mask || jumped) { this.anchor(hold, a, z); hold.mask = mask; hold.clearHistory(); hold.record(this.t); return; }

    if (!z) {
      this.follow(hold.dq, q2.copy(a.rot).multiply(hold.rotInv), dt, 22);
      b.quaternion.copy(hold.dq).multiply(hold.q0).normalize();
      b.position.copy(hold.rel).applyQuaternion(hold.dq).add(hold.carry).add(a.point);
    } else {
      const d = v1.copy(z.point).sub(a.point), len = Math.max(0.05, d.length());
      d.divideScalar(len);
      // The line between two hands that almost touch has no reliable direction.
      const w = smoothstep(0.25, 0.7, len);
      q2.setFromUnitVectors(hold.dir, d);
      if (w < 1) q2.slerp(q1.identity(), 1 - w);
      hold.turn.premultiply(q2).normalize();
      hold.dir.copy(d);
      this.follow(hold.dq, hold.turn, dt, 26);
      const want = Math.max(0.3, len) / hold.dist0;
      if (Math.abs(want / hold.ratio - 1) > 0.006) hold.ratio += (want - hold.ratio) * damp(30, dt);
      const s = clamp(hold.s0 * hold.ratio, MIN_SCALE, MAX_SCALE);
      b.setScale(s);
      b.quaternion.copy(hold.dq).multiply(hold.q0).normalize();
      b.position.copy(hold.rel).multiplyScalar(s / hold.s0).applyQuaternion(hold.dq).add(hold.carry)
        .addScaledVector(a.point, 0.5).addScaledVector(z.point, 0.5);
    }
    b.position.z = clamp(b.position.z, -ROOM_DEPTH + 0.3, 3);
    hold.record(this.t);
  }

  /** Express the current pose relative to the hand(s), so following continues from exactly here. */
  private anchor(hold: Hold, a: HandCtl, z: HandCtl | null): void {
    const b = hold.body;
    const ref = z ? v3.copy(a.point).add(z.point).multiplyScalar(0.5) : v3.copy(a.point);
    // Turn about the nearest spot ON the model, not about a hand floating in front of it.
    const pivot = closestInBox(b, ref, v2);
    hold.rel.copy(b.position).sub(pivot);
    hold.carry.copy(pivot).sub(ref);
    hold.q0.copy(b.quaternion);
    hold.dq.identity();
    hold.rotInv.copy(a.rot).invert();
    if (z) {
      const d = v1.copy(z.point).sub(a.point), len = Math.max(0.05, d.length());
      hold.dir.copy(d).divideScalar(len);
      hold.dist0 = Math.max(0.3, len); hold.s0 = b.size; hold.ratio = 1;
      hold.turn.identity();
    }
  }

  /** Slerp with a dead zone: jitter smaller than ROT_DEAD never reaches the model. */
  private follow(cur: Quaternion, target: Quaternion, dt: number, rate: number): void {
    const a = cur.angleTo(target);
    if (a > ROT_DEAD) cur.slerp(target, ((a - ROT_DEAD) / a) * damp(rate, dt));
  }

  // ───────────── whole scene ─────────────

  private updateScene(): void {
    const l = this.left, r = this.right;
    if (!(l.emptyPinch && r.emptyPinch && l.present && r.present)) {
      const s = this.scene;
      if (s) {
        this.scene = null;
        const changed = s.poses.filter(moved);
        if (changed.length) this.host.onMoved(changed);
      }
      return;
    }
    const lp = l.point, rp = r.point;
    const dx = rp.x - lp.x, dy = rp.y - lp.y;
    const dist = Math.max(0.4, Math.hypot(dx, dy)), angle = Math.atan2(dy, dx);
    let g = this.scene;
    if (!g) {
      const bodies = this.host.bodies.filter((b) => b.grabbable && !b.held);
      if (!bodies.length) return;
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
      p.body.position.z = Math.min(p.body.position.z, 3);
      p.body.quaternion.copy(q2).multiply(p.q).normalize();
      p.body.setScale(p.s * k);
    }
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
      const down = c.present && hands[c.side].gesture === 'thumbsDown' && !c.hold;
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
    const open = l.openFor > 0 && r.openFor > 0;
    let s = this.spread;
    if (s) {
      if (open) s.offFor = 0; else s.offFor += dt;
      if (s.offFor > 0.18 || s.body !== sel) {
        if (s.armed) this.host.onExplodeEnd(s.body, s.e0);
        this.spread = null;
        return;
      }
      if (!open) return;
    } else {
      if (!sel || sel.held || !sel.grabbable || l.openFor < 0.2 || r.openFor < 0.2 || capture.left || capture.right) return;
      const L = hands.left.palm, R = hands.right.palm, wh = worldHalf(sel, v1);
      const mx = (L.x + R.x) / 2, my = (L.y + R.y) / 2, reach = 0.7;
      const around = L.x < sel.position.x + 0.1 && R.x > sel.position.x - 0.1;
      if (!around || Math.abs(mx - sel.position.x) > wh.x * 0.6 + reach || Math.abs(my - sel.position.y) > wh.y * 0.6 + reach) return;
      s = this.spread = { body: sel, d0: Math.hypot(R.x - L.x, R.y - L.y), e0: sel.explode, armed: false, offFor: 0 };
    }
    const L = hands.left.palm, R = hands.right.palm;
    const d = Math.hypot(R.x - L.x, R.y - L.y);
    if (!s.armed && Math.abs(d - s.d0) > 0.35) { s.armed = true; s.d0 += Math.sign(d - s.d0) * 0.35; }
    if (s.armed) s.body.explode = clamp(s.e0 + (d - s.d0) / 2.6);
  }

  private updatePush(hands: Record<Side, HandState>, capture: Record<Side, boolean>, dt: number): void {
    if (this.pushed) {
      const p = this.pushed;
      p.t += dt;
      if (p.t > 0.25 && p.body.velocity.lengthSq() < 1e-6) { this.pushed = null; if (moved(p.before)) this.host.onMoved([p.before]); }
    }
    if (this.spread) return;
    for (const c of this.ctls) {
      if (c.hold || !c.present || c.jumped || capture[c.side] || c.openFor < 0.1 || c.sinceAbsent < 0.25) continue;
      const h = hands[c.side], vel = v2.set(h.velocity.x, h.velocity.y, h.velocity.z), speed = vel.length();
      if (speed < 3.2 || speed > 60) continue;
      vel.divideScalar(speed);
      // only with the flat of the hand, so reaching for a model does not shove it away
      const face = v3.set(0, 0, 1).applyQuaternion(c.rot);
      if (Math.abs(face.dot(vel)) < 0.6) continue;
      for (const b of this.host.bodies) {
        if (b.held || !b.grabbable) continue;
        v1.set(h.palm.x, h.palm.y, h.palm.z);
        const gap = closestInBox(b, v1, v4).sub(v1);
        if (gap.x * gap.x + gap.y * gap.y > 0.2 * 0.2 || Math.abs(gap.z) > 0.7) continue;
        v1.sub(b.position); // contact arm
        if (v1.dot(vel) > 0.1) continue;               // moving away from the centre
        const gain = Math.min(4.5, speed * 0.55) - b.velocity.dot(vel);
        if (gain <= 0) continue;
        if (this.pushed?.body !== b) {
          if (this.pushed && moved(this.pushed.before)) this.host.onMoved([this.pushed.before]);
          this.pushed = { before: poseOf(b), body: b, t: 0 };
        }
        this.pushed!.t = 0;
        b.velocity.addScaledVector(vel, gain);
        b.spin.addScaledVector(v1.cross(vel), gain * 0.35).clampLength(0, 3);
      }
    }
  }

  // ───────────── inertia ─────────────

  private simulate(screen: Pick<ScreenInfo, 'width' | 'height'>, dt: number): void {
    const hx = screen.width / 2, hy = screen.height / 2, k = Math.exp(-DAMPING * dt);
    for (const b of this.host.bodies) {
      if (b.held) continue;
      const v = b.velocity, w = b.spin;
      if (v.x || v.y || v.z) {
        b.position.addScaledVector(v, dt);
        v.multiplyScalar(k);
        const wh = worldHalf(b, v1);
        bounce(b.position, v, 'x', -wall(hx, wh.x), wall(hx, wh.x), dt);
        bounce(b.position, v, 'y', -wall(hy, wh.y), wall(hy, wh.y), dt);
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

/** How far the centre may drift: large models may overlap the wall, but never leave the view. */
const wall = (half: number, extent: number) => Math.max(half * 0.5, half - extent * 0.6);

function bounce(p: Vector3, v: Vector3, a: 'x' | 'y' | 'z', lo: number, hi: number, dt: number): void {
  const over = p[a] > hi ? p[a] - hi : p[a] < lo ? p[a] - lo : 0;
  if (!over) return;
  if (over * v[a] > 0) v[a] *= -0.45;
  p[a] -= over * damp(9, dt);
  // keep it awake until it is back inside
  if (Math.abs(over) > 0.02 && Math.abs(v[a]) < 0.06) v[a] = -Math.sign(over) * 0.06;
}

export function moved(p: Pose): boolean {
  const b = p.body;
  return b.position.distanceToSquared(p.p) > 1e-4 || b.quaternion.angleTo(p.q) > 0.01 || Math.abs(b.size / p.s - 1) > 0.005;
}
