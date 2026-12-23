/**
 * Air-pinch pointer: turns a hand cursor + pinch edges into hover / click / drag / scroll on rectangles.
 * Pure logic (no DOM) so it can be tested exactly; airdom.ts binds it to elements.
 */
import type { Side } from '../core/types';
import { clamp, damp } from '../core/math';

export type AirKind = 'button' | 'drag' | 'scroll' | 'surface';
export type AirEdge = 'left' | 'right' | 'top' | 'bottom';
export interface AirTarget {
  key: object;
  kind: AirKind;
  x: number; y: number; w: number; h: number;
  /** Scroll container this control lives in, if it can actually scroll. */
  scroller: object | null;
  /** How far beside this control a hand may be and still mean it, px. Default: AirOptions.snap. */
  slack?: number;
  /** The control stands at this edge of the screen: everything beyond it belongs to it as well. */
  edge?: AirEdge | null;
}
export interface AirHand {
  present: boolean; appeared: boolean;
  /** The point between thumb and index tip, pixels. */
  x: number; y: number;
  /** Palm centre, pixels. */
  palmX: number; palmY: number;
  down: boolean; pressed: boolean;
  strength: number;
  /** middle-finger pinch edge */
  middle: boolean;
  /** Only the index finger is stretched: it plays or shows something and is no pinch in the making. */
  pointing?: boolean;
}
export interface AirHost {
  hover(side: Side, key: object | null): void;
  /** A pinch landed on a control: play the feedback. */
  press(side: Side, key: object, x: number, y: number): void;
  click(side: Side, key: object): void;
  dragStart(side: Side, key: object, x: number, y: number): void;
  dragMove(side: Side, key: object, x: number, y: number): void;
  dragEnd(side: Side, key: object, cancelled: boolean): void;
  scroll(side: Side, key: object, dy: number): void;
  middle(side: Side, key: object): void;
  /** False once the element is gone, hidden or disabled. */
  alive(key: object): boolean;
}
export interface AirOptions {
  /** How far outside a control the cursor may be and still snap to it, px. */
  snap: number;
  /** Consume the pinch without acting: the real mouse is already doing the job. */
  mute: boolean;
  /** A hand faster than this is passing by, not aiming, px/s. */
  fast?: number;
  /** Seconds between two tracking results. */
  interval?: number;
}

/** The cursor must rest on a control this long before it counts: hands sweeping past do not get captured,
 *  and a pinch that closed just before arriving (its edge is reported late) is not a click. */
export const HOVER_DELAY = 0.09;
/** Vertical travel that turns a press inside a scrolling list into a scroll. */
export const SCROLL_START = 30;
/** Sideways travel that turns a press on a slider inside a scrolling list into a drag. */
const SLIDE_START = 14;
/** The pinch counts as opening once its strength has dropped this far below its best, until ... */
const OPENING = 0.1;
/** ... and no release has followed for this long. */
const LOOSE_FOR = 0.35;
/** While the hand rests on a highlighted control, a clear closing movement is a press even if the tracker is not sure of
 *  the pinch: touching finger tips often read no higher than this. Elsewhere such a weak pinch means nothing. */
const SOFT = 0.5, SOFT_RISE = 0.45, SOFT_FOR = 0.15, SOFT_END = 0.2, SOFT_HOVER = 0.35, SOFT_SPEED = 0.4;
/** A pinch closing again this soon after it opened is the tracker flickering, not a second press. */
const BOUNCE = 0.15, BOUNCE_LONG = 0.3, BOUNCE_OPEN = 0.6;

/** Travel of the hand (px) over which the ring moves back between the fingers. */
const LEAN_FADE = 90;
/** A control that has been lit for a while reaches this much further, px. */
const HELD_ON = 25;

type Phase = 'free' | 'blocked' | 'held' | 'drag' | 'scroll' | 'pending' | 'choose';

export class AirPointer {
  capture = false;
  phase: Phase = 'free';
  hover: AirTarget | null = null;
  /** Distance to the nearest control or panel, px (Infinity = nothing). */
  nearest = Infinity;
  private hoverTime = 0;
  private arming = false;
  private shown: object | null = null;
  private active: object | null = null;
  private scroller: object | null = null;
  private startX = 0;
  private startY = 0;
  private lastY = 0;
  /** Where the hand really aims, px: the cursor, without the drift of a closing pinch. */
  x = 0;
  y = 0;
  private palmX = 0;
  private palmY = 0;
  private speed = 0;
  /** Strength of the relaxed hand: follows openings at once and slow changes of posture gradually. */
  private open = 0;
  private closing = false;
  private peak = 0;
  /** Best strength of the current press, and how long it has been clearly below that. */
  private grip = 0;
  private looseFor = 0;
  /** A press the tracker has not confirmed, and how long its signs have been there. */
  private soft = false;
  private softFor = 0;
  private softPeak = 0;
  private wasDown = false;
  /** Since the last press ended: seconds, and how far the fingers opened. */
  private sinceUp = 9;
  private weakest = 0;
  /** Last sample before the fingers began to close. */
  private calm = { x: 0, y: 0, palmX: 0, palmY: 0 };
  /** What the aim is off the cursor since the fingers half closed and stayed so, and the strengths between which it belongs. */
  private lean = { x: 0, y: 0, from: 0, to: 0 };

  constructor(readonly side: Side, private host: AirHost) {}

  step(hand: AirHand, targets: readonly AirTarget[], dt: number, opt: AirOptions, isTaken: (key: object) => boolean) {
    if (!hand.present) { this.reset(); return; }
    this.aim(hand, dt);
    const down = this.gripping(hand, dt, opt), pressed = hand.pressed ? !this.wasDown || !this.soft : down && !this.wasDown;
    this.wasDown = down; if (hand.down) this.soft = false;
    if (hand.appeared && hand.down) { this.finish(true); this.phase = 'blocked'; }

    if (this.phase !== 'free') {
      if (down) { this.hold(hand.strength, dt); return; }
      if (this.phase !== 'blocked') { this.sinceUp = 0; this.weakest = hand.strength; }
      this.finish(false);
    }
    this.sinceUp += dt; this.weakest = Math.min(this.weakest, hand.strength);

    const hit = this.pick(targets, opt.snap), slow = this.speed < (opt.fast ?? Infinity);
    if (hit?.key !== this.hover?.key) { this.hoverTime = 0; if (this.arming) this.arming = false; }
    else if (hit) this.hoverTime += slow ? dt : dt * 0.25;
    this.hover = hit;
    const settled = hit !== null && this.hoverTime >= Math.max(HOVER_DELAY, Math.min(0.2, (opt.interval ?? 0) * 1.2));
    const control = settled && (hit?.kind === 'button' || hit?.kind === 'drag') ? hit : null;
    this.show(control?.key ?? null);

    if (down) {
      // Closed a moment too early, but on a control and not in passing: wait and see whether the hand stays on it.
      if (pressed && !settled && slow && (hit?.kind === 'button' || hit?.kind === 'drag')) this.arming = true;
      if (!settled && this.arming) { this.capture = true; return; }
      const fresh = pressed || this.arming;
      this.arming = false;
      if (!fresh || !settled) this.block();
      else if (opt.mute || this.bounced()) this.phase = 'held';
      else this.press(hit!, hand.strength, isTaken);
    } else this.arming = false;
    if (!down && hand.middle && control && !opt.mute) this.host.middle(this.side, control.key);
    this.capture = this.phase === 'free' ? settled && !hand.pointing : this.phase !== 'blocked';
  }

  private gripping(hand: AirHand, dt: number, opt: AirOptions) {
    const s = hand.strength;
    if (hand.down) { this.softFor = 0; return true; }
    if (this.soft) { this.softPeak = Math.max(this.softPeak, s); return (this.soft = s > this.softPeak - SOFT_END); }
    const sign = this.closing && this.phase === 'free' && this.shown !== null && s >= SOFT && s - this.open >= SOFT_RISE && this.speed < SOFT_SPEED * (opt.fast ?? Infinity) && this.hoverTime > SOFT_HOVER;
    this.softFor = sign ? this.softFor + dt : 0;
    if (this.softFor < Math.max(SOFT_FOR, opt.interval ?? 0)) return false;
    this.softPeak = s; this.softFor = 0;
    return (this.soft = true);
  }

  /** Hand lost or UI torn down: whatever was in progress is cancelled, never clicked. */
  reset() {
    this.finish(true);
    this.show(null);
    this.hover = null; this.hoverTime = 0; this.nearest = Infinity; this.capture = false; this.speed = 0; this.sinceUp = 9; this.arming = this.soft = this.wasDown = false; this.softFor = 0;
  }

  /**
   * The cursor sits between two finger tips, so closing them drags it by up to 100 px, and a slow pinch does so over
   * a second or more. From the moment the fingers start to close until they open again the aim follows the palm instead.
   * Many people keep the fingers half closed while they aim: that is their open hand after a while. The ring must not jump
   * back into the fingers then, so it goes there only as the hand travels or the fingers open again.
   */
  private aim(hand: AirHand, dt: number) {
    const s = hand.strength, c = this.calm, o = this.lean, px = this.x, py = this.y;
    if (hand.appeared) { this.open = s; this.closing = false; o.x = o.y = 0; }
    this.open += (s - this.open) * (s < this.open ? 1 : damp(0.6, dt));
    const rise = s - this.open;
    if (this.closing) {
      this.peak = Math.max(this.peak, s);
      if (!hand.down && (s < this.peak - 0.15 || rise < 0.04)) { this.closing = false; o.x = c.x + hand.palmX - c.palmX - hand.x; o.y = c.y + hand.palmY - c.palmY - hand.y; o.from = Math.min(o.from, s - 0.05); o.to = s; }
    } else if (!hand.appeared && (hand.pressed || rise > 0.08)) { this.closing = true; this.peak = s; o.from = this.open; }
    if (this.closing) { this.x = c.x + hand.palmX - c.palmX; this.y = c.y + hand.palmY - c.palmY; }
    else {
      const k = Math.exp(-Math.hypot(hand.palmX - this.palmX, hand.palmY - this.palmY) / LEAN_FADE); o.x *= k; o.y *= k;
      const part = clamp((s - o.from) / Math.max(0.05, o.to - o.from));
      this.x = hand.x + o.x * part; this.y = hand.y + o.y * part;
      if (rise < 0.08) { c.x = this.x; c.y = this.y; c.palmX = hand.palmX; c.palmY = hand.palmY; }
    }
    this.palmX = hand.palmX; this.palmY = hand.palmY;
    if (hand.appeared) this.speed = 0;
    else if (dt > 0) this.speed += (Math.hypot(this.x - px, this.y - py) / dt - this.speed) * damp(18, dt);
  }

  private bounced() {
    const { sinceUp: t, weakest: w } = this;
    return t < BOUNCE || (t < BOUNCE_LONG && w > 0.4) || (t < BOUNCE_OPEN && w > this.open + 0.15);
  }

  private press(t: AirTarget, strength: number, isTaken: (key: object) => boolean) {
    const { x, y } = this;
    this.startX = x; this.startY = this.lastY = y;
    this.grip = strength; this.looseFor = 0;
    this.scroller = t.kind === 'scroll' ? t.key : t.scroller;
    if (t.kind === 'surface' || (t.kind === 'drag' && isTaken(t.key))) { this.phase = 'held'; return; }
    if (t.kind === 'scroll') { this.phase = 'scroll'; return; }
    this.active = t.key;
    this.host.press(this.side, t.key, x, y);
    // Inside a scrolling list the press may still become a scroll, so nothing happens until that is decided.
    if (this.scroller) this.phase = t.kind === 'drag' ? 'choose' : 'pending';
    else if (t.kind === 'drag') { this.phase = 'drag'; this.host.dragStart(this.side, t.key, x, y); }
    else { this.phase = 'held'; this.host.click(this.side, t.key); }
  }

  private hold(strength: number, dt: number) {
    if (this.phase === 'blocked') { this.capture = false; return; }
    this.capture = true;
    const { x, y, active } = this;
    if (active && this.phase !== 'held' && !this.host.alive(active)) { this.finish(true); this.phase = 'held'; return; }

    // The hand starts to leave while the fingers are still opening, and near the edge of the picture the tracker
    // reports the release a quarter of a second late: from the first sign of opening that travel no longer counts.
    this.grip = Math.max(strength, this.grip - dt * 0.12);
    if (strength < this.grip - (this.soft ? SOFT_END : OPENING)) {
      if ((this.looseFor += dt) < LOOSE_FOR) return;
      this.grip = strength; // still closed: it was only a looser hold
    }
    this.looseFor = 0;

    const dx = Math.abs(x - this.startX), dy = Math.abs(y - this.startY);
    if (this.phase === 'choose' && dx > SLIDE_START && dx > dy) {
      this.phase = 'drag';
      this.host.dragStart(this.side, active!, this.startX, this.startY);
    }
    if (this.phase === 'drag') this.host.dragMove(this.side, active!, x, y);
    else if ((this.phase === 'pending' || this.phase === 'choose') && dy > SCROLL_START) {
      this.phase = 'scroll'; this.active = null; this.lastY = y; this.show(null);
    } else if (this.phase === 'scroll') {
      if (y !== this.lastY) this.host.scroll(this.side, this.scroller!, this.lastY - y);
      this.lastY = y;
    }
  }

  private finish(cancelled: boolean) {
    const { phase, active } = this;
    this.phase = 'free'; this.active = null; this.scroller = null;
    if (active && phase === 'drag') this.host.dragEnd(this.side, active, cancelled);
    else if (active && phase === 'pending' && !cancelled && this.host.alive(active)) this.host.click(this.side, active);
  }

  private block() { this.phase = 'blocked'; this.show(null); this.hover = null; this.hoverTime = 0; }

  /** The control being dragged, so the other hand cannot fight over it. */
  get dragging() { return this.phase === 'drag' || this.phase === 'choose' ? this.active : null; }

  private show(key: object | null) {
    if (key === this.shown) return;
    this.shown = key; this.host.hover(this.side, key);
  }

  private pick(targets: readonly AirTarget[], snap: number): AirTarget | null {
    let best: AirTarget | null = null, bestD = Infinity, bestC = Infinity, area: AirTarget | null = null;
    const { x, y } = this;
    this.nearest = Infinity;
    for (const t of targets) {
      const { edge } = t;
      const dx = Math.max(edge === 'left' ? 0 : t.x - x, 0, edge === 'right' ? 0 : x - t.x - t.w);
      const dy = Math.max(edge === 'top' ? 0 : t.y - y, 0, edge === 'bottom' ? 0 : y - t.y - t.h);
      let d = Math.hypot(dx, dy);
      if (d < this.nearest) this.nearest = d;
      if (t.kind === 'scroll' || t.kind === 'surface') {
        if (d === 0 && (!area || t.kind === 'scroll')) area = t;
        continue;
      }
      // Sticky, so a hand on the line between two controls does not flicker; more so while the fingers close.
      if (snap > 0 && t.key === this.hover?.key) d -= this.closing ? 16 : 10;
      // The aimed at control is let go late: near the border of the picture the tracker makes hands jump.
      if (d > Math.min(snap, t.slack ?? snap) + (snap > 0 && t.key === this.shown && this.hoverTime > 0.3 ? HELD_ON : 0)) continue;
      const c = Math.hypot(t.x + t.w / 2 - x, t.y + t.h / 2 - y);
      if (d < bestD || (d === bestD && c < bestC)) { best = t; bestD = d; bestC = c; }
    }
    return best ?? area;
  }
}
