/** The short version of `node scripts/gestures.mjs`, for every test run. The limits are far below what is normal: when one
 *  of them breaks, a gesture has become unusable, not merely a little worse. */
import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../../src/core/settings';
import { MoveWriter, readLog, writeLog } from '../../src/diag/format';
import { App, openWorkspace } from './app';
import { raise } from './act';
import { BUTTONS } from './buttons';
import { carried, directions } from './directions';
import { follow, headScore } from './head';
import { MUSIC } from './music';
import { PEOPLE } from './person';
import { judge } from './replayLog';
import { runJob, type Scenario } from './score';
import { CONDITIONS } from './sensor';
import { smooth } from './smooth';
import { SWIPES } from './swipes';
import { WORKSPACE } from './workspace';

const ALL: Scenario[] = [...WORKSPACE, ...SWIPES, ...BUTTONS, ...MUSIC], IDEAL = CONDITIONS.findIndex((c) => c.ideal);
const share = async (id: string, cond: number, n: number, view: 'room' | 'ar' = ALL.find((s) => s.id === id)!.views[0]) => {
  const r = await runJob(ALL.find((s) => s.id === id)!, { id, view, cond, from: 0, to: n });
  expect(r.crashes, `${id} crashed`).toEqual([]);
  return r.ok / r.n;
};

describe('directions', () => {
  it('everything the camera sees moves and turns the right way in both views', async () => {
    expect((await directions()).filter((w) => !w.ok).map((w) => `${w.view}: ${w.what}`)).toEqual([]);
  });
  it('a held model follows the right way in both views', async () => {
    await openWorkspace();
    expect((await carried()).filter((w) => !w.ok).map((w) => `${w.view}: ${w.what}`)).toEqual([]);
  });
});

describe('gestures', () => {
  // With perfect tracking the rules themselves must work.
  it.each([['grab-pinch', 0.8], ['grab-fist', 0.8], ['release', 0.8], ['turn-roll', 0.8], ['two-hand-release', 0.7], ['ui-bottom', 0.7], ['string-pluck', 0.7], ['string-create', 0.7], ['chord-2', 0.8], ['stretch', 0.7]] as const)('%s works with a perfect camera', async (id, least) => {
    expect(await share(id, IDEAL, 8)).toBeGreaterThanOrEqual(least);
  }, 20000);
  // 30 results a second, with the mistakes a real model makes.
  it.each([['hover', 0.6], ['grab-pinch', 0.4], ['grab-fist', 0.6], ['string-strum', 0.5], ['ui-pass', 0.7]] as const)('%s survives a real camera', async (id, least) => {
    expect(await share(id, 0, 12)).toBeGreaterThanOrEqual(least);
  }, 20000);
  // A picture that shows half as much or half as much again, a dark room: the same gestures.
  it.each([['narrow', 'grab-pinch', 0.6], ['narrow', 'throw', 0.25], ['wide', 'depth', 0.7], ['wide', 'ui-tools', 0.7], ['wide', 'throw', 0.6], ['dim', 'swipe-side', 0.6], ['dim', 'ui-top', 0.6]] as const)('through a %s camera %s still works', async (camera, id, least) => {
    expect(await share(id, CONDITIONS.findIndex((c) => c.name === camera), 12, 'ar')).toBeGreaterThanOrEqual(least);
  }, 20000);
  it('a hand held still stays still on the screen, also in the dark', async () => {
    const [room, ar] = await smooth(['dim'], 6);
    for (const s of [room, ar]) { expect(s.open).toBeLessThan(13); expect(s.pinch).toBeLessThan(24); expect(s.model).toBeLessThan(8); expect(s.lag).toBeLessThan(190); }
  }, 20000);
});

describe('head', () => {
  // [face results per second, ms from picture to result, most ms late]
  it.each([[30, 30, 60], [15, 60, 100], [8, 120, 150]])('at %i results a second the picture follows in time, and rests when the head does', (rate, delay, most) => {
    const s = headScore(rate, delay);
    expect(Math.max(s.slow.late, s.quick.late)).toBeLessThan(most);
    expect(s.slow.gain).toBeGreaterThan(0.9); expect(s.quick.gain).toBeLessThan(1.25);
    expect(s.over).toBeLessThan(12); expect(s.rest).toBeLessThan(0.5); expect(s.strength).toBe(1);
  }, 20000);
  // What people do most: tiny movements while looking around, and leaning in. Both once came 80 to 150 ms late.
  it('follows small movements and leaning in as closely as big ones', () => {
    const lag = (path: (s: number) => [number, number, number], axis: 0 | 2) => {
      const { out } = follow(path, 14, 30, 30, { noise: 0.5 }), o = out.filter(p => p.t > 4); let best = { late: 0, off: Infinity };
      for (let k = -6; k <= 12; k++) { let off = 0; for (let i = 20; i < o.length - 20; i++) off += (o[i].eye[axis] - o[i - k].true[axis]) ** 2; if (off < best.off) best = { late: (k * 1000) / 60, off }; }
      const span = (f: (p: typeof o[number]) => number) => Math.max(...o.map(f)) - Math.min(...o.map(f));
      return { late: best.late, size: span(p => p.eye[axis]) / span(p => p.true[axis]) };
    };
    const small = lag(s => [0.01 * Math.sin(2 * Math.PI * 0.3 * s), 0, 0], 0), lean = lag(s => [0, 0, -0.1 * Math.sin(2 * Math.PI * 0.25 * s)], 2);
    for (const m of [small, lean]) { expect(Math.abs(m.late)).toBeLessThan(55); expect(m.size).toBeGreaterThan(0.85); expect(m.size).toBeLessThan(1.15); }
  }, 20000);
  it('a picture that would come too late is not moved at all', () => { const s = headScore(4.7, 210); expect(s.strength).toBe(0); expect(s.quick.gain).toBeLessThan(0.05); }, 20000);
  it('headFlip reverses sideways only', () => {
    const end = (headFlip: boolean) => follow((s) => [0.05 * Math.min(1, s), 0.03 * Math.min(1, s), 0.05 * Math.min(1, s)], 3, 30, 30, { noise: 0, settings: { headFlip } }).out.at(-1)!.eye, a = end(false), b = end(true);
    expect(a[0]).toBeGreaterThan(0.4); expect(a[1]).toBeGreaterThan(0.2); expect(a[2]).toBeGreaterThan(0.3);
    expect(b[0]).toBeCloseTo(-a[0], 3); expect(b[1]).toBeCloseTo(a[1], 3); expect(b[2]).toBeCloseTo(a[2], 3);
  });
});

it('a saved log can be replayed as a test', async () => {
  const app = new App({ mode: 'music', view: 'room', cond: CONDITIONS[IDEAL], who: PEOPLE[1], seed: 3 }), w = new MoveWriter(1 << 18), now = () => performance.now(), h = app.me.right;
  const push = app.core.pushHands.bind(app.core); app.core.pushHands = (hands, width, height, ts, at) => { w.record({ type: 'hands', ts, ms: 9, width, height, hands: [...hands] }, at); push(hands, width, height, ts, at); };
  app.watch.push(() => w.picture(now(), false, { x: 0, y: 0, z: 6 }));
  let start = 0; await app.run((function* () { yield* raise(app, h); start = now(); yield h.pinch() + 1.6; })());
  const tasks = [{ id: 'pinch-hold', prompt: 'Pinch and hold', start, end: now(), result: 'missed' as const }];
  app.end();
  const { cameraAngles: _, ...plain } = DEFAULT_SETTINGS;
  const text = await writeLog(['x'], { settings: plain, screen: { display: '2880x1800', ratio: 2, window: '1440x820' } }, { columns: [], seconds: [], events: [], tasks }, [w.bytes()]);
  const r = judge(await readLog(text), 'x');
  expect(r.tasks).toHaveLength(1); expect(r.tasks[0].now).toBe(true); expect(r.tasks[0].pinches).toBe(1); expect(r.rate).toBeGreaterThan(40);
});
