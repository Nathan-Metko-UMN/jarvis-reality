import { describe, expect, it } from 'vitest';
import type { HandState, ScreenInfo, Side } from '../src/core/types';
import { snapMidi } from '../src/core/scales';
import { SHAPES, chordsOf, harmonyInterval } from '../src/music/harmony';
import * as M from '../src/music/mapping';
import { ArmFxMachine, ClapDetector, CrossingWatch, GrooveHold, HandInput, LOSS_HOLD, PinchSpeed, ShapeLatch, Stepper, SwitchGesture, TimeHold, handShape } from '../src/music/machines';

const S: ScreenInfo = { width: 3.32, height: 1.87, pxWidth: 1920, pxHeight: 1080 }, DT = 1 / 60;

/** Minimal hand at a stage position. */
function hand(side: Side, over: Partial<Omit<HandState, 'pinch'>> & { sx?: number; sy?: number; down?: boolean } = {}): HandState {
  const { sx = 0, sy = 0, down = false, ...rest } = over, p = M.fromStage(sx, sy, -2.5, S, { x: 0, y: 0, z: 0 });
  const pinch = (d: boolean) => ({ strength: d ? 1 : 0, down: d, pressed: false, released: false, heldFor: 0 });
  return {
    side, present: true, appeared: false, vanished: false, seen: { at: -1, x: 0, y: 0, distance: 0.5, scale: 6 }, confidence: 1, points: Array.from({ length: 21 }, () => ({ ...p })), palm: { ...p }, velocity: { x: 0, y: 0, z: 0 },
    pinchPoint: { ...p }, cursor: { x: 0, y: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, roll: 0, curl: [0, 0, 0, 0, 0], extended: [true, true, true, true, true], tap: [0, 0, 0, 0, 0],
    spread: 0, openness: 1, pinch: [pinch(down), pinch(false), pinch(false), pinch(false)], gesture: 'open', gestureHeld: 0, ...rest,
  };
}

describe('mapping', () => {
  it('stage coordinates ignore depth and round-trip', () => {
    const o = { x: 0, y: 0 };
    for (const z of [-6, -2.5, 1]) { M.toStage(M.fromStage(0.4, -0.7, z, S, { x: 0, y: 0, z: 0 }), S, o); expect(o.x).toBeCloseTo(0.4, 6); expect(o.y).toBeCloseTo(-0.7, 6); }
  });
  it('stretching covers three octaves, rises monotonically', () => {
    expect(M.stretchMidi(0, 9)).toBe(45); expect(M.stretchMidi(1, 9)).toBe(81);
    for (let d = 0.08; d < 0.77; d += 0.05) { expect(M.stretchMidi(d + 0.01, 0)).toBeGreaterThan(M.stretchMidi(d, 0)); }
  });
  it('string length: about E2 for a full span, E5 for a short one, and it only falls', () => {
    expect(M.lengthMidi(0.8)).toBeCloseTo(40); expect(M.lengthMidi(0.1)).toBeCloseTo(76); expect(M.lengthMidi(0.5)).toBeLessThan(M.lengthMidi(0.4));
  });
  it('a roughly level string is not bent, a steep one bends up to two semitones either way', () => {
    expect(M.tiltBend(0.25)).toBeCloseTo(0); expect(M.tiltBend(-0.25)).toBeCloseTo(0);
    expect(M.tiltBend(1.3)).toBeCloseTo(2); expect(M.tiltBend(-1.3)).toBeCloseTo(-2);
  });
  it('partial stretch has a detent at exactly 1 and reaches 0.6 and 1.6', () => {
    expect(M.partialStretch(M.DETENT_DISTANCE)).toBe(1); expect(M.partialStretch(M.DETENT_DISTANCE + 0.05)).toBe(1); expect(M.partialStretch(M.DETENT_DISTANCE - 0.05)).toBe(1);
    expect(M.partialStretch(0)).toBeCloseTo(0.6); expect(M.partialStretch(0.9)).toBeCloseTo(1.6);
    let last = 0; for (let d = 0; d < 0.9; d += 0.01) { const v = M.partialStretch(d); expect(v).toBeGreaterThanOrEqual(last); last = v; }
  });
  it('ten fingers map to ten different partials, low to high from left to right', () => {
    expect([4, 3, 2, 1, 0].map(f => M.partialSlot(false, f)).concat([0, 1, 2, 3, 4].map(f => M.partialSlot(true, f)))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
  it('time slows monotonically when pulled and freezes, for any grab distance', () => {
    for (const d0 of [0.1, 0.25, 0.45, 0.7]) {
      expect(M.timeSpeed(d0, d0)).toBe(1);
      let last = 9; for (let d = 0.03; d < 1; d += 0.01) { const v = M.timeSpeed(d, d0); expect(v).toBeLessThanOrEqual(last + 1e-9); expect(v).toBeGreaterThanOrEqual(0); last = v; }
      expect(M.timeSpeed(M.freezeDistance(d0), d0)).toBe(0);
      expect(M.freezeDistance(d0)).toBeLessThan(0.86);
      expect(M.timeSpeed(0.03, d0)).toBeGreaterThan(1.5);
    }
  });
  it('time pitch is zero around the grab height and lands on the scale', () => {
    expect(M.timePitch(0.05, 9, 'minorPentatonic', 1)).toBe(0);
    const up = M.timePitch(0.6, 9, 'minorPentatonic', 1); expect(up).toBeGreaterThan(5); expect(snapMidi(69 + up, 9, 'minorPentatonic')).toBe(69 + up);
    expect(M.timePitch(5, 0, 'major', 1)).toBeLessThanOrEqual(24);
  });
  it('EQ axis and pull weights', () => {
    M.EQ_CENTRES.forEach((hz, i) => { expect(M.axisBand(M.freqAxis(hz))).toBeCloseTo(i, 6); });
    expect(M.pullWeight(3, 3)).toBe(1); expect(M.pullWeight(4, 3)).toBeLessThan(0.5); expect(M.pullWeight(4, 3)).toBeGreaterThan(0.2); expect(M.pullWeight(6, 3)).toBeLessThan(0.001);
    expect(M.shiftHz(0.05, 0.1)).toBeCloseTo(0); expect(M.shiftHz(1, 0)).toBeCloseTo(900); expect(M.shiftHz(-1, 0)).toBeCloseTo(-900);
  });
  it('arm lift ignores bent arms at playing height', () => { expect(M.armLift(0.9, 0.35)).toBe(0); expect(M.armLift(0.9, 0.95)).toBeCloseTo(0.9); expect(M.armLift(-0.6, 0.2)).toBe(-0.6); });
});

describe('pushing toward the screen', () => {
  it('is louder in both views, though the mirrored picture has its depth the other way round', () => {
    for (const [view, dir] of [['room', -1], ['ar', 1]] as const) {
      const near = M.pushAmount(-2.5 + dir * 2, view), rest = M.pushAmount(-2.5, view), back = M.pushAmount(-2.5 - dir * 2, view);
      expect(near).toBeGreaterThan(0.9); expect(back).toBeLessThan(0.1); expect(rest).toBeGreaterThan(0.45); expect(rest).toBeLessThan(0.7);
    }
  });
});

describe('HandInput', () => {
  const run = (h: HandInput, raw: HandState, sec: number, cap = false) => { let start = 0, end = 0; for (let t = 0; t < sec; t += DT) { h.update(raw, cap, DT, S); if (h.gripStart) start++; if (h.gripEnd) end++; } return { start, end }; };
  it('grabs and releases with single edges', () => {
    const h = new HandInput('right');
    run(h, hand('right'), 0.2);
    expect(run(h, hand('right', { down: true }), 0.3)).toEqual({ start: 1, end: 0 });
    expect(run(h, hand('right'), 0.2)).toEqual({ start: 0, end: 1 });
  });
  it('holds the grip and its values through a short tracking loss', () => {
    const h = new HandInput('right');
    run(h, hand('right'), 0.1); run(h, hand('right', { down: true, sx: 0.5 }), 0.3);
    expect(run(h, hand('right', { present: false, sx: 0.5 }), LOSS_HOLD * 0.7).end).toBe(0);
    expect(h.grip).toBe(true); expect(h.state).toBe('held'); expect(h.px).toBeCloseTo(0.5);
    h.update(hand('right', { down: true, sx: 0.2 }), false, DT, S);
    expect(h.px).toBeGreaterThan(0.35); // eases back instead of jumping
    expect(run(h, hand('right', { down: true, sx: 0.2 }), 0.5)).toEqual({ start: 0, end: 0 });
    expect(h.px).toBeCloseTo(0.2);
  });
  it('tolerates a pinch that is recognised a few frames after the hand is', () => {
    const h = new HandInput('right');
    run(h, hand('right'), 0.1); run(h, hand('right', { down: true }), 0.2); run(h, hand('right', { present: false }), 0.2);
    expect(run(h, hand('right'), 0.05).end).toBe(0);
    expect(run(h, hand('right', { down: true }), 0.4)).toEqual({ start: 0, end: 0 });
  });
  it('lets go after a long loss', () => {
    const h = new HandInput('left');
    run(h, hand('left'), 0.1); run(h, hand('left', { down: true }), 0.2);
    expect(run(h, hand('left', { present: false }), LOSS_HOLD + 0.1).end).toBe(1); expect(h.usable).toBe(false);
  });
  it('freezes while captured and never starts a grip there', () => {
    const h = new HandInput('left');
    run(h, hand('left', { sx: -0.3 }), 0.2);
    expect(run(h, hand('left', { sx: 0.6, down: true }), 3, true)).toEqual({ start: 0, end: 0 });
    expect(h.x).toBeCloseTo(-0.3); expect(h.usable).toBe(true);
    // still pinching when it leaves the control: not a new grab
    expect(run(h, hand('left', { sx: 0.6, down: true }), 0.3).start).toBe(0);
  });
});

describe('arm FX', () => {
  const run = (m: ArmFxMachine, sec: number, f: (t: number) => [number | null, number | null], busy = false, spread = 0) => { const ev: string[] = []; for (let t = 0; t < sec; t += DT) { const [l, r] = f(t), e = m.update(DT, l, r, spread, busy); if (e !== 'none') ev.push(e); } return ev; };
  it('raise, build, fast fall = drop', () => {
    const m = new ArmFxMachine();
    expect(run(m, 4, () => [0.9, 0.85])).toEqual(['build']); expect(m.build).toBeGreaterThan(0.4);
    expect(run(m, 0.5, t => { const v = 0.9 - t * 5; return [v, v]; })).toEqual(['drop']); expect(m.state).toBe('idle');
  });
  it('slow lowering cancels without a drop', () => { const m = new ArmFxMachine(); run(m, 3, () => [0.9, 0.9]); expect(run(m, 3, t => [0.9 - t * 0.3, 0.9 - t * 0.3])).toEqual(['cancel']); });
  it('hands leaving through the top keep building, and dropping back in still drops', () => {
    const m = new ArmFxMachine(); run(m, 1.5, () => [0.9, 0.9]); expect(run(m, 2, () => [null, null])).toEqual([]); expect(run(m, 0.1, () => [-0.2, -0.3])).toEqual(['drop']);
  });
  it('gives up when the arms never come back', () => { const m = new ArmFxMachine(); run(m, 1.5, () => [0.9, 0.9]); expect(run(m, 6, () => [null, null])).toEqual(['cancel']); });
  it('no false positives: one arm, quick waves, gripping hands, ten minutes of lively playing', () => {
    const m = new ArmFxMachine();
    expect(run(m, 3, () => [0.95, 0.1])).toEqual([]); expect(run(m, 3, () => [0.95, null])).toEqual([]);
    expect(run(m, 6, t => { const v = 0.4 + 0.5 * Math.sin(t * 6); return [v, v]; })).toEqual([]);
    expect(run(m, 5, () => [0.95, 0.95], true)).toEqual([]);
    let s = 7; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647; let a = 0, b = 0;
    expect(run(m, 600, () => { a += (rnd() * 1.6 - 0.8 - a) * 0.1; b += (rnd() * 1.6 - 0.8 - b) * 0.1; return [M.handLift(a), M.handLift(b)]; })).toEqual([]);
  });
  it('wide needs a moment and idle hands', () => { const m = new ArmFxMachine(); run(m, 0.2, () => [0, 0], false, 1); expect(m.wide).toBe(0); run(m, 2, () => [0, 0], false, 1); expect(m.wide).toBeGreaterThan(0.9); const n = new ArmFxMachine(); run(n, 2, () => [0, 0], true, 1); expect(n.wide).toBe(0); });
});

describe('chords and voice', () => {
  it('names chords of the key and keeps harmonies in the scale', () => {
    const c = chordsOf(9, 'minor'); expect(c.length).toBe(SHAPES); expect(c[0].name).toBe('A minor'); expect(new Set(c.map(x => x.short)).size).toBe(SHAPES);
    for (const x of c.slice(0, 5)) for (const n of [...x.low, ...x.high, ...x.carrier]) expect([9, 11, 0, 2, 4, 5, 7]).toContain(n % 12);
    for (const sung of [57, 59, 60, 62, 64, 65, 67]) for (let i = 0; i < 3; i++) expect([9, 11, 0, 2, 4, 5, 7]).toContain((sung + harmonyInterval(sung, i, 9, 'minor')) % 12);
  });
  it('finger shapes', () => {
    const f = (s: string) => handShape([...s].map(c => c === '1') as HandState['extended']);
    expect(['00000', '01000', '01100', '01110', '01111', '11111'].map(f)).toEqual([0, 1, 2, 3, 4, 5]); expect(new Set(['01001', '00001'].map(f)).size).toBe(2);
  });
  const fingers = (n: number, up = 0.1, down = 0.85) => [0.8, ...[1, 2, 3, 4].map(k => (n >= k ? up : down))];
  it('a shape counts once the fingers have arrived, and nothing on the way does', () => {
    const l = new ShapeLatch(), run = (n: number, s: number) => { for (let i = 0; i < n; i++) l.update(DT, fingers(s), false); return l.shape; };
    expect(run(2, 2)).toBe(0); expect(run(4, 2)).toBe(2); expect(run(2, 4)).toBe(2); expect(run(2, 2)).toBe(2); expect(run(2, 4)).toBe(2); expect(run(8, 4)).toBe(4);
    for (const [from, to] of [[1, 4], [4, 1], [4, 2], [1, 3]]) for (const sec of [0.15, 0.3, 0.6]) { // one finger after the other
      const m = new ShapeLatch(), seen = new Set<number>(), a = fingers(from), b = fingers(to); for (let t = 0; t < 0.3; t += DT) m.update(DT, a, false);
      for (let t = 0; t < sec + 0.3; t += DT) { m.update(DT, a.map((v, i) => v + (b[i] - v) * Math.min(1, Math.max(0, (t / sec - i * 0.1) / 0.6))), false); seen.add(m.shape); }
      expect([...seen]).toEqual([from, to]);
    }
  });
  it('shapes work with bent and loosely folded fingers, and trembling ones do not flicker', () => {
    for (const [up, down] of [[0.1, 0.9], [0.25, 0.6], [0.05, 0.5]]) for (let n = 1; n <= 4; n++) {
      const l = new ShapeLatch(); let changes = 0; for (let i = 0; i < 600; i++) if (l.update(DT, fingers(n, up, down).map((v, k) => v + 0.05 * Math.sin(i * 0.7 + k * 2)), false)) changes++;
      expect([l.shape, changes]).toEqual([n, 1]);
    }
    const l = new ShapeLatch(); for (let i = 0; i < 60; i++) l.update(DT, [0.3, 0.6, 0.62, 0.6, 0.65], false); expect(l.shape).toBe(0); // a resting hand is no chord
  });
  it('steps do not chatter on an edge', () => {
    const s = new Stepper(M.PITCH_EDGES, 3); let n = 0; for (let i = 0; i < 200; i++) { const was = s.step; if (s.update(0.4 + 0.03 * Math.sin(i)) !== was) n++; } expect(n).toBeLessThanOrEqual(1);
    s.update(0); expect(M.PITCH_STEPS[s.step]).toBe(0); s.update(1); expect(M.PITCH_STEPS[s.step]).toBe(12);
  });
  it('crossing test: beside the string, along it, and a string that moves over a still finger', () => {
    const a = { x: 0, y: 0 }, b = { x: 100, y: 0 }, t = (p0: [number, number], p1: [number, number], a0 = a, b0 = b) => { const w = new CrossingWatch(), p = { x: p0[0], y: p0[1] }; w.test(0, a0, b0, a0, b0, p, p, 4); return w.test(0, a0, b0, a, b, p, { x: p1[0], y: p1[1] }, 4); };
    expect(t([50, -300], [50, 300])).toBe(true); expect(t([150, -300], [150, 300])).toBe(false); expect(t([10, 20], [90, 20])).toBe(false); expect(t([50, 10], [50, 10], { x: 0, y: 40 }, { x: 100, y: 40 })).toBe(true);
    const w = new CrossingWatch(), p = { x: 25, y: -10 }; w.test(0, a, b, a, b, p, p, 4); w.test(0, a, b, a, b, p, { x: 25, y: 30 }, 4); expect(w.u).toBeCloseTo(0.25); expect(w.t).toBeCloseTo(0.25, 1);
  });
});

describe('other machines', () => {
  it('instrument sign: held = one switch, flicker tolerated, re-arms', () => {
    const dir = { rock: 1, phone: -1 } as Record<string, 1 | -1>, g = new SwitchGesture(), run = (sec: number, f: (i: number) => string, speed = 0, ok = true) => { let n = 0; for (let i = 0; i * DT < sec; i++) n += Math.abs(g.update(DT, dir[f(i)] ?? 0, 0.5 + i * DT * speed + 0.002 * Math.sin(i * 0.9), 0.3, ok)); return n; };
    expect(run(0.7, () => 'rock')).toBe(0); expect(run(0.5, () => 'none')).toBe(0);
    expect(run(2, i => (i % 12 === 5 ? 'none' : 'rock'))).toBe(1);
    run(0.5, () => 'open'); expect(run(2, () => 'phone')).toBe(1); expect(g.dir).toBe(-1);
    run(0.5, () => 'open'); expect(run(2, () => 'rock', 0.1)).toBe(0); expect(run(2, () => 'rock', 0, false)).toBe(0);
  });
  it('clap: fast meeting, also when occluded; slow closing is not a clap', () => {
    const run = (speed: number, vanishAt: number) => { const c = new ClapDetector(); let n = 0; for (let d = 0.6, i = 0; i < 200; i++) { d = Math.max(0.08, d - speed * DT); if (c.update(DT, d > vanishAt, d)) n++; } return n; };
    expect(run(2.5, 0)).toBe(1); expect(run(2.5, 0.2)).toBe(1); expect(run(0.4, 0)).toBe(0); expect(run(0.4, 0.2)).toBe(0);
  });
  it('groove dial engages on a still open hand only, follows height, changes style once per roll', () => {
    const g = new GrooveHold(), run = (sec: number, ok: boolean, sp: number, y: number, r = 0) => { let n = 0; for (let t = 0; t < sec; t += DT) if (g.update(DT, ok, sp, y, r, 4)) n++; return n; };
    expect(run(1, true, 5, 0)).toBe(0); expect(run(0.3, true, 0.2, 0)).toBe(0);
    expect(run(0.5, true, 0.2, 0.2)).toBe(1); expect(g.active).toBe(true);
    expect(run(1, true, 0.2, 0.21)).toBe(0); expect(run(0.5, true, 0.2, 0.7)).toBe(1); expect(g.density).toBe(1);
    expect(run(1, true, 0.2, 0.7, -0.7)).toBe(1); expect(g.style).toBe(1);
    run(0.3, false, 0, 0); expect(g.active).toBe(false);
  });
  it('pinch speed gives louder hits for faster pinches', () => {
    const v = (frames: number) => { const p = new PinchSpeed(); for (let i = 0; i <= frames; i++) p.update(DT, i / frames); return M.pinchVelocity(p.rate); };
    expect(v(3)).toBeGreaterThan(v(12)); expect(v(60)).toBeGreaterThanOrEqual(0.45); expect(v(2)).toBeLessThanOrEqual(1);
  });
  it('time ribbon keeps its parameters continuous when the second hand joins or leaves', () => {
    const l = new HandInput('left'), r = new HandInput('right'), h = new TimeHold(), rest = [{ x: -0.6, y: 0 }, { x: 0.6, y: 0 }];
    const fist = (side: Side, sx: number, sy = 0) => hand(side, { sx, sy, openness: 0, gesture: 'fist', extended: [false, false, false, false, false] });
    const step = (a: HandState | null, b: HandState | null) => { l.update(a ?? hand('left', { present: false }), false, DT, S); r.update(b ?? hand('right', { present: false }), false, DT, S); return h.update(DT, l, r, rest, S); };
    const ev: string[] = []; for (let i = 0; i < 20; i++) ev.push(step(null, fist('right', 0.3)));
    expect(ev.filter(e => e !== 'none')).toEqual(['grab']); expect(h.dist / h.ref).toBeCloseTo(1);
    for (let i = 0; i < 30; i++) step(null, fist('right', 0.6, 0.3));
    const ratio = h.dist / h.ref, dy = h.dy, dx = h.dx; expect(ratio).toBeGreaterThan(1.2);
    step(hand('left', { sx: -0.1, sy: -0.4 }), fist('right', 0.6, 0.3));
    expect(h.dist / h.ref).toBeCloseTo(ratio, 5); expect(h.dy).toBeCloseTo(dy, 5); expect(h.dx).toBeCloseTo(dx, 5);
    const out: string[] = []; for (let i = 0; i < 40; i++) out.push(step(hand('left', { sx: -0.1 }), hand('right', { sx: 0.6 })));
    expect(out.filter(e => e !== 'none')).toEqual(['release']); expect(h.active).toBe(false);
  });
});
