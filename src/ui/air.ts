/**
 * Air-pinch pointer: turns a hand cursor + pinch edges into hover / click / drag / scroll on rectangles.
 * Pure logic (no DOM) so it can be tested exactly; airdom.ts binds it to elements.
 */
import type { Side } from '../core/types';
import { damp } from '../core/math';

export type AirKind = 'button' | 'drag' | 'scroll' | 'surface';
export interface AirTarget {
  key: object;
  kind: AirKind;
  x: number; y: number; w: number; h: number;
  /** Scroll container this control lives in, if it can actually scroll. */
  scroller: object | null;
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
}

/** The cursor must rest on a control this long before it counts: hands sweeping past do not get captured,
 *  and a pinch that closed just before arriving (its edge is reported late) is not a click. */
export const HOVER_DELAY = 0.05;
/** Vertical travel that turns a press inside a scrolling list into a scroll. */
export const SCROLL_START = 22;

type Phase = 'free' | 'blocked' | 'held' | 'drag' | 'scroll' | 'pending';

export class AirPointer {
  capture = false;
  phase: Phase = 'free';
  hover: AirTarget | null = null;
  /** Distance to the nearest control or panel, px (Infinity = nothing). */
  nearest = Infinity;
  private hoverTime = 0;
  private shown: object | null = null;
  private active: object | null = null;
  private scroller: object | null = null;
  private startY = 0;
  private lastY = 0;
  /** Where the hand really aims, px: the cursor, without the drift of a closing pinch. */
  x = 0;
  y = 0;
  /** Strength of the relaxed hand: follows openings at once and slow changes of posture gradually. */
  private open = 0;
  private closing = false;
  private peak = 0;
  /** Last sample before the fingers began to close. */
  private calm = { x: 0, y: 0, palmX: 0, palmY: 0 };

  constructor(readonly side: Side, private host: AirHost) {}

  step(hand: AirHand, targets: readonly AirTarget[], dt: number, opt: AirOptions, isTaken: (key: object) => boolean) {
    if (!hand.present) { this.reset(); return; }
    this.aim(hand, dt);
    if (hand.appeared && hand.down) { this.finish(true); this.phase = 'blocked'; }

    if (this.phase !== 'free') {
      if (hand.down) { this.hold(); return; }
      this.finish(false);
    }

    const hit = this.pick(targets, opt.snap);
    if (hit?.key !== this.hover?.key) this.hoverTime = 0; else if (hit) this.hoverTime += dt;
    this.hover = hit;
    const settled = hit !== null && this.hoverTime >= HOVER_DELAY;
    const control = settled && (hit?.kind === 'button' || hit?.kind === 'drag') ? hit : null;
    this.show(control?.key ?? null);

    if (hand.down) {
      if (!hand.pressed || !settled) this.block();
      else if (opt.mute) this.phase = 'held';
      else this.press(hit!, isTaken);
    } else if (hand.middle && control && !opt.mute) this.host.middle(this.side, control.key);
    this.capture = this.phase === 'free' ? settled : this.phase !== 'blocked';
  }

  /** Hand lost or UI torn down: whatever was in progress is cancelled, never clicked. */
  reset() {
    this.finish(true);
    this.show(null);
    this.hover = null; this.hoverTime = 0; this.nearest = Infinity; this.capture = false;
  }

  /**
   * The cursor sits between two finger tips, so closing them drags it by up to 100 px, and a slow pinch does so over
   * a second or more. From the moment the fingers start to close until they open again the aim follows the palm instead.
   */
  private aim(hand: AirHand, dt: number) {
    const s = hand.strength, c = this.calm;
    if (hand.appeared) { this.open = s; this.closing = false; }
    this.open += (s - this.open) * (s < this.open ? 1 : damp(0.6, dt));
    const rise = s - this.open;
    if (this.closing) {
      this.peak = Math.max(this.peak, s);
      if (!hand.down && (s < this.peak - 0.15 || rise < 0.04)) this.closing = false;
    } else if (!hand.appeared && (hand.pressed || rise > 0.08)) { this.closing = true; this.peak = s; }
    if (this.closing) { this.x = c.x + hand.palmX - c.palmX; this.y = c.y + hand.palmY - c.palmY; return; }
    this.x = hand.x; this.y = hand.y;
    if (rise < 0.04) { c.x = hand.x; c.y = hand.y; c.palmX = hand.palmX; c.palmY = hand.palmY; }
  }

  private press(t: AirTarget, isTaken: (key: object) => boolean) {
    const { x, y } = this;
    this.startY = this.lastY = y;
    this.scroller = t.kind === 'scroll' ? t.key : t.scroller;
    if (t.kind === 'surface' || (t.kind === 'drag' && isTaken(t.key))) { this.phase = 'held'; return; }
    if (t.kind === 'scroll') { this.phase = 'scroll'; return; }
    this.active = t.key;
    this.host.press(this.side, t.key, x, y);
    if (t.kind === 'drag') { this.phase = 'drag'; this.host.dragStart(this.side, t.key, x, y); }
    // Inside a scrolling list the press may still become a scroll, so the click waits for the release.
    else if (this.scroller) this.phase = 'pending';
    else { this.phase = 'held'; this.host.click(this.side, t.key); }
  }

  private hold() {
    if (this.phase === 'blocked') { this.capture = false; return; }
    this.capture = true;
    if (this.active && (this.phase === 'drag' || this.phase === 'pending') && !this.host.alive(this.active)) {
      this.finish(true); this.phase = 'held'; return;
    }
    const { x, y } = this;
    if (this.phase === 'drag') this.host.dragMove(this.side, this.active!, x, y);
    else if (this.phase === 'pending' && Math.abs(y - this.startY) > SCROLL_START) {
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
  get dragging() { return this.phase === 'drag' ? this.active : null; }

  private show(key: object | null) {
    if (key === this.shown) return;
    this.shown = key; this.host.hover(this.side, key);
  }

  private pick(targets: readonly AirTarget[], snap: number): AirTarget | null {
    let best: AirTarget | null = null, bestD = Infinity, bestC = Infinity, area: AirTarget | null = null;
    this.nearest = Infinity;
    for (const t of targets) {
      const dx = Math.max(t.x - this.x, 0, this.x - t.x - t.w), dy = Math.max(t.y - this.y, 0, this.y - t.y - t.h);
      let d = Math.hypot(dx, dy);
      if (d < this.nearest) this.nearest = d;
      if (t.kind === 'scroll' || t.kind === 'surface') {
        if (d === 0 && (!area || t.kind === 'scroll')) area = t;
        continue;
      }
      // A little sticky, so a hand on the line between two controls does not flicker.
      if (snap > 0 && t.key === this.hover?.key) d -= 10;
      if (d > snap) continue;
      const c = Math.hypot(t.x + t.w / 2 - this.x, t.y + t.h / 2 - this.y);
      if (d < bestD || (d === bestD && c < bestC)) { best = t; bestD = d; bestC = c; }
    }
    return best ?? area;
  }
}
