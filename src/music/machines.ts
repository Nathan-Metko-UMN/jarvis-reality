/** Gesture state machines. Pure logic: fed plain numbers, unit-tested, no Three.js and no audio. */
import type { FrameContext, HandState, ScreenInfo, Side, Vec3 } from '../core/types';
import { clamp, damp, lerp } from '../core/math';
import { armLift, grooveDensity, handLift, stageDistance, toStage } from './mapping';

/** How long a hand may be untracked before its sound lets go (on top of the tracker's own grace). */
export const LOSS_HOLD = 0.45;
const RESUME = 0.22;
const TIPS = [4, 8, 12, 16, 20];
const tmp = { x: 0, y: 0 };

/**
 * One hand as the instruments see it. While the hand works the loop box / UI, or tracking drops out for a moment,
 * the values FREEZE instead of vanishing, then ease back, so sustained sound neither cuts nor jumps.
 */
export class HandInput {
  state: 'gone' | 'live' | 'held' = 'gone';
  /** loop box, UI or a switch gesture owns this hand */
  captured = false;
  /** Set by the instrument: mid-grab, must not be captured. */
  engaged = false;
  /** palm / pinch point in stage coordinates */
  x = 0; y = 0; px = 0; py = 0; z = 0; roll = 0; spread = 0; openness = 1; speed = 0;
  readonly curl = new Float32Array(5);
  readonly palm: Vec3 = { x: 0, y: 0, z: 0 };
  readonly pinchPoint: Vec3 = { x: 0, y: 0, z: 0 };
  readonly tips: Vec3[] = TIPS.map(() => ({ x: 0, y: 0, z: 0 }));
  /** Index pinch, continuous across short tracking loss. */
  grip = false; gripStart = false; gripEnd = false;
  fist = false; fistStart = false;
  raw!: HandState;
  private lostFor = 0; private ease = 1; private prevDown = false; private fistFor = 0; private openFor = 0;

  constructor(readonly side: Side) {}
  get usable(): boolean { return this.state !== 'gone'; }
  get live(): boolean { return this.state === 'live'; }

  reset(): void {
    this.state = 'gone'; this.captured = this.engaged = this.grip = this.gripStart = this.gripEnd = false;
    this.fist = this.fistStart = this.prevDown = false; this.fistFor = this.openFor = this.lostFor = 0; this.ease = 1;
  }

  update(h: HandState, captured: boolean, dt: number, s: ScreenInfo): void {
    this.raw = h; this.captured = captured;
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
      if (pressed && !this.grip) this.grip = this.gripStart = true;
      else if (!down && this.grip && this.ease > 0.35) { this.grip = false; this.gripEnd = true; }
      this.updateFist(h, dt);
    } else if (this.state !== 'gone') {
      this.state = 'held'; this.speed = 0;
      if (!h.present) this.lostFor += dt;
      if (this.lostFor > LOSS_HOLD) {
        this.state = 'gone'; this.engaged = false; this.fist = false; this.fistFor = 0;
        if (this.grip) { this.grip = false; this.gripEnd = true; }
      }
    }
  }

  private updateFist(h: HandState, dt: number): void {
    const closed = h.gesture === 'fist' || h.openness < 0.2, open = h.gesture !== 'fist' && h.openness > 0.42;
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
    mix3(this.palm, h.palm); mix3(this.pinchPoint, h.pinchPoint);
    for (let i = 0; i < 5; i++) { mix3(this.tips[i], h.points[TIPS[i]] ?? h.palm); this.curl[i] = mix(this.curl[i], h.curl[i]); }
    this.roll = mix(this.roll, h.roll); this.spread = mix(this.spread, h.spread); this.openness = mix(this.openness, h.openness);
    toStage(this.palm, s, tmp); this.x = tmp.x; this.y = tmp.y;
    toStage(this.pinchPoint, s, tmp); this.px = tmp.x; this.py = tmp.y; this.z = this.pinchPoint.z;
    this.speed = Math.hypot(h.velocity.x, h.velocity.y, h.velocity.z);
  }
}

// ── loop box ─────────────────────────────────────────────────────────
export type PressEvent = 'none' | 'tap' | 'hold' | 'overdub' | 'volume';
export const HOLD_TIME = 0.7;
/** Vertical travel (fraction of window height) that turns a press into a volume drag. */
export const DRAG_START = 0.045;

/** Pinch on one loop cell: quick = tap, still for HOLD_TIME = hold, vertical move = volume, middle finger = overdub. */
export class CellPress {
  cell = -1; mode: 'idle' | 'pressing' | 'dragging' | 'spent' = 'idle';
  /** volume change since the drag started, in fractions of window height (caller scales) */
  drag = 0; time = 0;
  private y0 = 0; private x0 = 0;
  /** 0..1 clear countdown; stays 0 for the first moment so taps do not flash it */
  get holdProgress(): number { return this.mode === 'pressing' ? clamp((this.time - 0.15) / (HOLD_TIME - 0.15)) : 0; }
  get busy(): boolean { return this.mode !== 'idle'; }
  cancel(): void { this.mode = 'idle'; this.cell = -1; this.time = this.drag = 0; }

  /** x, y: normalised window position, y DOWN. `hover` = cell under the pinch point or -1. */
  update(dt: number, present: boolean, index: { down: boolean; pressed: boolean; strength: number },
    middle: { down: boolean; pressed: boolean; strength: number }, x: number, y: number, hover: number): PressEvent {
    if (this.mode === 'idle') {
      if (!present || hover < 0) return 'none';
      const mid = middle.pressed && (!index.down || middle.strength >= index.strength);
      if (!mid && !index.pressed) return 'none';
      this.cell = hover; this.time = 0; this.drag = 0; this.x0 = x; this.y0 = y;
      this.mode = mid ? 'spent' : 'pressing';
      return mid ? 'overdub' : 'none';
    }
    if (!present) { this.cancel(); return 'none'; }  // lost mid-press: neither toggle nor wipe a loop
    this.time += dt;
    if (this.mode === 'spent') { if (!index.down && !middle.down) this.cancel(); return 'none'; }
    if (this.mode === 'pressing') {
      // The index fingertip often closes a moment before the middle one does.
      if (middle.pressed && this.time < 0.18) { this.mode = 'spent'; return 'overdub'; }
      if (!index.down) { this.mode = middle.down ? 'spent' : 'idle'; return Math.abs(x - this.x0) < 0.12 ? 'tap' : 'none'; }
      if (Math.abs(y - this.y0) > DRAG_START) { this.mode = 'dragging'; this.y0 = y; this.drag = 0; return 'volume'; }
      if (this.time >= HOLD_TIME) { this.mode = 'spent'; return 'hold'; }
      return 'none';
    }
    if (!index.down) { this.cancel(); return 'none'; }
    this.drag = this.y0 - y;
    return 'volume';
  }
}

// ── instrument switching ─────────────────────────────────────────────
export const SWITCH_HOLD = 0.6;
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
export const LIFT_HIGH = 0.62;
const LIFT_EXIT = 0.45;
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
      if (this.dwell < 0.5) return 'none';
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
    const target = this.wideDwell > 0.35 ? clamp(spread) : 0;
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
    out.spread = off < 0.42 ? clamp((ext - 0.86) / 0.1) : 0;
  } else out.spread = l && r && sl.y > -0.5 && sr.y > -0.5 ? clamp((stageDistance(sl.x, sl.y, sr.x, sr.y, c.screen) - 0.85) / 0.08) : 0;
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
      this.progress = ok && speed < 2.2 ? this.progress + dt / 0.4 : Math.max(0, this.progress - dt * 6);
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
    // 12 steps with hysteresis, so tremor does not keep re-rolling the pattern
    const d = grooveDensity(y);
    if (this.density < 0 || Math.abs(d - this.density) > 1 / 14) { this.density = Math.round(d * 12) / 12; changed = true; }
    return changed;
  }
}
