/** The controls at the edges of the window, used by hand. Errors in window pixels. */
import { letGo, point, raise } from './act';
import { type Act, type App, W } from './app';
import layout from './layout.json';
import type { Hand } from './person';
import type { Scenario } from './score';

const near = (app: App, x: number): Hand => (x < W * 0.42 ? app.me.left : x > W * 0.58 ? app.me.right : app.rng.chance(0.7) ? app.me.right : app.me.left);
type Spot = App['targets'][number];
/** when the fingers started to close, and when they touched */
interface Times { closed: number; start: number }
/** Bring the ring over the control, as the app teaches it, and pinch. */
function* press(app: App, h: Hand, t: Spot, times: Times): Act {
  yield* raise(app, h);
  yield* point(app, h, t.x + t.w * app.rng.between(0.3, 0.7), t.y + t.h * app.rng.between(0.3, 0.7), { what: 'cursor', good: 16 });
  yield app.rng.between(0.05, 0.3);
  times.start = app.t; const d = h.pinch(); times.closed = app.t + d * 0.8; yield d;
}
const touched = (app: App, name: string, from: number) => {
  const own = app.events.filter((e) => e.t >= from && ((e.what === 'click' && e.name === name) || (e.what.startsWith('loop') && name === `Loop ${(e.i as number) + 1}`)));
  const foreign = app.events.filter((e) => (e.what === 'click' && e.name !== name) || (e.what.startsWith('loop') && name !== `Loop ${(e.i as number) + 1}`));
  return { own, foreign };
};
const views = ['ar', 'room'] as const;

function pressing(id: string, label: string, group: (t: Spot) => boolean, mode: 'music' | 'workspace' = 'music'): Scenario {
  return {
    id, label, mode, views, group: 'BUTTONS',
    async run(app) {
      const t = app.rng.pick(app.targets.filter((x) => x.kind === 'button' && group(x))), h = near(app, t.x + t.w / 2), times = { closed: 0, start: 0 };
      await app.run((function* () { yield* press(app, h, t, times); yield app.rng.between(0.08, 0.25); yield* letGo(app, h); })(), 0.6);
      const { own, foreign } = touched(app, t.name, 0), n = own.length, early = n > 0 && own[0].t < times.start;
      return { ok: n === 1 && !foreign.length && !early, why: early ? 'pressed before the pinch' : foreign.length ? 'pressed the wrong one' : n ? 'pressed more than once' : 'no press', react: n && !early ? own[0].t - times.closed : undefined, unwanted: foreign.length + Math.max(0, n - 1) + (early ? 1 : 0) };
    },
  };
}
const loop = (app: App) => { const i = app.rng.pick([0, 1, 2, 3, 4, 5]); for (const l of app.loops) l.state = 'playing'; return { i, t: app.place(`Loop ${i + 1}`) }; };

export const BUTTONS: Scenario[] = [
  pressing('ui-dock', 'Press an instrument at the left edge', (t) => t.edge === 'left'),
  pressing('ui-top', 'Press a button in the top corners', (t) => t.edge === 'top'),
  pressing('ui-bottom', 'Press a button in the lower bar', (t) => t.edge === 'bottom'),
  // An older layout may lack these.
  ...(layout.workspace.some((t) => t.edge === 'right') ? [pressing('ui-tools', 'Press a tool at the right edge', (t) => t.edge === 'right', 'workspace')] : []),
  {
    id: 'loop-tap', label: 'Tap a loop: it falls silent', mode: 'music', views, group: 'BUTTONS',
    async run(app) {
      const { t } = loop(app), h = app.me.right, times = { closed: 0, start: 0 };
      await app.run((function* () { yield* press(app, h, t, times); yield app.rng.between(0.08, 0.3); times.closed = app.t; yield* letGo(app, h); })(), 0.8);
      const { own, foreign } = touched(app, t.name, 0), taps = own.filter((e) => e.what === 'loop tap').length, bad = own.filter((e) => e.what !== 'loop tap');
      const why = own.some((e) => e.t < times.start) ? 'worked before the pinch' : bad.some((e) => e.what === 'loop clear') ? 'cleared it' : bad.length ? 'changed the volume' : foreign.length ? 'pressed the wrong one' : !taps ? 'no tap' : taps > 1 ? 'tapped more than once' : '';
      return { ok: !why, why, react: taps ? own.find((e) => e.what === 'loop tap')!.t - times.closed : undefined, unwanted: bad.length ? 1 : foreign.length };
    },
  },
  {
    id: 'loop-hold', label: 'Hold a loop: it is cleared', mode: 'music', views, group: 'BUTTONS',
    async run(app) {
      const { t } = loop(app), h = app.me.right, times = { closed: 0, start: 0 };
      await app.run((function* () { yield* press(app, h, t, times); yield 1.6; yield* letGo(app, h); })(), 0.6);
      const { own, foreign } = touched(app, t.name, 0), clear = own.filter((e) => e.what === 'loop clear').length, why = own.some((e) => e.t < times.start) ? 'worked before the pinch' : foreign.length ? 'pressed the wrong one' : own.some((e) => e.what === 'loop volume') ? 'changed the volume' : !clear ? 'not cleared' : own.length > 1 ? 'cleared and tapped' : '';
      return { ok: !why, why, unwanted: foreign.length };
    },
  },
  {
    id: 'loop-drag', label: 'Drag a loop sideways: volume', mode: 'music', views, group: 'BUTTONS',
    async run(app) {
      const { i, t } = loop(app), h = app.me.right, times = { closed: 0, start: 0 };
      await app.run((function* () { yield* press(app, h, t, times); yield 0.1; const g = app.scale('right'); yield h.nudge(-app.rng.between(130, 220) * g[0], 0, 0) + 0.2; yield* letGo(app, h); })(), 0.6);
      const { own, foreign } = touched(app, t.name, 0), why = own.some((e) => e.t < times.start) ? 'worked before the pinch' : foreign.length ? 'pressed the wrong one' : own.some((e) => e.what === 'loop clear') ? 'cleared it' : own.some((e) => e.what === 'loop tap') ? 'tapped it' : !(app.loops[i].volume < 0.62) ? 'volume did not follow' : '';
      return { ok: !why, why, unwanted: foreign.length };
    },
  },
  {
    id: 'ui-pass', label: 'Move past the buttons: nothing happens', mode: 'music', views, group: 'BUTTONS',
    async run(app) {
      const h = app.rng.chance(0.5) ? app.me.left : app.me.right, x = (({ x, w }: Spot) => x + w / 2)(app.place(h.side === 'left' ? 'Voice' : 'Loop 4')), r = app.rng;
      await app.run((function* () { yield* raise(app, h); for (let k = 0; k < 3; k++) { const at = app.aim(h, x + r.between(-20, 60) * (x < 700 ? 1 : -1), r.between(220, 600), 'cursor'); yield h.reach(...at, { width: 0.06 }); if (r.chance(0.5)) h.hold(h.relaxed.map((c) => c + r.between(0, 0.35)), 0.3); yield h.nudge((x < 700 ? 1 : -1) * r.between(0.05, 0.14), r.between(-0.08, 0.08), 0); yield r.between(0, 0.4); h.hold('relaxed'); } })(), 0.3);
      const n = app.events.filter((e) => e.what === 'click' || e.what.startsWith('loop')).length;
      return { ok: !n, why: 'pressed something', unwanted: n };
    },
  },
];
