import { describe, expect, it } from 'vitest';
import { snapMidi } from '../src/core/scales';
import { FIST, H, OPEN, POINT, Player, type Pose, RELAX, W, metres } from './music-hands';

const mid = H * 0.45, ramp = (t: number, from: number, sec: number) => Math.min(1, Math.max(0, (t - from) / sec));
const midi = (hz: number) => 69 + 12 * Math.log2(hz / 440);
/** curls for a number of fingers */
const fingers = (n: number, up = 0.18, down = 0.65) => [n > 4 ? 0.05 : 0.75, ...[1, 2, 3, 4].map(k => (n >= k ? up : down))];
/** pinches at a point from `at` seconds on, and lets go after `off` */
const pinchAt = (x: number, y: number, at: number, off = 99, aim = 1) => (t: number): Pose => ({ x, y, at: 'pinch', aim, curl: OPEN, pinch: 1, amount: Math.min(ramp(t, at, 0.2), 1 - ramp(t, off, 0.2)) });

// 30 results per second is a good laptop, 12 a struggling one
describe.each([30, 12])('synthetic hands, %i camera results per second', fps => {
  it('chords: bent fingers hold a chord without flicker, and changing plays nothing in between', async () => {
    const p = new Player('chords', fps), shape = () => p.inside.all.chords.latch[1].shape; p.sigma = 2.5; await p.run(0.2, null, null);
    let from = 1; await p.run(1, null, { x: 990, y: mid, curl: fingers(1) }); expect(shape()).toBe(1);
    for (const to of [4, 2, 5, 3, 1, 5, 2]) {
      const a = fingers(from), b = fingers(to), seen = new Set<number>(), off = a.map(() => p.random() * 0.4); p.each = () => { seen.add(shape()); };
      await p.run(1.5, null, t => ({ x: 990, y: mid, curl: a.map((v, i) => v + (b[i] - v) * ramp(t / 0.4, off[i], 0.6)) })); expect([...seen]).toEqual([from, to]); from = to;
    }
  });
  it('a slow open-hand strum plays every string once, in order; so does a finger at any speed', async () => {
    for (const [curl, speed] of [[OPEN, 0.25], [OPEN, 0.8], [POINT, 0.2], [POINT, 1.5]] as const) {
      const p = new Player('strings', fps); await p.run(0.6, null, null); await p.run(0.4, null, { x: 1010, y: 60, at: 'index', curl: [...curl] }); p.audio.calls.length = 0;
      await p.run(560 / metres(speed) + 0.4, null, t => ({ x: 1010, y: 60 + Math.min(560, metres(speed) * t), at: 'index', curl: [...curl] }));
      expect(p.args('pluck').map(a => Math.round(midi((a[0] as { freq: number }).freq)))).toEqual([64, 60, 57]);
    }
  });
  it('an end can be taken with open fingers, and a string stays where it was let go', async () => {
    for (const seed of [1, 2, 3]) { // the ring of the open hand is on it, and that is where the fingers come together
      const p = new Player('strings', fps, seed); await p.run(1, null, null); const s = p.strings()[3], { x, y } = s.b, name = s.label;
      await p.run(1.3, null, pinchAt(x, y, 0.8)); expect(s.held[1]).toBe(1); expect(s.label).toBe(name);
    }
    const q = new Player('strings', fps); await q.run(0.6, null, null); q.music.clearStrings(); await q.run(0.4, null, null); let held = 0;
    const hand = (side: number) => (t: number): Pose => ({ ...pinchAt(0, 0, 0.2, 2.4)(t), x: W / 2 + side * (90 + 370 * ramp(t, 0.7, 1)), y: 300 });
    q.each = () => { const n = q.strings()[0]; if (n && n.held[0] >= 0 && q.time < 3.3) held = n.a.x; }; await q.run(3.2, hand(-1), hand(1));
    expect(q.strings().length).toBe(1); expect(Math.abs(q.strings()[0].a.x - held)).toBeLessThan(6);
  });
  it('a fist held on a string removes it after a second; a pinch on its trace brings it back', async () => {
    const p = new Player('strings', fps); await p.run(1, null, null); const s = p.strings()[3], x = (s.a.x + s.b.x) / 2, y = (s.a.y + s.b.y) / 2, fist = (t: number): Pose => ({ x, y, curl: OPEN.map((o, i) => o + (FIST[i] - o) * ramp(t, 0.3, 0.15)) });
    await p.run(0.95, null, fist); await p.run(0.6, null, null); expect(p.strings().length).toBe(5);
    await p.run(2, null, fist); expect(p.strings().length).toBe(4); expect(s.gone).toBe(true); p.audio.calls.length = 0;
    await p.run(0.6, null, null); await p.run(1.4, null, pinchAt(x, y, 0.6, 1.1)); expect(p.strings().length).toBe(5); expect(s.gone).toBe(false);
    await p.run(1, null, null); await p.run(2, null, fist); await p.run(6, null, null); expect(p.inside.strings.strings.length).toBe(4);
  });
  it('lowering the hand leaves the groove as it was chosen', async () => {
    for (const speed of [0.2, 0.7]) {
      const p = new Player('beat', fps), y = H * 0.35; await p.run(0.2, null, null); await p.run(2.5, { x: 450, y, curl: OPEN }, null); expect(p.audio.drums.playing).toBe(true); const was = p.audio.calls.filter(c => c.name === 'generate').at(-1)!.args[0];
      await p.run(4, t => ({ x: 450, y: y + metres(speed) * t, curl: OPEN }), null); expect(p.audio.drums.playing).toBe(true); expect(p.args('generate').at(-1)![0]).toBe(was);
    }
  });
  it('drumming with pauses does not start the groove dial', async () => {
    const p = new Player('beat', fps); await p.run(8, t => ({ x: 450, y: mid, curl: OPEN, pinch: 1, amount: (t + 0.7) % 1 < 0.25 ? 1 : 0 }), null);
    expect(p.audio.count('hit')).toBeGreaterThan(5); expect(p.audio.count('generate')).toBe(0);
  });
  it('arms raised out of the picture build up, and dropping them drops', async () => {
    const p = new Player('harmonics', fps), top = -H * 0.5; let built = false; p.each = () => { built ||= p.inside.arms.building; };
    const hand = (x: number) => (t: number): Pose => ({ x, curl: RELAX, y: t < 4 ? Math.max(top, H * 0.6 - metres(0.6) * Math.max(0, t - 0.6)) : Math.min(H * 0.9, top + metres(1.6) * (t - 4)) });
    await p.run(5.2, hand(450), hand(990)); expect(built).toBe(true); expect(p.audio.count('drop')).toBe(1);
  });
  it('raised hands that rest near the top, or are lowered, build nothing up', async () => {
    for (const end of [H * 0.25, H * 1.3]) { // rest, then out of sight at once; or down and out at the bottom
      const p = new Player('harmonics', fps); let built = false; p.each = () => { built ||= p.inside.arms.building; };
      const hand = (x: number) => (t: number): Pose | null => (t > 3.2 ? null : { x, curl: RELAX, y: t < 1.8 ? Math.max(H * 0.25, H * 0.7 - metres(0.5) * Math.max(0, t - 0.5)) : H * 0.25 + (end - H * 0.25) * ramp(t, 1.8, 1) });
      await p.run(5, hand(450), hand(990)); expect(built).toBe(false);
    }
  });
  it('sculpt: resting hands change nothing; pulling does; a clap makes it flat again', async () => {
    const p = new Player('sculpt', fps), db = () => Math.max(...[...p.audio.bandGains].map(Math.abs)); await p.run(2, { x: 450, y: H * 0.78, curl: OPEN }, { x: 990, y: H * 0.78, curl: OPEN }); expect(db()).toBe(0);
    await p.run(1.8, null, t => ({ ...pinchAt(900, 560 - 150 * ramp(t, 0.8, 0.5), 0.4, 1.4)(t) })); expect(db()).toBeGreaterThan(4);
    const clap = (s: number) => (t: number): Pose | null => (t > 0.75 && t < 1 ? null : { x: W / 2 + s * Math.max(60, 330 - metres(1.6) * Math.max(0, t - 0.6)), y: mid, curl: OPEN, yaw: s * 0.6 });
    await p.run(1.3, clap(-1), clap(1)); expect(db()).toBeLessThan(0.5);
  });
  it('voice: a hand that sinks out of the picture does not pull the pitch down', async () => {
    const p = new Player('voice', fps), low: number[] = []; await p.run(0.8, null, { x: 990, y: H * 0.5, curl: OPEN }); p.each = () => { low.push(p.audio.last.voice?.pitch ?? 0); };
    await p.run(3, null, t => ({ x: 990, y: H * 0.5 + metres(0.35) * t, curl: OPEN })); expect(Math.min(...low)).toBe(0);
  });
  it('the switch sign works with a trembling hand; a pointing hand with a loose little finger is not the sign', async () => {
    const p = new Player('strings', fps); await p.run(0.4, null, null); await p.run(2.6, null, { x: 990, y: mid, curl: [0.7, 0.05, 0.9, 0.9, 0.12] }); expect(p.music.instrument).toBe('chords');
    const q = new Player('strings', fps); await q.run(0.4, null, null); await q.run(6, null, t => ({ x: 990, y: mid + 120 * Math.sin(t * 1.5), at: 'index', curl: [0.8, 0.05, 0.85, 0.75, 0.38] })); expect(q.music.instrument).toBe('strings');
  });
  it('strings keep the clean note they showed when they are let go', async () => {
    const p = new Player('strings', fps); await p.run(0.6, null, null); p.music.clearStrings(); await p.run(0.3, null, null);
    const hand = (side: number) => (t: number): Pose => ({ ...pinchAt(0, 0, 0.2, 2.2)(t), x: W / 2 + side * (90 + 270 * ramp(t, 0.7, 1)), y: 300 });
    let shown = ''; p.each = () => { const s = p.strings()[0]; if (s && s.held[0] >= 0 && p.time < 2.9) shown = s.label; }; await p.run(3, hand(-1), hand(1));
    const s = p.strings()[0]; expect(s.label).toBe(shown); expect(s.midi).toBe(snapMidi(s.midi, p.settings.key, p.settings.scale));
  });
});
