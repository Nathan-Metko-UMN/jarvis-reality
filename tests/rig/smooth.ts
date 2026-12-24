/** How steady and how even: what the drawn hand does on the screen compared with what the real one does. */
import { App, openWorkspace } from './app';
import { wait } from './act';
import { PEOPLE } from './person';
import { CONDITIONS } from './sensor';
import type { ViewName } from '../../src/core/types';

export interface Smooth { cond: string; view: ViewName; /** a still hand: px it strays within a fifth of a second (95 of 100); tip: its drawn index finger */ open: number; tip: number; pinch: number; model: number; /** moving: ms behind, px off the true course after that, unevenness of its speed (0 = as smooth as the hand) */ lag: number; off: number; uneven: number }

const q = (a: number[], p: number) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? NaN; };
/** Largest distance from the local mean, in px, over windows of 0.2 s. */
const stray = (p: [number, number][], n: number) => {
  const out: number[] = [];
  for (let i = 0; i + n <= p.length; i += 2) { let x = 0, y = 0; for (let k = i; k < i + n; k++) { x += p[k][0] / n; y += p[k][1] / n; } let m = 0; for (let k = i; k < i + n; k++) m = Math.max(m, Math.hypot(p[k][0] - x, p[k][1] - y)); out.push(m); }
  return q(out, 0.95);
};
/** Best straight-line fit of the drawn place (px) to the true one (m), for the delay at which it fits best. */
function follow(t: number[], drawn: number[], truth: (t: number) => number) {
  let best = { lag: NaN, off: Infinity, a: 0 };
  for (let lag = 0; lag <= 0.4; lag += 0.005) {
    let sx = 0, sy = 0, xx = 0, xy = 0; const n = t.length, x = t.map((s) => truth(s - lag));
    for (let i = 0; i < n; i++) { sx += x[i] / n; sy += drawn[i] / n; }
    for (let i = 0; i < n; i++) { xx += (x[i] - sx) ** 2; xy += (x[i] - sx) * (drawn[i] - sy); }
    const a = xy / xx; let off = 0; for (let i = 0; i < n; i++) off += (drawn[i] - sy - a * (x[i] - sx)) ** 2 / n;
    if (off < best.off) best = { lag, off, a };
  }
  let un = 0, all = 0;
  for (let i = 3; i < t.length; i++) { const dt = t[i] - t[i - 3], v = (drawn[i] - drawn[i - 3]) / dt, w = (best.a * (truth(t[i] - best.lag) - truth(t[i - 3] - best.lag))) / dt; un += (v - w) ** 2; all += w * w; }
  return { lag: best.lag * 1000, off: Math.sqrt(best.off), uneven: Math.sqrt(un / all) };
}

async function one(cond: number, view: ViewName, k: number) {
  await openWorkspace();
  const c = CONDITIONS[cond], app = new App({ mode: 'workspace', view, cond: c, who: PEOPLE[k % PEOPLE.length], seed: 500 + k * 37 }), h = app.me.right, m = app.item!, n = Math.round(c.app * 0.2);
  const cursor: [number, number][] = [], tip: [number, number][] = [], model: [number, number][] = [], t: number[] = [], x: number[] = [], got: Partial<Smooth> = {}; let on = false, moving = false;
  app.watch.push(() => {
    const s = app.hand('right'), p = app.px(s.pinchPoint);
    if (on && s.present) { cursor.push(p); tip.push(app.px(s.points[8])); model.push(app.px(m.position)); }
    if (moving && s.present) { t.push(app.t); x.push(p[0]); }
  });
  // Truth: where the palm is, a pure swing between two places.
  const W = 2 * Math.PI * 0.6, A = 0.09; let t0 = 0, x0 = 0;
  await app.run((function* () {
    h.anchor('palm'); h.place(0.2, -0.5); h.up = true; h.hold('open');
    const at = app.aim(h, ...app.px(m.position), 'touch'); yield h.reach(...at, { exact: true }); h.hold('open'); yield 0.8;
    on = true; yield 1.6; on = false; got.open = stray(cursor, n); got.tip = stray(tip, n); cursor.length = model.length = 0;
    yield h.pinch(); yield 0.8; on = true; yield 1.6; on = false; got.pinch = stray(cursor, n); got.model = m.held ? stray(model, n) : NaN;
    yield h.release(); yield 0.5;
    x0 = h.goal[0]; t0 = app.t; moving = true;
    // half periods of a sine, each as one reach
    for (let i = 0; i < 5; i++) yield h.reach(x0 + (i % 2 ? A : -A), h.goal[1], h.goal[2], { dur: Math.PI / W, exact: true });
    moving = false;
  })());
  await app.run(wait(0.1));
  const path = (s: number) => { const T = Math.PI / W, i = Math.floor((s - t0) / T), f = (s - t0) / T - i, to = (j: number) => (j < 0 ? 0 : j % 2 ? A : -A), a = i <= 0 ? 0 : to(i - 1), b = i < 0 ? 0 : to(i), g = i < 0 ? 0 : f * f * f * (10 - 15 * f + 6 * f * f); return x0 + a + (b - a) * g; };
  const good = t.length > 20 ? follow(t, x, path) : { lag: NaN, off: NaN, uneven: NaN };
  app.end();
  return { ...got, ...good } as Omit<Smooth, 'cond' | 'view'>;
}
export async function smooth(names: string[], n = 12): Promise<Smooth[]> {
  const out: Smooth[] = [];
  for (const [i, c] of CONDITIONS.entries()) if (names.includes(c.name)) for (const view of ['room', 'ar'] as const) {
    const all: Awaited<ReturnType<typeof one>>[] = []; for (let k = 0; k < n; k++) all.push(await one(i, view, k));
    const mid = (f: keyof (typeof all)[0]) => q(all.map((a) => a[f]).filter((v) => v === v), 0.5);
    out.push({ cond: c.name, view, open: mid('open'), tip: mid('tip'), pinch: mid('pinch'), model: mid('model'), lag: mid('lag'), off: mid('off'), uneven: mid('uneven') });
  }
  return out;
}
export const smoothTable = (r: Smooth[]) => ['How smooth (px on a 1440 x 900 window)'.padEnd(42) + 'still: open   finger  pinched    model   moving: ms late   px off   uneven', ...r.map((s) => `${s.cond.padEnd(8)}${s.view.padEnd(34)}` + [s.open, s.tip, s.pinch, s.model].map((v) => v.toFixed(1).padStart(9)).join('') + s.lag.toFixed(0).padStart(16) + s.off.toFixed(1).padStart(10) + s.uneven.toFixed(2).padStart(10))].join('\n');
