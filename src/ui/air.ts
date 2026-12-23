/**
 * Air-pinch pointer: turns a hand cursor + pinch edges into hover / click / drag / scroll on rectangles.
 * Pure logic (no DOM) so it can be tested exactly; airdom.ts binds it to elements.
 */
import type { Side } from '../core/types';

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
  /** pixels */
  x: number; y: number;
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

  constructor(readonly side: Side, private host: AirHost) {}

  step(hand: AirHand, targets: readonly AirTarget[], dt: number, opt: AirOptions, isTaken: (key: object) => boolean) {
    if (!hand.present) { this.reset(); return; }
    if (hand.appeared && hand.down) { this.finish(true); this.phase = 'blocked'; }

    if (this.phase !== 'free') {
      if (hand.down) { this.hold(hand); return; }
      this.finish(false);
    }

    const hit = this.pick(hand, targets, opt.snap);
    if (hit?.key !== this.hover?.key) this.hoverTime = 0; else if (hit) this.hoverTime += dt;
    this.hover = hit;
    const settled = !!hit && this.hoverTime >= HOVER_DELAY;
    const control = settled && (hit.kind === 'button' || hit.kind === 'drag') ? hit : null;
    this.show(control?.key ?? null);

    if (hand.down) {
      if (!hand.pressed || !settled) this.block();
      else if (opt.mute) this.phase = 'held';
      else this.press(hand, hit!, isTaken);
    } else if (hand.middle && control && !opt.mute) this.host.middle(this.side, control.key);
    this.capture = this.phase === 'free' ? settled : this.phase !== 'blocked';
  }

  /** Hand lost or UI torn down: whatever was in progress is cancelled, never clicked. */
  reset() {
    this.finish(true);
    this.show(null);
    this.hover = null; this.hoverTime = 0; this.nearest = Infinity; this.capture = false;
  }

  private press(hand: AirHand, t: AirTarget, isTaken: (key: object) => boolean) {
    this.startY = this.lastY = hand.y;
    this.scroller = t.kind === 'scroll' ? t.key : t.scroller;
    if (t.kind === 'surface' || (t.kind === 'drag' && isTaken(t.key))) { this.phase = 'held'; return; }
    if (t.kind === 'scroll') { this.phase = 'scroll'; return; }
    this.active = t.key;
    this.host.press(this.side, t.key, hand.x, hand.y);
    if (t.kind === 'drag') { this.phase = 'drag'; this.host.dragStart(this.side, t.key, hand.x, hand.y); }
    // Inside a scrolling list the press may still become a scroll, so the click waits for the release.
    else if (this.scroller) this.phase = 'pending';
    else { this.phase = 'held'; this.host.click(this.side, t.key); }
  }

  private hold(hand: AirHand) {
    if (this.phase === 'blocked') { this.capture = false; return; }
    this.capture = true;
    if (this.active && (this.phase === 'drag' || this.phase === 'pending') && !this.host.alive(this.active)) {
      this.finish(true); this.phase = 'held'; return;
    }
    if (this.phase === 'drag') this.host.dragMove(this.side, this.active!, hand.x, hand.y);
    else if (this.phase === 'pending' && Math.abs(hand.y - this.startY) > SCROLL_START) {
      this.phase = 'scroll'; this.active = null; this.lastY = hand.y; this.show(null);
    } else if (this.phase === 'scroll') {
      if (hand.y !== this.lastY) this.host.scroll(this.side, this.scroller!, this.lastY - hand.y);
      this.lastY = hand.y;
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

  private pick(hand: AirHand, targets: readonly AirTarget[], snap: number): AirTarget | null {
    let best: AirTarget | null = null, bestD = Infinity, bestC = Infinity, area: AirTarget | null = null;
    this.nearest = Infinity;
    for (const t of targets) {
      const dx = Math.max(t.x - hand.x, 0, hand.x - t.x - t.w), dy = Math.max(t.y - hand.y, 0, hand.y - t.y - t.h);
      let d = Math.hypot(dx, dy);
      if (d < this.nearest) this.nearest = d;
      if (t.kind === 'scroll' || t.kind === 'surface') {
        if (d === 0 && (!area || t.kind === 'scroll')) area = t;
        continue;
      }
      // Closing the finger drags the cursor a little: once a pinch is forming, stay on the hovered control.
      if (snap > 0 && t.key === this.hover?.key) d -= hand.strength > 0.5 ? 40 : 10;
      if (d > snap) continue;
      const c = Math.hypot(t.x + t.w / 2 - hand.x, t.y + t.h / 2 - hand.y);
      if (d < bestD || (d === bestD && c < bestC)) { best = t; bestD = d; bestC = c; }
    }
    return best ?? area;
  }
}
