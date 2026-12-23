import type { FrameContext, Side, TrackerStatus } from '../core/types';
import { clamp, damp, invLerp } from '../core/math';
import { AirPointer, type AirHand, type AirHost, type AirTarget } from './air';
import { h, setClass, setVar } from './dom';

/** One continuous interaction, driven alike by the mouse and by a pinch. */
export interface Gesture {
  start(x: number, y: number): void;
  move?(x: number, y: number): void;
  end?(cancelled: boolean): void;
  /** Middle-finger pinch, or right mouse button. */
  middle?(): void;
}
const gestures = new WeakMap<Element, Gesture>();
const SIDES: readonly Side[] = ['left', 'right'];

/** Makes an element draggable by mouse and by hand. */
export function bindGesture(el: HTMLElement, g: Gesture) {
  gestures.set(el, g);
  el.setAttribute('data-air', 'drag');
  el.style.touchAction = 'none';
  let id = -1;
  el.addEventListener('pointerdown', e => {
    if (e.button !== 0 || id !== -1) return;
    id = e.pointerId; el.setPointerCapture(id); g.start(e.clientX, e.clientY);
  });
  el.addEventListener('pointermove', e => { if (e.pointerId === id) g.move?.(e.clientX, e.clientY); });
  const end = (cancelled: boolean) => (e: PointerEvent) => { if (e.pointerId === id) { id = -1; g.end?.(cancelled); } };
  el.addEventListener('pointerup', end(false));
  el.addEventListener('pointercancel', end(true));
  if (g.middle) el.addEventListener('contextmenu', e => { e.preventDefault(); g.middle!(); });
}

const RETICLE = `<svg viewBox="-50 -50 100 100"><g class="r-spin"><circle r="34" pathLength="120" stroke-dasharray="26 14"/></g>
<circle class="r-arc" r="42" pathLength="100"/><path class="r-ticks" d="M0-26v-7M0 26v7M-26 0h-7M26 0h7"/><circle class="r-dot" r="3.5"/></svg>`;

interface Reticle { el: HTMLElement; x: number; y: number; opacity: number }

/** Binds AirPointer to the DOM: collects [data-air] rectangles, draws reticles and feedback. */
export class AirLayer implements AirHost {
  readonly capture = { left: false, right: false };
  private pointers = { left: new AirPointer('left', this), right: new AirPointer('right', this) };
  private hands: Record<Side, AirHand> = { left: blankHand(), right: blankHand() };
  private reticles: Record<Side, Reticle>;
  private hovered: Record<Side, HTMLElement | null> = { left: null, right: null };
  private targets: AirTarget[] = [];
  private pool = new WeakMap<Element, AirTarget>();
  private rings: HTMLElement[] = [];
  private ring = 0;
  private dirty = true;
  private age = 0;
  private mouseDown = false;
  private mouseAt = -1e9;
  private observer: MutationObserver;
  private abort = new AbortController();
  private taken = (key: object) => this.pointers.left.dragging === key || this.pointers.right.dragging === key;

  /** `scope` returns the element whose controls are reachable right now (topmost dialog or the HUD). */
  constructor(private root: HTMLElement, private scope: () => HTMLElement) {
    const make = (side: Side): Reticle => {
      const el = h('div', { class: `reticle ${side}`, html: RETICLE });
      root.append(el);
      return { el, x: 0, y: 0, opacity: 0 };
    };
    this.reticles = { left: make('left'), right: make('right') };
    for (let i = 0; i < 4; i++) { const r = h('div', { class: 'air-ring' }); this.rings.push(r); root.append(r); }
    this.observer = new MutationObserver(() => { this.dirty = true; });
    this.observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'disabled'] });
    const o = { signal: this.abort.signal, capture: true, passive: true };
    const seen = (e: PointerEvent) => { this.mouseAt = performance.now(); if (e.type === 'pointerdown') this.mouseDown = true; };
    addEventListener('pointerdown', seen, o);
    addEventListener('pointermove', seen, o);
    addEventListener('pointerup', () => { this.mouseDown = false; }, o);
    addEventListener('pointercancel', () => { this.mouseDown = false; }, o);
    addEventListener('resize', () => { this.dirty = true; }, o);
    root.addEventListener('scroll', () => { this.dirty = true; }, o);
  }

  /** Rectangles may have moved (panel opened, list changed). */
  invalidate() { this.dirty = true; }

  update(ctx: FrameContext, status: TrackerStatus) {
    const { left, right } = ctx.tracking.hands;
    this.age += ctx.dt;
    // Transitions move things without telling anyone, hence the periodic refresh while a hand is up.
    if ((left.present || right.present) && (this.dirty ? this.age > 0.03 : this.age > 0.25)) this.collect();
    // In mouse mode the simulated hand follows the real pointer, which already clicks by itself.
    const mouse = status.kind === 'simulated' && (this.mouseDown || performance.now() - this.mouseAt < 1000);
    const snap = mouse ? 0 : Math.max(40, innerHeight * 0.045);
    const opt = { snap, mute: mouse };
    for (const side of SIDES) {
      const src = ctx.tracking.hands[side], hand = this.hands[side], p = this.pointers[side];
      hand.present = src.present; hand.appeared = src.appeared;
      hand.x = src.cursor.x * innerWidth; hand.y = src.cursor.y * innerHeight;
      hand.down = src.pinch[0].down; hand.pressed = src.pinch[0].pressed; hand.strength = src.pinch[0].strength;
      hand.middle = src.pinch[1].pressed;
      p.step(hand, this.targets, ctx.dt, opt, this.taken);
      this.capture[side] = p.capture;
      this.drawReticle(side, hand, p, mouse, ctx.dt);
    }
  }

  private drawReticle(side: Side, hand: AirHand, p: AirPointer, mouse: boolean, dt: number) {
    const r = this.reticles[side], busy = p.phase !== 'free' && p.phase !== 'blocked';
    const near = !hand.present || mouse || p.phase === 'blocked' ? 0 : busy ? 1 : 1 - invLerp(90, 240, p.nearest);
    r.opacity += (near - r.opacity) * damp(near > r.opacity ? 18 : 10, dt);
    if (r.opacity < 0.02) r.opacity = 0;
    if (r.el.style.visibility !== (r.opacity ? 'visible' : 'hidden')) r.el.style.visibility = r.opacity ? 'visible' : 'hidden';
    if (!r.opacity) { r.x = hand.x; r.y = hand.y; return; }
    // Lean toward the control it would hit, so the snap is visible.
    let x = hand.x, y = hand.y;
    const t = p.phase === 'free' && p.hover && (p.hover.kind === 'button' || p.hover.kind === 'drag') ? p.hover : null;
    if (t) {
      x += (clamp(x, t.x + Math.min(t.w, 24) / 2, t.x + t.w - Math.min(t.w, 24) / 2) - x) * 0.7;
      y += (clamp(y, t.y + Math.min(t.h, 24) / 2, t.y + t.h - Math.min(t.h, 24) / 2) - y) * 0.7;
    }
    const k = damp(40, dt);
    r.x += (x - r.x) * k; r.y += (y - r.y) * k;
    r.el.style.transform = `translate3d(${r.x.toFixed(1)}px,${r.y.toFixed(1)}px,0)`;
    setVar(r.el, '--o', r.opacity);
    setVar(r.el, '--p', hand.down ? 1 : hand.strength);
    setClass(r.el, 'hot', !!t);
    setClass(r.el, 'down', busy);
  }

  private collect() {
    this.dirty = false; this.age = 0;
    this.targets.length = 0;
    for (const el of this.scope().querySelectorAll<HTMLElement>('[data-air]')) {
      if ((el as HTMLButtonElement).disabled || !el.checkVisibility({ visibilityProperty: true })) continue;
      const r = el.getBoundingClientRect();
      let x0 = r.left, y0 = r.top, x1 = r.right, y1 = r.bottom;
      const kind = gestures.has(el) ? 'drag' : el.dataset.air === 'scroll' ? 'scroll' : el.dataset.air === 'surface' ? 'surface' : 'button';
      const box = el.parentElement?.closest<HTMLElement>('[data-air="scroll"]') ?? null;
      if (box) {
        const b = box.getBoundingClientRect();
        x0 = Math.max(x0, b.left); y0 = Math.max(y0, b.top); x1 = Math.min(x1, b.right); y1 = Math.min(y1, b.bottom);
      }
      if (x1 - x0 < 6 || y1 - y0 < 6) continue;
      let t = this.pool.get(el);
      if (!t) this.pool.set(el, t = { key: el, kind, x: 0, y: 0, w: 0, h: 0, scroller: null });
      t.kind = kind; t.x = x0; t.y = y0; t.w = x1 - x0; t.h = y1 - y0;
      t.scroller = box && box.scrollHeight > box.clientHeight + 2 ? box : null;
      this.targets.push(t);
    }
  }

  // AirHost
  hover(side: Side, key: object | null) {
    const prev = this.hovered[side], other = this.hovered[side === 'left' ? 'right' : 'left'];
    if (prev && prev !== other) prev.classList.remove('air-hover');
    this.hovered[side] = key as HTMLElement | null;
    (key as HTMLElement | null)?.classList.add('air-hover');
  }
  press(_side: Side, key: object, x: number, y: number) {
    const el = key as HTMLElement;
    el.animate([{ filter: 'brightness(2.4)' }, { filter: 'brightness(1)' }], { duration: 260, easing: 'ease-out' });
    const ring = this.rings[this.ring = (this.ring + 1) % this.rings.length];
    ring.style.left = `${x}px`; ring.style.top = `${y}px`;
    ring.animate([{ transform: 'scale(.25)', opacity: 1 }, { transform: 'scale(1.5)', opacity: 0 }], { duration: 420, easing: 'cubic-bezier(.1,.7,.3,1)' });
  }
  click(_side: Side, key: object) { (key as HTMLElement).click(); this.dirty = true; }
  dragStart(_side: Side, key: object, x: number, y: number) { gestures.get(key as Element)?.start(x, y); }
  dragMove(_side: Side, key: object, x: number, y: number) { gestures.get(key as Element)?.move?.(x, y); }
  dragEnd(_side: Side, key: object, cancelled: boolean) { gestures.get(key as Element)?.end?.(cancelled); this.dirty = true; }
  scroll(_side: Side, key: object, dy: number) { (key as HTMLElement).scrollTop += dy; }
  middle(_side: Side, key: object) { gestures.get(key as Element)?.middle?.(); }
  alive(key: object) {
    const el = key as HTMLButtonElement;
    return el.isConnected && !el.disabled && el.checkVisibility({ visibilityProperty: true });
  }

  dispose() {
    this.abort.abort(); this.observer.disconnect();
    for (const s of SIDES) this.pointers[s].reset();
  }
}

const blankHand = (): AirHand => ({ present: false, appeared: false, x: 0, y: 0, down: false, pressed: false, strength: 0, middle: false });
