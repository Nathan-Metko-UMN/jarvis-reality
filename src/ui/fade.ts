import type { FrameContext } from '../core/types';
import { setClass } from './dom';

const AFTER = 4;

interface Group { el: HTMLElement; quiet: number; x0: number; y0: number; x1: number; y1: number }
const inside = (g: Group, x: number, y: number) => x > g.x0 && x < g.x1 && y > g.y0 && y < g.y1;

/** Dims groups of controls ('idle' class) that no hand or moving mouse has been near for a while. */
export class Fader {
  private groups: Group[];
  private measure = 0;
  private mx = -1e4;
  private my = -1e4;
  private abort = new AbortController();

  /** `busy`: this group must stay fully visible for now (a panel of it is open). */
  constructor(els: HTMLElement[], private busy: (el: HTMLElement) => boolean) {
    this.groups = els.map(el => ({ el, quiet: 0, x0: 0, y0: 0, x1: 0, y1: 0 }));
    window.addEventListener('pointermove', e => { this.mx = e.clientX; this.my = e.clientY; }, { signal: this.abort.signal, passive: true });
  }
  /** Everything fully visible again, e.g. after switching modes. */
  wake() { for (const g of this.groups) g.quiet = 0; this.measure = 0; }

  update(ctx: FrameContext) {
    const { left, right } = ctx.tracking.hands, near = innerHeight * 0.1 + 40;
    if ((this.measure -= ctx.dt) <= 0) {
      this.measure = 0.5;
      for (const g of this.groups) { const r = g.el.getBoundingClientRect(); g.x0 = r.left - near; g.y0 = r.top - near; g.x1 = r.right + near; g.y1 = r.bottom + near; }
    }
    for (const g of this.groups) {
      const awake = inside(g, this.mx, this.my) || (left.present && inside(g, left.cursor.x * innerWidth, left.cursor.y * innerHeight))
        || (right.present && inside(g, right.cursor.x * innerWidth, right.cursor.y * innerHeight)) || this.busy(g.el);
      g.quiet = awake ? 0 : g.quiet + ctx.dt;
      setClass(g.el, 'idle', g.quiet > AFTER);
    }
    this.mx = this.my = -1e4; // a parked mouse does not count
  }
  dispose() { this.abort.abort(); }
}
