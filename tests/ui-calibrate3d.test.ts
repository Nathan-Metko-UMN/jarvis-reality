import { describe, expect, it } from 'vitest';
import { guardScale } from '../src/core/scaleLock';
import { createSettings, DEFAULT_SETTINGS } from '../src/core/settings';
import { SCREEN } from './rig/app';
import { follow } from './rig/head';
import { Rng } from './rig/rng';
import { CH, CW, face, FOV } from './rig/sensor';
import { effectiveEye } from '../src/core/projection';
import { DEPTH_LEAN, DepthMove, fovFor, HeadMove, judge, MOVE_LIMIT, STILL_FOR, Stillness, type Move, type Way } from '../src/ui/headTrial';

const DT = 1 / 60;
type Path = (t: number) => number;
/** A head that is asked to lean this way and that, seen `late` seconds later, `rate` times a second, with the jitter of a real face. */
function ask(way: Way, moves: Move[], person: { x: number; goal: number }, o: { sign?: number; late?: number; rate?: number; how?: (way: Way) => number }): Move {
  const { sign = 1, late = 0.08, rate = 30 } = o, m = new HeadMove(way, 0.3 * sign, moves.at(-1)?.seen ?? ''), from = person.x, to = 0.3 + (o.how?.(way) ?? (way === 'left' ? -0.9 : 0.9));
  // 0.4 s to understand, 0.7 s to move
  const x: Path = t => { const u = Math.min(1, Math.max(0, (t - 0.4) / 0.7)); return from + (to - from) * (1 - Math.cos(Math.PI * u)) / 2; };
  let r: Move | null = null, t = 0;
  for (; !r; t += DT) { const s = Math.floor((t - late) * rate) / rate; r = m.update(DT, { present: true, x: sign * (x(s) + 0.03 * Math.sin(s * 40)), y: 0, z: 6 }); }
  person.x = to; moves.push(r);
  return r;
}

describe('3D calibration', () => {
  it('waits until the head rests', () => {
    const s = new Stillness(); let t = 0;
    for (; t < 2; t += DT) expect(s.update(DT, { present: true, x: t * 0.8, y: 0, z: 6 })).toBeLessThan(1);
    for (t = 0; t < STILL_FOR + 0.1; t += DT) s.update(DT, { present: true, x: 1.6 + 0.05 * Math.sin(t * 3), y: 0.04, z: 6 });
    expect(s.update(DT, { present: true, x: 1.6, y: 0, z: 6 })).toBe(1);
    expect(s.update(DT, { present: false, x: 1.6, y: 0, z: 6 })).toBe(0);
  });
  for (const [name, o] of Object.entries({ 'a normal camera': {}, 'a slow computer': { late: 0.5, rate: 4 } })) {
    it(`tells left from right with ${name}`, () => {
      const moves: Move[] = [], me = { x: 0.3, goal: 0 };
      ask('left', moves, me, o); expect(judge(moves)).toBe('more');
      const r = ask('right', moves, me, o); expect(judge(moves)).toBe('straight'); expect(r.seconds).toBeLessThan(2.5);
    });
    it(`finds a mirrored picture with ${name}, after a third look`, () => {
      const moves: Move[] = [], me = { x: 0.3, goal: 0 }, m = { ...o, sign: -1 };
      ask('left', moves, me, m); ask('right', moves, me, m); expect(judge(moves)).toBe('again');
      ask('left', moves, me, m); expect(moves.map(x => x.seen)).toEqual(['right', 'left', 'right']); expect(judge(moves)).toBe('mirrored');
    });
  }
  it('changes nothing when unsure', () => {
    const still: Move[] = []; const r = ask('left', still, { x: 0.3, goal: 0 }, { how: () => 0 });
    expect(r.seen).toBe(''); expect(r.seconds).toBeLessThan(MOVE_LIMIT + 0.1); expect(judge(still)).toBe('unclear');
    // Went left, stayed there when asked to go right.
    const lazy: Move[] = [], me = { x: 0.3, goal: 0 }; ask('left', lazy, me, {}); ask('right', lazy, me, { how: () => -1.2 }); expect(judge(lazy)).toBe('unclear');
    // Mixed up left and right twice, then noticed.
    const mixed: Move[] = [], you = { x: 0.3, goal: 0 }, other = (w: Way) => (w === 'left' ? 0.9 : -0.9); ask('left', mixed, you, { how: other }); ask('right', mixed, you, { how: other }); expect(judge(mixed)).toBe('again');
    ask('left', mixed, you, {}); expect(judge(mixed)).toBe('unclear');
  });
  it('sees the head come closer and go back, from wherever it is', () => {
    const lean = (asked: 'near' | 'far', z: (t: number) => number) => { const m = new DepthMove(asked, z(0)); let t = 0; while (!m.result) { t += DT; const s = Math.floor(t * 12) / 12; m.update(DT, { present: true, x: 0, y: 0, z: z(s) + 0.06 * Math.sin(s * 50) }); } return m.result; };
    const go = (from: number, to: number) => (t: number) => from + (to - from) * Math.min(1, Math.max(0, (t - 0.5) / 1.2));
    expect(lean('near', go(6.4, 5.4)).seen).toBe(true); expect(lean('far', go(5.4, 6.4)).seen).toBe(true);
    // Asked to go back while still coming closer.
    expect(lean('far', t => (t < 0.5 ? 5.6 - t : 5.1 + Math.min(1.1, t - 0.5))).seen).toBe(true);
    expect(lean('near', () => 6).seen).toBe(false); expect(lean('near', go(6, 7.5)).seen).toBe(false); expect(lean('near', go(6, 6 - DEPTH_LEAN / 2)).seen).toBe(false);
  });
});

describe('real scale', () => {
  const end = (r: ReturnType<typeof follow>, i: 0 | 1 | 2) => { const a = r.out.slice(-60); return a.reduce((s, o) => s + o.eye[i], 0) / a.length; };
  // The rig's person sits 60 cm away; `eye` is relative to 60 cm.
  const back = (s: number): [number, number, number] => [0, 0, 0.2 * Math.min(1, s)];
  it('draws from where the eyes are, and in step with them', () => {
    expect(end(follow(back, 5, 30, 30, { settings: { scaleLocked: true } }), 2)).toBeCloseTo(2, 0);
    expect(end(follow(s => [0.1 * Math.min(1, s), 0, 0], 5, 30, 30, { settings: { scaleLocked: true } }), 0)).toBeCloseTo(1, 0);
  });
  it('corrects a wrongly guessed camera with one true distance', () => {
    for (const guess of [55, 90]) {
      const wrong = follow(() => [0, 0, 0], 5, 30, 30, { settings: { scaleLocked: true, cameraFov: guess } }), shown = end(wrong, 2) + 6;
      expect(Math.abs(shown - 6)).toBeGreaterThan(1);
      const fov = fovFor(guess, shown, 6); expect(Math.abs(fov - FOV)).toBeLessThan(3);
      const right = follow(back, 5, 30, 30, { settings: { scaleLocked: true, cameraFov: fov } }); expect(Math.abs(end(right, 2) - 2)).toBeLessThan(0.25);
    }
  });
  it('changes camera angle and centring while running without a jump, and keeps the distance when centred again', () => {
    const { core } = follow(back, 5, 30, 30, { settings: { scaleLocked: false } }), { eye } = core.head.state;
    let now = 7500, z = eye.z, most = 0; const run = (n: number) => { for (let i = 0; i < n; i++) { now += 1000 / 60; core.head.update(1 / 60, now); most = Math.max(most, Math.abs(eye.z - z)); z = eye.z; } };
    const set = (o: object) => core.configure({ ...DEFAULT_SETTINGS, cameraFov: FOV, ...o }, SCREEN); set({ centred: true }); run(10); set({ centred: true, cameraFov: FOV - 12 }); run(15); expect(most).toBeLessThan(0.25);
    const before = core.head.reading.absolute.z; core.head.recenter(); expect(core.head.reading.absolute.z).toBe(before);
  });
  it('leaves the drawn eye as it is at a strength of 1', () => {
    const e = effectiveEye({ x: 1, y: -0.5, z: 4.4 }, 1); expect([e.x, e.y, e.z]).toEqual([1, -0.5, 4.4]);
  });
  it('follows when the screen size or the mirroring is corrected', () => {
    const { core } = follow(() => [0.05, 0, 0], 4, 30, 30), { eye } = core.head.state, base = { ...DEFAULT_SETTINGS, cameraFov: FOV }; core.head.recenter();
    let now = 6500; const rng = new Rng(3);
    const sit = () => { for (let i = 0; i < 90; i++) { now += 1000 / 60; if (i % 2 === 0) core.pushFace(face(0.05, 0.12, 0.6, rng, 0), CW, CH, now); core.update(1 / 60, now); } };
    const y = SCREEN.cameraY! + 1.2, k = 1.8; sit(); expect(Math.hypot(eye.x - 0.5, eye.y - y)).toBeLessThan(0.1);
    core.configure(base, { ...SCREEN, width: SCREEN.width * k, height: SCREEN.height * k, cameraY: SCREEN.cameraY! * k }); sit(); expect(Math.hypot(eye.x - 0.5, eye.y - SCREEN.cameraY! * k - 1.2)).toBeLessThan(0.15);
    core.configure({ ...base, cameraMirrored: true }, SCREEN); sit(); expect(Math.hypot(eye.x + 0.5, eye.y - y)).toBeLessThan(0.15);
    core.configure({ ...base, centred: true }, SCREEN); core.head.recenter(); sit(); expect(Math.hypot(eye.x, eye.y)).toBeLessThan(0.1);
  });
  it('belongs to one camera', () => {
    const s = createSettings(null), said: string[] = []; let id = ''; const check = guardScale(s, () => id, t => said.push(t));
    id = 'a'; s.set({ scaleLocked: true, cameraFov: 58 }); expect(s.value.scaleCamera).toBe('a'); check(); expect(s.value.scaleLocked).toBe(true);
    s.set({ cameraId: 'a' }); check(); expect(said).toEqual([]);
    id = ''; check(); id = 'b'; check(); expect(s.value).toMatchObject({ scaleLocked: false, scaleCamera: '', cameraFov: 70 }); expect(said).toHaveLength(1);
    id = ''; s.set({ scaleLocked: true }); id = 'b'; check(); expect(s.value).toMatchObject({ scaleLocked: true, scaleCamera: 'b' });
  });
});
