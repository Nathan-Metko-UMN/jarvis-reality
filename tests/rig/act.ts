/** Things people do with their hands, built from the movements in person.ts. Times are what the person plans; what the app
 *  makes of it is measured by the scenarios. */
import type { Vec3 } from '../../src/core/types';
import type { Act, App, Target } from './app';
import type { Hand, Hold } from './person';

export const wait = function* (s: number): Act { if (s > 0) yield s; };

/** The hand comes up from the lap to a comfortable place. */
export function* raise(app: App, h: Hand, hold: Hold = 'relaxed'): Act {
  const m = h.side === 'right' ? 1 : -1, r = app.rng;
  h.anchor('palm'); h.place(m * 0.2, -0.5); h.set(hold); h.up = true;
  yield h.reach(m * r.between(0.1, 0.17), r.between(-0.1, 0), h.goal[2]);
  yield app.me.reaction;
}
export function* lower(app: App, h: Hand): Act {
  const m = h.side === 'right' ? 1 : -1;
  h.anchor('palm'); yield h.reach(m * 0.22, -0.5, h.goal[2]); h.up = false;
}
/** Look, correct, look again: `off` tells how many pixels are missing. */
export function* steer(app: App, h: Hand, off: () => [number, number], good = 14, tries = 3): Act {
  for (let i = 0; i < tries; i++) {
    yield app.me.reaction;
    // The hand has left the picture and with it its drawing: everybody comes back a little.
    if (!app.hand(h.side).present) { yield h.nudge(-Math.sign(h.goal[0]) * 0.035, h.goal[1] > 0.1 ? -0.03 : h.goal[1] < -0.12 ? 0.03 : 0, 0); continue; }
    const [x, y] = off(); if (!(Math.hypot(x, y) > good)) return;
    const g = app.scale(h.side), k = app.rng.between(0.8, 1.02);
    yield h.nudge(x * g[0] * k, y * g[1] * k, 0, { width: Math.abs(good * g[0]) });
  }
}
/** Reach for a place on the screen and correct by what is drawn there. */
export function* point(app: App, h: Hand, x: number, y: number, o: { what?: Target; good?: number; dist?: number; dur?: number; tries?: number } = {}): Act {
  const what = o.what ?? 'touch', good = o.good ?? 25; if (what === 'touch' || what === 'cursor') h.ready();
  const at = app.aim(h, x, y, what, o.dist);
  yield h.reach(at[0], at[1], at[2], { width: Math.abs(good * app.scale(h.side)[0] * 1.5), dur: o.dur });
  if (what === 'cursor') yield* steer(app, h, () => { const c = app.ring(h.side); return [x - c[0], y - c[1]]; }, good, o.tries ?? 3);
  else if (o.tries !== 0) { const e = h.goal; if (Math.hypot(e[0] - at[0], e[1] - at[1]) > Math.abs(good * app.scale(h.side)[0])) { yield app.me.reaction; yield h.reach(at[0], at[1], e[2], { width: 0.01 }); } }
}
/** Let go and take the hand away, as people do: often before the fingers are open. */
export function* letGo(app: App, h: Hand, o: { away?: boolean; fist?: boolean } = {}): Act {
  const t = h.who.leave, delay = app.rng.between(t[0], t[1]), m = h.side === 'right' ? 1 : -1, r = app.rng;
  let d = o.fist ? h.hold('relaxed') : h.release();
  if (o.away !== false) {
    const start = Math.max(0, d * 0.75 + delay);
    d = Math.max(d, h.nudge(m * r.between(0.02, 0.09), -r.between(0.05, 0.13), r.between(-0.02, 0.05), { delay: start, width: 0.05 }));
  }
  yield d;
}
export const dist3 = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
