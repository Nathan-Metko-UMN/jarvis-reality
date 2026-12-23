/** Gesture state machines. Pure logic: fed plain numbers, unit-tested, no Three.js and no audio. */
import type { FrameContext, HandState, ScreenInfo, Side, Vec3 } from '../core/types';
import { clamp, damp, lerp } from '../core/math';
import { armLift, grooveDensity, handLift, stageDistance, toPx, toStage } from './mapping';

/** How long a hand may be untracked before its sound lets go (on top of the tracker's own grace). */
export const LOSS_HOLD = 0.45;
const RESUME = 0.22;
/** seconds between the point where a pinch lets go and the moment the tracker is sure of it */
const LET_GO = 0.06, TRAIL = 12;
const TIPS = [4, 8, 12, 16, 20];
const tmp = { x: 0, y: 0 };

/**
 * One hand as the instruments see it. While the hand works the UI, or tracking drops out for a moment,
 * the values FREEZE instead of vanishing, then ease back, so sustained sound neither cuts nor jumps.
 */
export class HandInput {
  state: 'gone' | 'live' | 'held' = 'gone';
  /** the UI, a switch gesture or a build-up owns this hand */
  captured = false;
  /** Set by the instrument: mid-grab, must not be captured. */
  engaged = false;
  /** palm / pinch point in stage coordinates */
  x = 0; y = 0; px = 0; py = 0; z = 0; roll = 0; spread = 0; openness = 1; speed = 0;
  readonly curl = new Float32Array(5);
  readonly palm: Vec3 = { x: 0, y: 0, z: 0 };
  readonly pinchPoint: Vec3 = { x: 0, y: 0, z: 0 };
  readonly tips: Vec3[] = TIPS.map(() => ({ x: 0, y: 0, z: 0 }));
  readonly wrist: Vec3 = { x: 0, y: 0, z: 0 };
  /** The same points as the user sees them, in window pixels (see `project`). */
  readonly at = { palm: { x: 0, y: 0 }, pinch: { x: 0, y: 0 }, wrist: { x: 0, y: 0 }, tips: TIPS.map(() => ({ x: 0, y: 0 })) };
  /** Where the pinch was just before the fingers opened: opening them drags the point along. */
  readonly let = { x: 0, y: 0, z: 0 };
  private readonly trail = Array.from({ length: TRAIL }, () => ({ x: 0, y: 0, z: 0, at: -1 })); private head = 0; private clock = 0;
  /** Index pinch, continuous across short tracking loss. */
  grip = false; gripStart = false; gripEnd = false;
  fist = false; fistStart = false;
  raw!: HandState;
  private lostFor = 0; private ease = 1; private prevDown = false; private fistFor = 0; private openFor = 0;

  constructor(readonly side: Side) {}
  get usable(): boolean { return this.state !== 'gone'; }
  get live(): boolean { return this.state === 'live'; }
  /** live and past the glide that follows a dropout: its movement is the user's */
  get steady(): boolean { return this.state === 'live' && this.ease >= 1; }

  reset(): void {
    this.state = 'gone'; this.captured = this.engaged = this.grip = this.gripStart = this.gripEnd = false;
    this.fist = this.fistStart = this.prevDown = false; this.fistFor = this.openFor = this.lostFor = 0; this.ease = 1;
  }

  update(h: HandState, captured: boolean, dt: number, s: ScreenInfo): void {
    this.raw = h; this.captured = captured; this.clock += dt;
    this.gripStart = this.gripEnd = this.fistStart = false;
    const down = h.present && h.pinch[0].down;
    const pressed = down && !this.prevDown;
    this.prevDown = down;
    if (h.present && !captured) {
      if (this.state === 'gone') { this.ease = 1; }
      else if (this.state === 'held') this.ease = 0;
      this.state = 'live'; this.lostFor = 0;
      this.follow(h, dt, s);
      // After a dropout the tracker may need a few frames to see the pinch again.
      if (pressed && !this.grip) { this.grip = this.gripStart = true; for (const p of this.trail) p.at = -1; }
      else if (!down && this.grip && this.ease > 0.35) { this.grip = false; this.gripEnd = true; this.letGo(); }
      if (this.grip && down) this.remember();
      this.updateFist(h, dt);
    } else if (this.state !== 'gone') {
      this.state = 'held'; this.speed = 0;
      if (!h.present) this.lostFor += dt;
      if (this.lostFor > LOSS_HOLD) {
        this.state = 'gone'; this.engaged = false; this.fist = false; this.fistFor = 0;
        if (this.grip) { this.grip = false; this.gripEnd = true; this.letGo(); }
      }
    }
  }

  project(eye: Vec3, s: ScreenInfo): void {
    const a = this.at;
    toPx(this.palm, eye, s, a.palm); toPx(this.pinchPoint, eye, s, a.pinch); toPx(this.wrist, eye, s, a.wrist);
    for (let i = 0; i < 5; i++) toPx(this.tips[i], eye, s, a.tips[i]);
  }

  private remember(): void {
    const p = this.trail[this.head]; this.head = (this.head + 1) % TRAIL;
    p.x = this.px; p.y = this.py; p.z = this.z; p.at = this.clock;
  }
  private letGo(): void {
    const o = this.let; let best = -1;
    o.x = this.px; o.y = this.py; o.z = this.z;
    for (const p of this.trail) if (p.at > best && p.at <= this.clock - LET_GO) { best = p.at; o.x = p.x; o.y = p.y; o.z = p.z; }
  }

  private updateFist(h: HandState, dt: number): void {
    const e = h.extended, up = e[1] || e[2] || e[3] || e[4]; // a pointing hand is nearly as closed as a fist
    const closed = h.gesture === 'fist' || (!up && h.openness < 0.2), open = h.gesture !== 'fist' && (up || h.openness > 0.42);
    this.fistFor = closed ? this.fistFor + dt : 0;
    this.openFor = open ? this.openFor + dt : 0;
    if (!this.fist && this.fistFor > 0.05) this.fist = this.fistStart = true;
    else if (this.fist && this.openFor > 0.08) this.fist = false;
  }

  private follow(h: HandState, dt: number, s: ScreenInfo): void {
    this.ease = Math.min(1, this.ease + dt / RESUME);
    const k = this.ease >= 1 ? 1 : damp(lerp(7, 55, this.ease), dt);
    const mix = (a: number, b: number) => a + (b - a) * k;
    const mix3 = (o: Vec3, p: Vec3) => { o.x += (p.x - o.x) * k; o.y += (p.y - o.y) * k; o.z += (p.z - o.z) * k; };
    mix3(this.palm, h.palm); mix3(this.pinchPoint, h.pinchPoint); mix3(this.wrist, h.points[0]);
    for (let i = 0; i < 5; i++) { mix3(this.tips[i], h.points[TIPS[i]] ?? h.palm); this.curl[i] = mix(this.curl[i], h.curl[i]); }
    this.roll = mix(this.roll, h.roll); this.spread = mix(this.spread, h.spread); this.openness = mix(this.openness, h.openness);
    toStage(this.palm, s, tmp); this.x = tmp.x; this.y = tmp.y;
    toStage(this.pinchPoint, s, tmp); this.px = tmp.x; this.py = tmp.y; this.z = this.pinchPoint.z;
    this.speed = Math.hypot(h.velocity.x, h.velocity.y, h.velocity.z);
  }
}

// ── instrument switching ─────────────────────────────────────────────
export const SWITCH_HOLD = 0.9;
/** 'rock' = next, 'phone' = previous. Flicker-tolerant, needs a still hand, re-arms only after the sign is dropped. */
export class SwitchGesture {
  progress = 0; dir: 1 | -1 = 1;
  private armed = true; private off = 0;
  get active(): boolean { return this.progress > 0.12; }
  reset(): void { this.progress = 0; this.off = 0; this.armed = true; }
  update(dt: number, gesture: string, speed: number, allowed: boolean, hold = SWITCH_HOLD): 0 | 1 | -1 {
    const dir = gesture === 'rock' ? 1 : gesture === 'phone' ? -1 : 0;
    if (!dir) {
      this.off += dt;
      if (this.off > 0.2) this.armed = true;
      if (this.off > 0.08) this.progress = Math.max(0, this.progress - dt * 4);
      return 0;
    }
    if (dir !== this.dir) { this.dir = dir; this.progress = 0; }
    this.off = 0;
    if (!allowed || !this.armed) { this.progress = 0; return 0; }
    if (speed < 4) this.progress += dt / hold;
    if (this.progress < 1) return 0;
    this.progress = 0; this.armed = false;
    return dir;
  }
}

// ── arm FX ───────────────────────────────────────────────────────────
export const LIFT_HIGH = 0.78;
const LIFT_EXIT = 0.5;
const LIFT_LOW = 0.18;
/** Seconds from the start of the build-up to full intensity. */
export const BUILD_TIME = 7;
export type ArmEvent = 'none' | 'build' | 'drop' | 'cancel';
/** Both arms up = build-up; a fast fall = drop; a slow one just lets go. */
export class ArmFxMachine {
  state: 'idle' | 'build' = 'idle';
  /** 0..1 */
  build = 0; wide = 0;
  private dwell = 0; private wideDwell = 0; private sinceHigh = 0; private heldTime = 0; private cooldown = 0;
  private unknown = 0;
  reset(): void { this.state = 'idle'; this.build = this.wide = this.dwell = this.wideDwell = this.sinceHigh = this.heldTime = this.cooldown = this.unknown = 0; }

  /** lifts: -1..1 or null when that arm is not visible. `busy`: a hand is gripping an instrument. */
  update(dt: number, left: number | null, right: number | null, spread: number, busy: boolean): ArmEvent {
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.updateWide(dt, spread, busy);
    if (this.state === 'idle') {
      const up = left !== null && right !== null && left > LIFT_HIGH && right > LIFT_HIGH && !busy && this.cooldown <= 0;
      this.dwell = up ? this.dwell + dt : 0;
      if (this.dwell < 0.9) return 'none';
      this.state = 'build'; this.build = this.heldTime = this.sinceHigh = this.unknown = 0;
      return 'build';
    }
    // Raised hands easily leave the picture through the top: unseen arms count as still up, for a while.
    const lost = left === null && right === null;
    this.unknown = lost ? this.unknown + dt : 0;
    if (this.unknown > 5) return this.end('cancel');
    const low = lost ? 1 : Math.min(left ?? 1, right ?? 1), high = lost ? 1 : Math.max(left ?? -1, right ?? -1);
    this.heldTime += dt;
    if (low > LIFT_EXIT) { this.sinceHigh = 0; this.build = clamp(this.heldTime / BUILD_TIME); return 'none'; }
    this.sinceHigh += dt;
    if (high < LIFT_LOW) return this.end(this.sinceHigh < 0.5 && this.heldTime > 0.6 ? 'drop' : 'cancel');
    return this.sinceHigh > 0.9 ? this.end('cancel') : 'none';
  }
  private updateWide(dt: number, spread: number, busy: boolean): void {
    this.wideDwell = spread > 0 && !busy ? this.wideDwell + dt : 0;
    const target = this.wideDwell > 0.8 ? clamp(spread) : 0;
    this.wide += (target - this.wide) * damp(target > this.wide ? 4 : 3, dt);
    if (this.wide < 0.002) this.wide = 0;
  }
  private end(e: 'drop' | 'cancel'): ArmEvent {
    this.state = 'idle'; this.dwell = 0; this.cooldown = 0.8;
    return e;
  }
}
/** Reads lifts and spread from arms, or from the raw hands where the pose model sees no arms. `skip`: that hand works a control. */
export function readArms(c: FrameContext, skipL: boolean, skipR: boolean, out: { left: number | null; right: number | null; spread: number }): void {
  const { arms, hands } = c.tracking;
  toStage(hands.left.palm, c.screen, sl); toStage(hands.right.palm, c.screen, sr);
  const l = hands.left.present && !skipL, r = hands.right.present && !skipR;
  out.left = arms.left.present ? armLift(arms.left.raise, arms.left.extension) : l ? handLift(sl.y) : null;
  out.right = arms.right.present ? armLift(arms.right.raise, arms.right.extension) : r ? handLift(sr.y) : null;
  if (skipL || skipR) out.spread = 0;
  else if (arms.left.present && arms.right.present) {
    const ext = Math.min(arms.left.extension, arms.right.extension), off = Math.max(Math.abs(arms.left.raise), Math.abs(arms.right.raise));
    out.spread = off < 0.42 ? clamp((ext - 0.92) / 0.06) : 0;
  } else out.spread = l && r && sl.y > -0.5 && sr.y > -0.5 ? clamp((stageDistance(sl.x, sl.y, sr.x, sr.y, c.screen) - 0.9) / 0.06) : 0;
}
const sl = { x: 0, y: 0 }, sr = { x: 0, y: 0 };

// ── time ribbon ──────────────────────────────────────────────────────
/**
 * Fist = hold the frozen sound. Everything is relative to the moment of the grab; when a hand joins or drops out the
 * references are moved so that no parameter jumps.
 */
export class TimeHold {
  active = false;
  /** hand that grabbed first: 0 left, 1 right */
  main = 0;
  dist = 0.4; ref = 0.4; dx = 0; dy = 0; roll = 0;
  private mask = 0; private x0 = 0; private y0 = 0; private r0 = 0; private openFor = 0;
  reset(): void { this.active = false; this.mask = 0; this.openFor = 0; }

  /** `rest`: stage positions standing in for an absent hand. */
  update(dt: number, l: HandInput, r: HandInput, rest: readonly { x: number; y: number }[], s: ScreenInfo): 'none' | 'grab' | 'release' {
    let event: 'none' | 'grab' = 'none';
    if (!this.active) {
      const start = l.fistStart ? 0 : r.fistStart ? 1 : -1;
      if (start < 0) return 'none';
      this.active = true; this.main = start; this.openFor = 0; this.mask = 0; event = 'grab';
    }
    const fists = (l.usable && l.fist ? 1 : 0) + (r.usable && r.fist ? 1 : 0);
    this.openFor = fists ? 0 : this.openFor + dt;
    if (this.openFor > 0.09) { this.reset(); return 'release'; }

    const lx = l.usable ? l.x : rest[0].x, ly = l.usable ? l.y : rest[0].y, rx = r.usable ? r.x : rest[1].x, ry = r.usable ? r.y : rest[1].y;
    const mask = (l.usable ? 1 : 0) | (r.usable ? 2 : 0), n = (mask & 1) + (mask >> 1) || 1;
    const d = Math.max(0.03, stageDistance(lx, ly, rx, ry, s)), x = (lx + rx) / 2;
    const y = ((mask & 1 ? l.y : 0) + (mask & 2 ? r.y : 0)) / n;
    const roll = ((mask & 1 && l.fist ? -l.roll : 0) + (mask & 2 && r.fist ? r.roll : 0)) / Math.max(1, fists);
    if (event === 'grab') { this.ref = d; this.x0 = x; this.y0 = y; this.r0 = roll; this.dx = this.dy = this.roll = 0; this.fists = fists; }
    else if (mask !== this.mask || fists !== this.fists) {
      if (mask !== this.mask) { this.ref = d * (this.ref / this.dist); this.x0 = x - this.dx; this.y0 = y - this.dy; }
      this.r0 = roll - this.roll; this.fists = fists;
    }
    this.mask = mask; this.dist = d; this.dx = x - this.x0; this.dy = y - this.y0; this.roll = roll - this.r0;
    return event;
  }
  private fists = 0;
}

// ── clap ─────────────────────────────────────────────────────────────
/** Palms meeting fast. Hands usually occlude each other at the moment of contact, so a loss while closing in counts. */
export class ClapDetector {
  private prev = -1; private closing = 0; private armed = true;
  reset(): void { this.prev = -1; this.closing = 0; this.armed = true; }
  update(dt: number, both: boolean, dist: number): boolean {
    if (!both) {
      const hit = this.armed && this.prev >= 0 && this.prev < 0.24 && this.closing > 1.1;
      this.prev = -1; this.closing = 0;
      if (hit) this.armed = false;
      return hit;
    }
    if (dist > 0.3) this.armed = true;
    if (this.prev >= 0 && dt > 0) this.closing = Math.max((this.prev - dist) / dt, this.closing * Math.exp(-dt * 9));
    this.prev = dist;
    if (!this.armed || dist > 0.17 || this.closing < 1.1) return false;
    this.armed = false;
    return true;
  }
}

// ── beat ─────────────────────────────────────────────────────────────
/** Turns pinch strength into a hit velocity by remembering how fast the finger was closing. */
export class PinchSpeed {
  private prev = 0; rate = 0;
  update(dt: number, strength: number): void {
    if (dt <= 0) return;
    this.rate = Math.max((strength - this.prev) / dt, this.rate * Math.exp(-dt * 10));
    this.prev = strength;
  }
}

/** Open left hand held still for a moment = groove control; height = density, roll past +-0.5 = previous/next style. */
export class GrooveHold {
  active = false; density = 0; style = 0; progress = 0;
  private bad = 0; private rollArmed = true;
  reset(): void { this.active = false; this.progress = this.bad = 0; this.rollArmed = true; }
  /** Returns true when the pattern should be regenerated. */
  update(dt: number, ok: boolean, speed: number, y: number, roll: number, styles: number): boolean {
    if (!this.active) {
      this.progress = ok && speed < 2.2 ? this.progress + dt / 0.6 : Math.max(0, this.progress - dt * 6);
      if (this.progress < 1) return false;
      this.active = true; this.bad = 0; this.rollArmed = Math.abs(roll) < 0.35;
      this.density = -1;
    }
    this.bad = ok ? 0 : this.bad + dt;
    if (this.bad > 0.15) { this.reset(); return false; }
    if (!ok) return false;
    let changed = false;
    if (Math.abs(roll) < 0.3) this.rollArmed = true;
    else if (this.rollArmed && Math.abs(roll) > 0.5) {
      this.rollArmed = false; changed = true;
      this.style = (this.style + (roll < 0 ? 1 : -1) + styles) % styles;
    }
    if (speed > 4) return changed; // a hand on its way out must not drag the beat along
    // 12 steps with hysteresis, so tremor does not keep re-rolling the pattern
    const d = grooveDensity(y);
    if (this.density < 0 || Math.abs(d - this.density) > 1 / 14) { this.density = Math.round(d * 12) / 12; changed = true; }
    return changed;
  }
}

// ── strings ──────────────────────────────────────────────────────────
/** Fingers of one hand: 0..4 the fingertips, 5 the pinch point. */
export const PROBES = 6;
/** Remembers on which side of ONE string every probe of both hands was, and reports when it has crossed it. */
export class CrossingWatch {
  /** -1 / +1, 0 = not seen yet */
  private readonly side = new Int8Array(PROBES * 2);
  private readonly quiet = [0, 0];
  /** where along the string (0..1) and when within the frame (0..1) the last reported crossing happened */
  u = 0; t = 0;
  tick(dt: number): void { this.quiet[0] -= dt; this.quiet[1] -= dt; }
  forget(probe: number): void { this.side[probe] = 0; }
  /**
   * Tests the whole path of the probe during the frame, so no speed is too fast. All in pixels: string before
   * (a0-b0) and now (a1-b1), probe before (p0) and now (p1). `slack`: how far past the string it must get, which keeps
   * a finger trembling on the string from re-plucking it.
   */
  test(probe: number, a0: P, b0: P, a1: P, b1: P, p0: P, p1: P, slack: number): boolean {
    const now = across(a1, b1, p1), was = this.side[probe];
    if (Math.abs(now) < slack) return false;
    const s = now > 0 ? 1 : -1;
    this.side[probe] = s;
    if (!was || was === s) return false;
    const before = across(a0, b0, p0), t = before * now < 0 ? before / (before - now) : 1;
    this.u = along(a0, b0, p0) * (1 - t) + along(a1, b1, p1) * t; this.t = t;
    const hand = probe < PROBES ? 0 : 1;
    if (this.u < 0 || this.u > 1 || this.quiet[hand] > 0) return false;
    this.quiet[hand] = 0.1; // the other fingers of the same hand follow right behind
    return true;
  }
}
type P = { x: number; y: number };
/** signed distance of p from the line a-b */
export const across = (a: P, b: P, p: P): number => ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / (Math.hypot(b.x - a.x, b.y - a.y) || 1);
/** position of p along a-b, 0 at a, 1 at b */
export const along = (a: P, b: P, p: P): number => ((b.x - a.x) * (p.x - a.x) + (b.y - a.y) * (p.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1);

// ── chords ───────────────────────────────────────────────────────────
export const SHAPE_HOLD = 0.08;
/** Finger shape -> 0 silence, 1..5 fingers up, 6 rock (index + pinky), 7 pinky. The thumb only tells 4 from 5: it is the least reliable finger. */
export function handShape(up: ArrayLike<boolean>): number {
  const n = +up[1] + +up[2] + +up[3] + +up[4];
  if (up[4] && !up[2] && !up[3]) return up[1] ? 6 : 7;
  return n === 4 && up[0] ? 5 : n;
}
/** A shape counts once it has been held for SHAPE_HOLD: opening a hand passes through its neighbours. */
export class ShapeLatch {
  shape = 0;
  private next = 0; private held = 0;
  reset(): void { this.shape = this.next = this.held = 0; }
  update(dt: number, seen: number): boolean {
    this.held = seen === this.next ? this.held + dt : 0;
    this.next = seen;
    if (seen === this.shape || this.held < SHAPE_HOLD) return false;
    this.shape = seen;
    return true;
  }
}

// ── voice ────────────────────────────────────────────────────────────
/** A height split into steps; an edge has to be passed clearly before the step changes. */
export class Stepper {
  constructor(private readonly edges: readonly number[], public step = 0, private readonly margin = 0.035) {}
  update(v: number): number {
    while (this.step < this.edges.length && v > this.edges[this.step] + this.margin) this.step++;
    while (this.step > 0 && v < this.edges[this.step - 1] - this.margin) this.step--;
    return this.step;
  }
}
