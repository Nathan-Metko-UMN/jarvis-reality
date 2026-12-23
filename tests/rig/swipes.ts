/** Big swipes that turn pages: seen once, in the right direction, and the way back is not a swipe. */
import { wait } from './act';
import type { Act, App } from './app';
import type { Hand } from './person';
import type { Scenario } from './score';

/** An arm that swings from the elbow: far, quick, slightly curved, and the hand turns along. m: metres to the user's right. */
function* swing(app: App, h: Hand, m: number, up = 0, late = 0): Act {
  if (late) yield late;
  const r = app.rng, far = Math.hypot(m, up), dur = h.who.slow * r.between(0.26, 0.42) * (0.6 + far);
  h.rotate(0, 0, -Math.sign(m) * r.between(0, 0.45), dur, 0); h.nudge(m, up - Math.abs(m) * r.between(-0.08, 0.12), r.between(-0.03, 0.03), { dur }); yield dur;
}
/** Up from the lap, to the side the swipe starts from. */
function* ready(app: App, h: Hand, x: number, y = -0.02): Act {
  h.anchor('palm'); h.place((h.side === 'right' ? 1 : -1) * 0.2, -0.5); h.set('relaxed'); h.up = true;
  yield h.reach(x, y, h.goal[2]); h.hold(app.rng.chance(0.6) ? 'open' : 'relaxed'); yield app.rng.between(0.15, 0.6);
}
const verdict = (app: App, what: string, dir: number, n: number, from: number) => {
  const all = app.events.filter((e) => e.what === 'swipe'), good = all.filter((e) => e.kind === what && e.dir === dir), wrong = all.length - good.length;
  const other = app.events.filter((e) => ['grab', 'click', 'explode', 'style', 'remove'].includes(e.what)).length;
  const why = wrong ? (all[0].kind !== what ? 'took it for another swipe' : 'also went back') : good.length < n ? 'not seen' : good.length > n ? 'seen twice' : other ? 'did something else as well' : '';
  return { ok: !why, why, react: good.length ? good[0].t - from : undefined, unwanted: wrong + other + Math.max(0, good.length - n) };
};
const base = { mode: 'workspace', views: ['room', 'ar'], group: 'BIG SWIPES', swipes: true } as const;

const sideways = (id: string, label: string, mode: 'workspace' | 'music', times: number): Scenario => ({
  ...base, id, label, mode, ...(mode === 'music' ? { views: ['ar'] as const } : {}),
  async run(app) {
    const r = app.rng, h = r.chance(0.7) ? app.me.right : app.me.left, m = h.side === 'right' ? 1 : -1, dir = r.chance(0.5) ? 1 : -1; let t0 = 0;
    await app.run((function* () {
      const x = m * 0.1 - dir * 0.16; yield* ready(app, h, x);
      for (let k = 0; k < times; k++) {
        if (!k) t0 = app.t;
        yield* swing(app, h, dir * r.between(0.3, 0.46)); yield r.between(0.1, 0.4);
        // The way back is unhurried, but not slow.
        yield h.reach(x, -0.03, h.goal[2], { dur: h.who.slow * r.between(0.45, 0.8) }); yield r.between(0.15, 0.4);
      }
    })(), 0.5);
    return verdict(app, 'side', dir, times, t0);
  },
});

export const SWIPES: Scenario[] = [
  sideways('swipe-side', 'Swipe one open hand sideways', 'workspace', 1),
  sideways('swipe-music', 'The same in music', 'music', 1),
  sideways('swipe-twice', 'Swipe twice the same way', 'music', 2),
  {
    ...base, id: 'swipe-both', label: 'Swipe both hands sideways together',
    async run(app) {
      const { left, right } = app.me, r = app.rng, dir = r.chance(0.5) ? 1 : -1; let t0 = 0;
      const one = (h: Hand, x: number, late: number): Act => (function* () { yield* ready(app, h, x - dir * 0.1); yield Math.max(0, 1.9 - app.t); t0 = app.t; yield* swing(app, h, dir * r.between(0.22, 0.32), 0, late); yield 0.3; yield h.reach(x, -0.03, h.goal[2], { dur: 0.7 }); })();
      await app.runAll([one(left, -0.12, r.between(0, 0.06)), one(right, 0.12, r.between(0, 0.06))], 0.5);
      return verdict(app, 'both', dir, 1, t0);
    },
  },
  {
    ...base, id: 'swipe-up', label: 'Swipe one open hand up',
    async run(app) {
      const r = app.rng, h = r.chance(0.7) ? app.me.right : app.me.left, m = h.side === 'right' ? 1 : -1; let t0 = 0;
      await app.run((function* () { yield* ready(app, h, m * r.between(0.06, 0.16), -0.09); yield 0.2; t0 = app.t; yield* swing(app, h, m * r.between(-0.02, 0.04), r.between(0.2, 0.26)); yield 0.3; yield h.reach(m * 0.12, -0.05, h.goal[2], { dur: 0.6 }); })(), 0.5);
      return verdict(app, 'up', 0, 1, t0);
    },
  },
  {
    ...base, id: 'swipe-not', label: 'Hands come up and go down: no swipe',
    async run(app) {
      const { left, right } = app.me, r = app.rng;
      const one = (h: Hand): Act => (function* () { const m = h.side === 'right' ? 1 : -1; for (let k = 0; k < 3; k++) { yield* ready(app, h, m * r.between(0.05, 0.2), r.between(-0.08, 0.08)); yield r.between(0.2, 0.8); h.hold('relaxed'); yield h.reach(m * 0.22, -0.5, h.goal[2]); h.up = false; yield r.between(0.1, 0.5); } })();
      await app.runAll([one(left), one(right)], 0.3); await app.run(wait(0.1));
      const n = app.count('swipe'); return { ok: !n, why: 'took it for a swipe', unwanted: n };
    },
  },
];
