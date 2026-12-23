/** Gesture state machines. Pure logic: fed plain numbers, unit-tested, no Three.js and no audio. */
import type { FrameContext, HandState, ScreenInfo, Side, Vec3 } from '../core/types';
import { clamp, damp, lerp } from '../core/math';
import { armLift, fromStage, grooveDensity, handLift, stageDistance, toPx, toStage } from './mapping';

/** How long a hand may be untracked before its sound lets go (on top of the tracker's own grace). */
export const LOSS_HOLD = 0.45;
const RESUME = 0.22;
/** A pinch lets go at least this long before the tracker is sure of it, and at most LET_BACK. */
const LET_GO = 0.06, LET_BACK = 0.5, TRAIL = 96;
/** The fingertips part this long before the pinch strength, which saturates, says so. */
const PARTED = 0.12, FINGERS = 0.1;
/** Fingers that open are open after this long, seconds; and how fast the held thing comes after the hand if they were not. */
const WAVER = 0.25, CATCH_UP = 0.1;
/** The distance of touching fingertips wavers this much in a moving hand, palm lengths. */
const SURE = 0.12;
/** Travel (window widths) over which a held thing moves from where it was aimed at into the fingers. */
const SETTLE = 0.12, CLOSING_TIME = 0.2;
const TIPS = [4, 8, 12, 16, 20];
const tmp = { x: 0, y: 0 }, tmp3 = { x: 0, y: 0, z: 0 };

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
  readonly at = { palm: { x: 0, y: 0 }, pinch: { x: 0, y: 0 }, hold: { x: 0, y: 0 }, wrist: { x: 0, y: 0 }, tips: TIPS.map(() => ({ x: 0, y: 0 })) };
  /**
   * What the hand aims at, or holds (stage). The pinch point sits between two fingertips, so closing them drags it by up
   * to 100 px and opening them does so again. This point ignores both: free, it is the pinch point as it was before the
   * fingers began to close, carried along by the palm; gripping, it starts there and goes over into the fingers as the hand
   * travels; and from the moment the fingers begin to open it stays put.
   */
  gx = 0; gy = 0; gz = 0;
  /** a closed pinch has begun to open: a release is about to be reported */
  opening = false; private openingFor = 0; private late = false;
  private readonly trail = { x: new Float64Array(TRAIL), y: new Float64Array(TRAIL), z: new Float64Array(TRAIL), s: new Float64Array(TRAIL), palmX: new Float64Array(TRAIL), palmY: new Float64Array(TRAIL), at: new Float64Array(TRAIL).fill(-1) };
  private head = 0; private clock = 0; private gripFor = 0; private ox = 0; private oy = 0; private tight = 0;
  /** distance of the two fingertips in palm lengths, now and at its smallest: unlike the strength it does not saturate */
  private apart = 0; private near = 0;
  private relaxed = 0; private closing = false; private met = false; private peak = 0; private readonly calm = { px: 0, py: 0, x: 0, y: 0 };
  /** Index pinch, continuous across short tracking loss. */
  grip = false; gripStart = false; gripEnd = false;
  /** seconds since the hand came into view */
  age = 0;
  fist = false; fistStart = false;
  raw!: HandState;
  /** seconds since the tracker gave the hand up, and how far (0..1) the glide after its return has got */
  lostFor = 0; ease = 1;
  private prevDown = false; private fistFor = 0; private openFor = 0;

  constructor(readonly side: Side) {}
  get usable(): boolean { return this.state !== 'gone'; }
  get live(): boolean { return this.state === 'live'; }
  /** live and past the glide that follows a dropout: its movement is the user's */
  get steady(): boolean { return this.state === 'live' && this.ease >= 1; }

  reset(): void {
    this.state = 'gone'; this.captured = this.engaged = this.grip = this.gripStart = this.gripEnd = false;
    this.fist = this.fistStart = this.prevDown = false; this.fistFor = this.openFor = this.lostFor = 0; this.ease = 1; this.opening = this.closing = false;
  }

  update(h: HandState, captured: boolean, dt: number, s: ScreenInfo): void {
    this.raw = h; this.captured = captured; this.clock += dt;
    this.gripStart = this.gripEnd = this.fistStart = false;
    const down = h.present && h.pinch[0].down;
    const pressed = down && !this.prevDown;
    this.prevDown = down;
    if (h.present && !captured) {
      const fresh = this.state === 'gone', wx = this.px, wy = this.py;
      this.age = fresh ? 0 : this.age + dt;
      if (fresh) { this.ease = 1; }
      else if (this.state === 'held') this.ease = 0;
      this.state = 'live'; this.lostFor = 0;
      this.follow(h, dt, s);
      const strength = h.pinch[0].strength; this.apart = far(h.points[4], h.points[8]) / Math.max(0.1, far(h.points[0], h.points[9]));
      this.aim(strength, down, pressed, fresh, dt);
      // After a dropout the tracker may need a few frames to see the pinch again.
      if (pressed && !this.grip) { this.grip = this.gripStart = true; this.trail.at.fill(-1); this.gripFor = this.ox = this.oy = 0; this.tight = strength; this.near = this.apart; this.opening = this.met = this.late = false; }
      else if (!down && this.grip && this.ease > 0.35) this.letGo();
      if (this.grip && down) this.carry(strength, fresh ? 0 : stageDistance(this.px, this.py, wx, wy, s), dt);
      this.updateFist(h, dt);
    } else if (this.state !== 'gone') {
      this.state = 'held'; this.speed = 0;
      if (!h.present) this.lostFor += dt;
      if (this.lostFor > LOSS_HOLD) {
        this.state = 'gone'; this.engaged = false; this.fist = false; this.fistFor = 0;
        if (this.grip) this.letGo();
      }
    }
  }

  project(eye: Vec3, s: ScreenInfo): void {
    const a = this.at;
    toPx(this.palm, eye, s, a.palm); toPx(this.pinchPoint, eye, s, a.pinch); toPx(this.wrist, eye, s, a.wrist); toPx(fromStage(this.gx, this.gy, this.gz, s, tmp3), eye, s, a.hold);
    for (let i = 0; i < 5; i++) toPx(this.tips[i], eye, s, a.tips[i]);
  }

  /** The same correction as the UI pointer makes: see `gx`. */
  private aim(strength: number, down: boolean, pressed: boolean, fresh: boolean, dt: number): void {
    const c = this.calm;
    if (fresh) { this.relaxed = strength; this.closing = false; }
    // The relaxed hand's own strength: follows openings at once and slow changes of posture gradually.
    this.relaxed += (strength - this.relaxed) * (strength < this.relaxed ? 1 : damp(0.6, dt));
    const rise = strength - this.relaxed;
    if (this.closing) {
      this.peak = Math.max(this.peak, strength);
      if (!down && (strength < this.peak - 0.15 || rise < 0.04)) this.closing = false;
    } else if (!fresh && (pressed || rise > 0.08)) { this.closing = true; this.peak = strength; }
    if (!this.closing && (rise < 0.04 || fresh)) { c.px = this.px; c.py = this.py; c.x = this.x; c.y = this.y; }
    if (this.grip) return;
    if (this.closing) { this.gx = c.px + this.x - c.x; this.gy = c.py + this.y - c.y; } else { this.gx = this.px; this.gy = this.py; }
    this.gz = this.z;
  }
  private carry(strength: number, travel: number, dt: number): void {
    const t = this.trail;
    this.gripFor += dt; this.tight = Math.max(strength, this.tight - 0.4 * dt); this.near = Math.min(this.apart, this.near + 0.25 * dt);
    const loose = Math.max(this.tight - strength, (this.apart - this.near - (strength > 0.97 ? SURE : 0.03)) * 0.9);
    if (!this.opening && loose > 0.1 && this.gripFor > CLOSING_TIME) { this.opening = true; this.openingFor = 0; this.back(0); }
    else if (this.opening && ((this.openingFor += dt) > WAVER || loose < 0.04)) {
      // It only wavered, or the tracker takes a tight pinch for a looser one: what is held must not stay behind.
      this.opening = false; this.late = true; this.tight = strength; this.near = this.apart;
    }
    if (this.opening) { this.ox = this.gx - this.px; this.oy = this.gy - this.py; return; }
    if (this.gripFor <= CLOSING_TIME && this.closing && !this.met) {
      const c = this.calm;
      this.gx = c.px + this.x - c.x; this.gy = c.py + this.y - c.y; this.ox = this.gx - this.px; this.oy = this.gy - this.py;
    } else {
      const k = Math.exp(-travel / SETTLE - (this.late ? dt / CATCH_UP : 0)); this.ox *= k; this.oy *= k;
      this.gx = this.px + this.ox; this.gy = this.py + this.oy;
    }
    this.gz = this.z;
    const n = this.head; this.head = (n + 1) % TRAIL;
    t.x[n] = this.gx; t.y[n] = this.gy; t.z[n] = this.gz; t.s[n] = strength; t.palmX[n] = this.x; t.palmY[n] = this.y; t.at[n] = this.clock;
  }
  /** The thing it takes is where the fingers met, not where they pointed before: some people move the hand along while closing it. */
  byFingers(): void { this.met = true; this.ox = this.oy = 0; this.gx = this.px; this.gy = this.py; }
  private letGo(): void {
    this.grip = false; this.gripEnd = true;
    if (!this.opening) this.back(LET_GO);
    this.opening = false;
  }
  /** Puts the held point back to the newest place, at least `age` ago, from which the pinch has only become looser. */
  private back(age: number): void {
    const t = this.trail; let pick = -1;
    for (let k = 1; k <= TRAIL; k++) {
      const n = (this.head - k + TRAIL) % TRAIL, old = this.clock - t.at[n];
      if (t.at[n] < 0) break;
      if (old < age) continue;
      if (pick >= 0 && old > LET_BACK) break;
      if (pick < 0) pick = n;
      let falling = false;
      for (let m = k + 1; m <= TRAIL && !falling; m++) { const q = (this.head - m + TRAIL) % TRAIL; if (t.at[q] < 0 || t.at[n] - t.at[q] > 0.12) break; falling = t.s[q] > t.s[n] + 0.03; }
      if (!falling) { pick = n; break; }
    }
    if (pick < 0) return;
    let m = pick;
    for (let k = 1; k < TRAIL; k++) { const q = (pick - k + TRAIL) % TRAIL; if (t.at[q] < 0 || t.at[q] > t.at[pick] || t.at[pick] - t.at[q] > PARTED) break; m = q; }
    // From there on only the palm counts: it still carried the thing along, the parting fingers did not.
    // Fingers do not drag it further than FINGERS: any more is the palm jumping about.
    this.gx = t.x[pick] + clamp(t.x[m] + t.palmX[pick] - t.palmX[m] - t.x[pick], -FINGERS, FINGERS); this.gy = t.y[pick] + clamp(t.y[m] + t.palmY[pick] - t.palmY[m] - t.y[pick], -FINGERS, FINGERS); this.gz = t.z[pick];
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
    toward(this.palm, h.palm, k); toward(this.pinchPoint, h.pinchPoint, k); toward(this.wrist, h.points[0], k);
    for (let i = 0; i < 5; i++) { toward(this.tips[i], h.points[TIPS[i]] ?? h.palm, k); this.curl[i] += (h.curl[i] - this.curl[i]) * k; }
    this.roll += (h.roll - this.roll) * k; this.spread += (h.spread - this.spread) * k; this.openness += (h.openness - this.openness) * k;
    toStage(this.palm, s, tmp); this.x = tmp.x; this.y = tmp.y;
    toStage(this.pinchPoint, s, tmp); this.px = tmp.x; this.py = tmp.y; this.z = this.pinchPoint.z;
    this.speed = Math.hypot(h.velocity.x, h.velocity.y, h.velocity.z);
  }
}

const far = (a: Vec3, b: Vec3): number => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const toward = (o: Vec3, p: Vec3, k: number): void => { o.x += (p.x - o.x) * k; o.y += (p.y - o.y) * k; o.z += (p.z - o.z) * k; };

// ── instrument switching ─────────────────────────────────────────────
export const SWITCH_HOLD = 0.9;
/** how far (window widths) the hand may drift while it shows the sign */
const SIGN_STILL = 0.018;
/** The sign has to be clear, as a pointing hand with a loose little finger looks much like it. `on`: it is being held already. */
export function switchSign(h: HandState, on: boolean): 0 | 1 | -1 {
  const c = h.curl, folded = on ? 0.45 : 0.55;
  if (!h.present || c[4] > (on ? 0.32 : 0.22) || c[2] < folded || c[3] < folded) return 0;
  return h.gesture === 'rock' ? 1 : h.gesture === 'phone' && c[1] > folded ? -1 : 0;
}
/** 'rock' = next, 'phone' = previous. Flicker-tolerant, needs a still hand, re-arms only after the sign is dropped. */
export class SwitchGesture {
  progress = 0; dir: 1 | -1 = 1;
  private armed = true; private off = 0; private x = 0; private y = 0; private x0 = 0; private y0 = 0; private seen = false;
  /** Far enough along to take the hand away from the instrument. */
  get active(): boolean { return this.progress > 0.4; }
  reset(): void { this.progress = 0; this.off = 0; this.armed = true; this.seen = false; }
  /** x, y: the palm in window widths */
  update(dt: number, dir: 0 | 1 | -1, x: number, y: number, allowed: boolean, hold = SWITCH_HOLD): 0 | 1 | -1 {
    if (!dir) {
      this.off += dt;
      if (this.off > 0.2) { this.armed = true; this.seen = false; }
      if (this.off > 0.08) this.progress = Math.max(0, this.progress - dt * 4);
      return 0;
    }
    if (dir !== this.dir) { this.dir = dir; this.progress = 0; }
    this.off = 0;
    if (!this.seen) { this.seen = true; this.x = this.x0 = x; this.y = this.y0 = y; }
    const k = damp(12, dt); this.x += (x - this.x) * k; this.y += (y - this.y) * k;
    if (!allowed || !this.armed) { this.progress = 0; return 0; }
    // Distance and not speed: a still hand trembles faster than a slow one moves.
    if (Math.hypot(this.x - this.x0, this.y - this.y0) > SIGN_STILL) { this.x0 = this.x; this.y0 = this.y; this.progress = 0; }
    this.progress += dt / hold;
    if (this.progress < 1) return 0;
    this.progress = 0; this.armed = false;
    return dir;
  }
}

// ── arm FX ───────────────────────────────────────────────────────────
export const LIFT_HIGH = 0.65;
const LIFT_EXIT = 0.42;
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
/** Keeps the largest value of the last `keep` seconds, roughly: what counts is how fast something was just before it got lost. */
class Recent {
  value = 0; private age = 0;
  constructor(private readonly keep: number) {}
  reset(): void { this.value = this.age = 0; }
  update(dt: number, v: number): number { this.age += dt; if (v >= this.value || this.age > this.keep) { this.value = v; this.age = 0; } return this.value; }
}
/** At laptop distance a raised hand leaves the picture through the top before the arm is straight, so that counts as raised. */
export class TopExit {
  up = false;
  private y = NaN; private gone = 0; private still = 0; private arm = 0; private readonly rise = new Recent(0.5);
  reset(): void { this.up = false; this.y = NaN; this.gone = this.still = this.arm = 0; this.rise.reset(); }
  /** y: stage height of the palm. arm: lift from the pose model, or null. */
  update(dt: number, present: boolean, y: number, arm: number | null): boolean {
    if (present) {
      const v = dt > 0 && this.gone === 0 && this.y === this.y ? (y - this.y) / dt : 0;
      // A hand that stands perfectly still is one the tracker no longer sees and holds in place for a while: no reason to forget how it left.
      this.still = Math.abs(v) < 0.02 ? this.still + dt : 0;
      if (!this.still || this.still > 1.6) this.rise.update(dt, v);
      this.y = y; this.gone = 0;
      if (y < 0.5) this.up = false;
    } else {
      if (this.gone === 0 && this.y > 0.55 && this.rise.value > 0.5) this.up = true;
      if (arm === null && this.arm > 0.4) { this.up = true; this.gone = 0; }
      this.gone += dt; this.rise.reset();
      if (this.gone > 5) this.up = false;
    }
    if (arm !== null && arm < 0.1) this.up = false;
    this.arm = arm ?? 0;
    return this.up;
  }
}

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
  private prev = -1; private armed = true;
  /** The tracker keeps a lost hand for a moment without moving it, so the speed from before that has to be remembered. */
  private readonly closing = new Recent(0.4);
  reset(): void { this.prev = -1; this.closing.reset(); this.armed = true; }
  update(dt: number, both: boolean, dist: number): boolean {
    if (!both) {
      const hit = this.armed && this.prev >= 0 && this.prev < 0.3 && this.closing.value > 1.1;
      this.prev = -1; this.closing.reset();
      if (hit) this.armed = false;
      return hit;
    }
    if (dist > 0.34) this.armed = true;
    if (this.prev >= 0 && dt > 0) this.closing.update(dt, (this.prev - dist) / dt);
    this.prev = dist;
    if (!this.armed || dist > 0.17 || this.closing.value < 1.1) return false;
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

/** the least busy groove: the dial never stops the beat, as lowering the hand is the only way to leave it */
const SPARSE = 1 / 12;
/** A groove counts as chosen once it has been left alone this long; what the hand still changes while leaving is taken back. */
const CHOSEN = 0.5, LEAVING = 2;
/** Open left hand held still for a moment = groove control; height = density, roll past +-0.5 = previous/next style. */
export class GrooveHold {
  active = false; density = 0; style = 0; progress = 0;
  private bad = 0; private rollArmed = true; private same = 0; private chosenAgo = 9; private chosen = 0; private chosenStyle = 0;
  reset(): void { this.active = false; this.progress = this.bad = 0; this.rollArmed = true; }
  /** Returns true when the pattern should be regenerated. */
  update(dt: number, ok: boolean, speed: number, y: number, roll: number, styles: number): boolean {
    if (!this.active) {
      this.progress = ok && speed < 2.2 ? this.progress + dt / 0.6 : Math.max(0, this.progress - dt * 6);
      if (this.progress < 1) return false;
      this.active = true; this.bad = this.same = 0; this.chosenAgo = 9; this.rollArmed = Math.abs(roll) < 0.35;
      this.density = -1;
    }
    this.bad = ok ? 0 : this.bad + dt;
    if (this.bad > 0.15) {
      const back = this.chosenAgo < LEAVING && (this.density !== this.chosen || this.style !== this.chosenStyle);
      if (back) { this.density = this.chosen; this.style = this.chosenStyle; }
      this.reset();
      return back;
    }
    this.same += dt; this.chosenAgo += dt;
    if (this.same > CHOSEN) { this.chosen = this.density; this.chosenStyle = this.style; this.chosenAgo = 0; }
    if (!ok) return false;
    let changed = false;
    if (Math.abs(roll) < 0.3) this.rollArmed = true;
    else if (this.rollArmed && Math.abs(roll) > 0.5) {
      this.rollArmed = false; changed = true;
      this.style = (this.style + (roll < 0 ? 1 : -1) + styles) % styles;
    }
    // 12 steps with hysteresis, so tremor does not keep re-rolling the pattern. A hand on its way out must not drag it along.
    const d = grooveDensity(y);
    if (speed <= 4 && (this.density < 0 || Math.abs(d - this.density) > 1 / 14)) {
      const next = Math.max(SPARSE, Math.round(d * 12) / 12);
      if (next !== this.density) { this.density = next; changed = true; }
    }
    if (changed) this.same = 0;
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
  /** per hand: time until the finger that plucked last, and until any other one, may pluck again */
  private readonly quiet = [0, 0]; private readonly others = [0, 0]; private readonly by = [-1, -1];
  /** this finger plucked the string and has not left it yet */
  private readonly near = new Uint8Array(PROBES * 2);
  /** where along the string (0..1) and when within the frame (0..1) the last reported crossing happened */
  u = 0; t = 0;
  tick(dt: number): void { for (let i = 0; i < 2; i++) { this.quiet[i] -= dt; this.others[i] -= dt; } }
  forget(probe: number): void { this.side[probe] = 0; this.near[probe] = 0; }
  /**
   * Tests the whole path of the probe during the frame, so no speed is too fast. All in pixels: string before
   * (a0-b0) and now (a1-b1), probe before (p0) and now (p1). `slack`: how far past the string it must get. A finger that has
   * just plucked needs three times that to pluck again, unless it has been that far away: resting on a string is no tremolo.
   * `wait`: how long the other fingers of the hand need to follow through the string.
   */
  test(probe: number, a0: P, b0: P, a1: P, b1: P, p0: P, p1: P, slack: number, wait = 0.1): boolean {
    const now = across(a1, b1, p1), was = this.side[probe], off = Math.abs(now);
    if (off < slack * (this.near[probe] ? 3 : 1)) return false;
    if (off > slack * 3) this.near[probe] = 0;
    const s = now > 0 ? 1 : -1;
    this.side[probe] = s;
    if (!was || was === s) return false;
    const before = across(a0, b0, p0), t = before * now < 0 ? before / (before - now) : 1;
    this.u = along(a0, b0, p0) * (1 - t) + along(a1, b1, p1) * t; this.t = t;
    const hand = probe < PROBES ? 0 : 1;
    if (this.u < 0 || this.u > 1 || this.quiet[hand] > 0 || (this.others[hand] > 0 && this.by[hand] !== probe)) return false;
    this.quiet[hand] = 0.1; this.others[hand] = wait; this.by[hand] = probe;
    if (off <= slack * 3) this.near[probe] = 1;
    return true;
  }
}
type P = { x: number; y: number };
/** signed distance of p from the line a-b */
export const across = (a: P, b: P, p: P): number => ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / (Math.hypot(b.x - a.x, b.y - a.y) || 1);
/** position of p along a-b, 0 at a, 1 at b */
export const along = (a: P, b: P, p: P): number => ((b.x - a.x) * (p.x - a.x) + (b.y - a.y) * (p.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1);

// ── chords ───────────────────────────────────────────────────────────
/** Finger shape -> 0 silence, 1..5 fingers up, 6 rock (index + pinky), 7 pinky. The thumb only tells 4 from 5: it is the least reliable finger. */
export function handShape(up: ArrayLike<boolean | number>): number {
  const n = +up[1] + +up[2] + +up[3] + +up[4];
  if (up[4] && !up[2] && !up[3]) return up[1] ? 6 : 7;
  return n === 4 && up[0] ? 5 : n;
}
/** seconds a shape must last, and a change of the thumb alone, which is noisy */
export const SHAPE_HOLD = 0.06; const THUMB_HOLD = 0.25;
/** curl by which a finger must have moved toward the other side to count as on its way there */
const ON_WAY = 0.1;
/**
 * Reads the shape of one hand and changes it only once the fingers have arrived: whatever a hand passes through on the way
 * from one chord to the next is not played. Up and down are judged with regard to the other fingers of the same hand, so
 * neither has to be straight or tightly folded.
 */
export class ShapeLatch {
  shape = 0;
  /** 1 up, 0 down, 2 not known yet */
  private readonly up = new Uint8Array(5).fill(2); private readonly rest = new Float64Array(5);
  private next = 0; private held = 0; private thumb = 0.5;
  reset(): void { this.shape = this.next = this.held = 0; this.up.fill(2); }
  /** curl: thumb..pinky, 0 straight. gap: seconds between two results of the camera. */
  update(dt: number, curl: ArrayLike<number>, fist: boolean, gap = 1 / 30): boolean {
    const { up, rest } = this;
    let low = 1, high = 0, moving = false, unknown = false;
    for (let i = 1; i < 5; i++) { low = Math.min(low, curl[i]); high = Math.max(high, curl[i]); }
    // Bent fingers beside folded ones are up, loosely folded ones beside straight ones are down.
    const middle = (low + high) / 2, on = clamp(Math.min(middle - 0.1, high - 0.3), 0.3, 0.42), off = Math.max(on + 0.08, clamp(middle + 0.15, 0.42, 0.45));
    for (let i = 1; i < 5; i++) {
      const c = curl[i], to = c < on ? 1 : c > off ? 0 : up[i];
      if (to !== up[i]) { up[i] = to; rest[i] = c; }
      if (to === 2) { unknown = true; continue; }
      rest[i] = to ? Math.min(rest[i], c) : Math.max(rest[i], c); rest[i] += (c - rest[i]) * damp(3, dt);
      if (Math.abs(c - rest[i]) > ON_WAY) moving = true;
    }
    const settled = this.shape === 4 || this.shape === 5; // which of the two it is matters from the first moment
    this.thumb += (curl[0] - this.thumb) * damp(settled ? 12 : 40, dt); rest[0] += (curl[0] - rest[0]) * damp(9, dt);
    if (this.thumb < 0.45) up[0] = 1; else if (this.thumb > 0.56) up[0] = 0; else if (up[0] === 2) up[0] = this.thumb < 0.5 ? 1 : 0;
    if (unknown && !fist) return false;

    const seen = fist ? 0 : handShape(up);
    this.held = seen === this.next ? this.held + dt : 0; this.next = seen;
    if (!settled && (seen === 4 || seen === 5) && Math.abs(curl[0] - rest[0]) > 0.05 && this.held < 0.4) moving = true; // the thumb often comes last
    if (seen === this.shape || (moving && !fist)) return false;
    const thumbOnly = settled && (seen === 4 || seen === 5);
    if (this.held < (thumbOnly ? THUMB_HOLD : clamp(gap * 1.05, SHAPE_HOLD, 0.12))) return false;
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
/** A Stepper that only goes down once the height has stayed in the same step for `wait` seconds: a hand on its way to the
 *  lap passes through all of them. Upwards it answers at once. */
export class SlowDown {
  step: number; private readonly seen: Stepper; private last: number; private held = 0;
  constructor(edges: readonly number[], private readonly rest: number, private readonly wait = 0.4) { this.seen = new Stepper(edges, rest); this.step = this.last = rest; }
  reset(): void { this.seen.step = this.step = this.last = this.rest; this.held = 0; }
  update(dt: number, v: number): number {
    const to = this.seen.update(v);
    this.held = to === this.last ? this.held + dt : 0; this.last = to;
    if (to > this.step || this.held >= this.wait) this.step = to;
    return this.step;
  }
}
