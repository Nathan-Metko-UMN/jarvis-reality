import type { FrameContext } from '../core/types';

/** Pictures and tracking results per second. The clamped ctx.dt would flatter a slow machine, so it reads the clock. */
export class Meter {
  /** Per second, refreshed about once a second. */
  picture = 0; results = 0;
  private from = 0; private pictures = 0; private ids = 0; private lastId = -1;
  private sums = { ms: 0, pictures: 0, ids: 0 };

  update(ctx: FrameContext, now = performance.now()) {
    const { frameId } = ctx.tracking, step = this.lastId < 0 ? 0 : frameId - this.lastId;
    this.lastId = frameId;
    this.pictures++; if (step > 0 && step < 100) this.ids += step; // anything else: the tracker was exchanged
    if (!this.from) { this.from = now; this.pictures = this.ids = 0; return; }
    const ms = now - this.from;
    if (ms < 1000) return;
    this.picture = this.pictures * 1000 / ms; this.results = this.ids * 1000 / ms;
    // A minute in the background is not a slow picture.
    if (ms < 5000) { this.sums.ms += ms; this.sums.pictures += this.pictures; this.sums.ids += this.ids; }
    this.from = now; this.pictures = this.ids = 0;
  }
  /** Starts the averages that `mean` reports afresh. */
  mark() { this.sums = { ms: 0, pictures: 0, ids: 0 }; }
  mean() { const { ms, pictures, ids } = this.sums; return ms ? { picture: pictures * 1000 / ms, results: ids * 1000 / ms } : { picture: this.picture, results: this.results }; }
}
