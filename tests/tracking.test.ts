import { afterEach, describe, expect, it, vi } from 'vitest';
import { Quaternion, Vector3 } from 'three';
import { coverSize, effectiveEye, HAND_Z_NEUTRAL, imageToScreen, NEUTRAL_EYE, projectToScreen, unprojectFrom, unprojectNeutral } from '../src/core/projection';
import { createSettings, DEFAULT_SETTINGS, screenInfo } from '../src/core/settings';
import { fromStage, setSeat, toStage } from '../src/music/mapping';
import { cameraEffects, maybeInLid, openCamera } from '../src/tracking/camera';
import type { GestureName, ScreenInfo, Side, TrackingFrame } from '../src/core/types';
import { createSimTracker, type HandPose } from '../src/tracking';
import type { SimTracker } from '../src/tracking/simTracker';
import { TrackingCore } from '../src/tracking/core';
import { Reach } from '../src/tracking/reach';
import { Glide, OneEuro, OutlierGate } from '../src/tracking/filters';
import { createFeatures, dist, measure } from '../src/tracking/handGeometry';
import { eulerQuat, synthesizeHand } from '../src/tracking/handModel';
import { HandAssigner, type Detection } from '../src/tracking/identity';
import type { RawFace, RawHand, RawPose } from '../src/tracking/protocol';
import { FACE_POINTS } from '../src/tracking/protocol';
import { packRaw, replay, unpackRaw } from '../src/tracking/replay';
import fixtures from './tracking-fixtures.json';

const screen: ScreenInfo = { width: 3.32, height: 1.87, pxWidth: 1920, pxHeight: 1080 };
const SIDES: Side[] = ['left', 'right'];
const palm = { x: 0.6, y: 0.2, z: -2.5 };
const DT = 1 / 60;
// Small deterministic noise source.
const rng = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 - 0.5; };

function sim() {
  const t = createSimTracker();
  t.configure(DEFAULT_SETTINGS, screen);
  void t.start();
  let now = 1000;
  const step = (n = 1, each?: (f: TrackingFrame) => void) => { for (let i = 0; i < n; i++) { t.update(DT, (now += DT * 1000)); each?.(t.frame); } };
  return { t, step, hand: (s: Side) => t.frame.hands[s] };
}

const GESTURES: [GestureName, Partial<HandPose>][] = [
  ['open', { curl: [0, 0, 0, 0, 0], spread: 0.8 }], ['open', { curl: [0.1, 0.2, 0.15, 0.2, 0.2], spread: 0.2 }],
  ['fist', { curl: [1, 1, 1, 1, 1] }], ['fist', { curl: [0.9, 0.85, 0.9, 0.9, 0.85] }],
  ['point', { curl: [1, 0, 1, 1, 1] }], ['peace', { curl: [1, 0, 0, 1, 1] }], ['three', { curl: [1, 0, 0, 0, 1] }],
  ['four', { curl: [1, 0, 0, 0, 0] }], ['rock', { curl: [1, 0, 1, 1, 0] }], ['phone', { curl: [0, 1, 1, 1, 0] }],
  ['gun', { curl: [0, 0, 1, 1, 1] }],
  ['pinch', { pinch: 1 }], ['pinch', { pinch: 2 }], ['pinch', { pinch: 3 }], ['pinch', { pinch: 4 }],
  ['pinch', { pinch: 1, curl: [0, 0, 0.8, 0.8, 0.8] }],
];

describe('gestures', () => {
  it('recognises every gesture on both hands under many rotations', () => {
    const wrong: string[] = [];
    for (const side of SIDES) for (const [name, pose] of GESTURES)
      for (const roll of [-2.6, -1.4, -0.5, 0, 0.7, 1.6, 3]) for (const yaw of [-1.2, 0, 0.9, 2.8]) for (const pitch of [-1.3, 0, 0.8]) {
        const s = sim();
        s.t.setHand(side, { palm, roll, yaw, pitch, ...pose });
        s.step(6);
        if (s.hand(side).gesture !== name) wrong.push(`${side} ${name} r${roll} y${yaw} p${pitch} -> ${s.hand(side).gesture}`);
      }
    expect(wrong).toEqual([]);
  });
  it('tells thumbs up from thumbs down', () => {
    for (const side of SIDES) {
      const s = sim(), m = side === 'right' ? 1 : -1;
      s.t.setHand(side, { palm, curl: [0, 1, 1, 1, 1], roll: -0.8 * m });
      s.step(6); expect(s.hand(side).gesture).toBe('thumbsUp');
      s.t.setHand(side, { palm, curl: [0, 1, 1, 1, 1], roll: Math.PI - 0.8 * m });
      s.step(6); expect(s.hand(side).gesture).toBe('thumbsDown');
    }
  });
  it('holds a gesture against single odd frames', () => {
    const s = sim();
    s.t.setHand('right', { palm, curl: [1, 0, 0, 1, 1] }); s.step(8);
    s.t.setHand('right', { palm, curl: [1, 1, 1, 1, 1] }); s.step(1);
    s.t.setHand('right', { palm, curl: [1, 0, 0, 1, 1] });
    s.step(6, (f) => expect(f.hands.right.gesture).toBe('peace'));
    expect(s.hand('right').gestureHeld).toBeGreaterThan(0.15);
  });
  it('reports curl, spread, openness, roll and rotation', () => {
    for (const side of SIDES) {
      const s = sim();
      for (const c of [0, 0.25, 0.5, 0.75, 1]) {
        s.t.setHand(side, { palm, curl: [0, c, c, c, c], roll: 1, yaw: 0.4 }); s.step(3);
        for (const f of [1, 2, 3, 4]) expect(Math.abs(s.hand(side).curl[f] - c)).toBeLessThan(0.14);
      }
      s.t.setHand(side, { palm, spread: 0 }); s.step(3); const tight = s.hand(side).spread;
      s.t.setHand(side, { palm, spread: 1 }); s.step(3); const wide = s.hand(side).spread;
      expect(tight).toBeLessThan(0.1); expect(wide).toBeGreaterThan(0.9);
      expect(s.hand(side).openness).toBeGreaterThan(0.95);
      for (const roll of [-2.5, -1, 0, 1, 2.5]) {
        s.t.setHand(side, { palm, roll }); s.step(3);
        expect(Math.abs(s.hand(side).roll - roll)).toBeLessThan(0.05);
      }
      const q = eulerQuat(0.4, -0.7, 0.9);
      s.t.setHand(side, { palm, pitch: 0.4, yaw: -0.7, roll: 0.9 }); s.step(3);
      const r = s.hand(side).rotation;
      expect(Math.abs(q.x * r.x + q.y * r.y + q.z * r.z + q.w * r.w)).toBeGreaterThan(0.997);
    }
  });
});

describe('real model output', () => {
  const expected = fixtures.hands as { name: string; side: Side; gesture: GestureName; world: number[]; up?: boolean }[];
  for (const h of expected) it(`${h.name}: ${h.gesture}`, () => {
    const core = new TrackingCore(true);
    const w = Float64Array.from(h.world, (v, i) => (i % 3 === 2 ? v * 8 : -v * 8));
    for (let i = 0; i < 6; i++) { core.pushWorldHand(h.side, w, i * 33); core.update(0.033, i * 33); }
    expect(core.frame.hands[h.side].gesture).toBe(h.gesture);
    expect(core.frame.hands[h.side].pinch.some((p) => p.down)).toBe(false);
  });
});

describe('pinch', () => {
  it('presses and releases once, for exactly one update, only the pinched finger', () => {
    for (const side of SIDES) for (const k of [1, 2, 3, 4] as const) {
      const s = sim(); const log: string[] = [];
      const run = (n: number) => s.step(n, (f) => f.hands[side].pinch.forEach((p, i) => { if (p.pressed) log.push(`+${i + 1}`); if (p.released) log.push(`-${i + 1}`); }));
      s.t.setHand(side, { palm }); run(5);
      s.t.setHand(side, { palm, pinch: k }); run(20);
      expect(s.hand(side).pinch[k - 1].down).toBe(true);
      expect(s.hand(side).pinch[k - 1].heldFor).toBeGreaterThan(0.25);
      expect(s.hand(side).pinch[k - 1].strength).toBeGreaterThan(0.9);
      s.t.setHand(side, { palm }); run(10);
      expect(log).toEqual([`+${k}`, `-${k}`]);
    }
  });
  it('a closing fist never pinches', () => {
    for (const side of SIDES) {
      const s = sim();
      for (let c = 0; c <= 1.0001; c += 0.05) {
        s.t.setHand(side, { palm, curl: [c, c, c, c, c] });
        s.step(2, (f) => expect(f.hands[side].pinch.some((p) => p.down)).toBe(false));
      }
      expect(s.hand(side).gesture).toBe('fist');
    }
  });
  it('survives landmark noise without chatter, on both sides of the threshold', () => {
    const noise = rng(7), core = new TrackingCore(true), out = new Float64Array(63);
    let edges = 0, now = 0;
    const run = (pose: HandPose, amount: number, frames: number) => {
      for (let i = 0; i < frames; i++) {
        synthesizeHand('right', pose, out, amount);
        for (let j = 0; j < 63; j++) out[j] += noise() * 0.07;
        if (i % 9 === 4) out[4 * 3] -= 0.35; // thumb tip glitch
        core.pushWorldHand('right', out, (now += 33)); core.update(0.033, now);
        for (const p of core.frame.hands.right.pinch) if (p.pressed || p.released) edges++;
      }
    };
    run({ palm }, 1, 40); expect(edges).toBe(0);
    run({ palm, pinch: 1 }, 1, 120); expect(edges).toBe(1);
    run({ palm }, 1, 60); expect(edges).toBe(2);
  });
  it('has hysteresis: a slightly opened pinch stays down, the same opening does not press', () => {
    const at = (amount: number, core: TrackingCore, n: number, t0: number) => {
      const out = new Float64Array(63);
      for (let i = 0; i < n; i++) { core.pushWorldHand('right', synthesizeHand('right', { palm, pinch: 1 }, out, amount), t0 + i * 33); core.update(0.033, t0 + i * 33); }
      return core.frame.hands.right.pinch[0].down;
    };
    const f = createFeatures(), out = new Float64Array(63);
    const between = [...Array(100).keys()].map((i) => i / 100).find((a) => { const d = measure(synthesizeHand('right', { palm, pinch: 1 }, out, a), 'right', f).pinch[0]; return d < 0.46 && d > 0.38; })!;
    expect(between).toBeGreaterThan(0);
    const a = new TrackingCore(true);
    expect(at(1, a, 5, 0)).toBe(true); expect(at(between, a, 10, 200)).toBe(true);
    expect(at(between, new TrackingCore(true), 10, 0)).toBe(false);
  });
});

describe('edges', () => {
  it('appears and vanishes once; a lost hand releases its pinch after the grace period', () => {
    const s = sim(); let appeared = 0, vanished = 0, released = 0, goneAt = 0, n = 0;
    const watch = (f: TrackingFrame) => { const h = f.hands.left; n++; if (h.appeared) appeared++; if (h.vanished) { vanished++; goneAt = n; } if (h.pinch[0].released) released++; };
    s.t.setHand('left', { palm, pinch: 1 }); s.step(20, watch);
    expect([appeared, vanished, released]).toEqual([1, 0, 0]);
    s.t.setHand('left', null); n = 0; s.step(30, watch);
    expect([appeared, vanished, released]).toEqual([1, 1, 1]);
    // Something may hang on a pinching hand, so it is missed later than an empty one.
    expect(goneAt * DT).toBeGreaterThan(0.38); expect(goneAt * DT).toBeLessThan(0.48);
    expect(s.hand('left').present).toBe(false);
    s.t.setHand('right', { palm }); s.step(5); s.t.setHand('right', null); n = 0;
    s.step(30, (f) => { n++; if (f.hands.right.vanished) goneAt = n; });
    expect(goneAt * DT).toBeGreaterThan(0.14); expect(goneAt * DT).toBeLessThan(0.26);
    s.t.setHand('left', { palm }); s.step(3, watch); expect(appeared).toBe(2);
  });
  it('a dropout shorter than the grace keeps the hand and its pinch', () => {
    const s = sim(); s.t.setHand('right', { palm, pinch: 2 }); s.step(10);
    s.t.setHand('right', null); s.step(7, (f) => expect(f.hands.right.pinch[1].down).toBe(true));
    s.t.setHand('right', { palm, pinch: 2 });
    s.step(10, (f) => { const h = f.hands.right; expect(h.present && h.pinch[1].down && !h.appeared && !h.pinch[1].pressed && !h.pinch[1].released).toBe(true); });
  });
  it('several renders per camera frame see each edge once; several camera frames per render lose none', () => {
    const core = new TrackingCore(true), out = new Float64Array(63); let pressed = 0, released = 0, now = 0;
    const count = () => { core.update(0.008, now); const p = core.frame.hands.right.pinch[0]; if (p.pressed) pressed++; if (p.released) released++; expect(p.pressed && p.released).toBe(false); };
    const cam = (pinch: 0 | 1) => core.pushWorldHand('right', synthesizeHand('right', { palm, pinch }, out), (now += 33));
    cam(0); count(); cam(1); for (let i = 0; i < 4; i++) count();
    expect([pressed, released]).toEqual([1, 0]);
    cam(0); cam(0); cam(0); for (let i = 0; i < 4; i++) count();
    expect([pressed, released]).toEqual([1, 1]);
    cam(1); cam(0); cam(0); cam(0); for (let i = 0; i < 4; i++) count();
    expect([pressed, released]).toEqual([2, 2]);
  });
});

describe('taps', () => {
  const tapRun = (finger: number, depth: number, frames: number, fps = 60) => {
    const core = new TrackingCore(true), out = new Float64Array(63), hits: [number, number][] = []; let now = 0;
    const at = (c: number) => {
      const curl = [0.1, 0.1, 0.1, 0.1, 0.1]; curl[finger] += c;
      core.pushWorldHand('right', synthesizeHand('right', { palm, curl }, out), (now += 1000 / fps));
      core.update(1 / fps, now); core.frame.hands.right.tap.forEach((v, i) => { if (v) hits.push([i, v]); });
    };
    for (let i = 0; i < 15; i++) at(0);
    for (let i = 1; i <= frames; i++) at((depth * i) / frames);
    for (let i = frames - 1; i >= 0; i--) at((depth * i) / frames);
    for (let i = 0; i < 15; i++) at(0);
    return hits;
  };
  it('fires once per strike of the right finger at 30 and 60 fps, faster is louder', () => {
    for (const fps of [30, 60]) for (const f of [0, 1, 2, 3, 4]) {
      const hits = tapRun(f, 0.5, fps / 15, fps);
      expect(hits.map((h) => h[0]), `finger ${f} at ${fps}`).toEqual([f]);
    }
    expect(tapRun(1, 0.5, 3)[0][1]).toBeGreaterThan(tapRun(1, 0.4, 7)[0][1]);
  });
  it('ignores slow bending and a closing fist', () => {
    expect(tapRun(1, 0.6, 50)).toEqual([]);
    const s = sim(); let taps = 0;
    const count = (f: TrackingFrame) => { taps += f.hands.right.tap.filter((v) => v > 0).length; };
    s.t.setHand('right', { palm }); s.step(10, count);
    for (let i = 1; i <= 6; i++) { const c = i / 6; s.t.setHand('right', { palm, curl: [c, c, c, c, c] }); s.step(1, count); }
    s.step(20, count);
    expect(taps).toBe(0);
  });
});

describe('filters', () => {
  it('One Euro removes jitter at rest and follows fast motion closely', () => {
    const f = new OneEuro(1, 1, 1, 1), n = rng(3); let worst = 0;
    for (let i = 0; i < 200; i++) { const v = f.step([n() * 0.04], 1 / 30)[0]; if (i > 60) worst = Math.max(worst, Math.abs(v)); }
    expect(worst).toBeLessThan(0.012);
    let lag = 0; f.reset();
    for (let i = 0; i < 40; i++) lag = i * 0.4 - f.step([i * 0.4], 1 / 30)[0];
    expect(lag / 12).toBeLessThan(0.05); // seconds at 12 units/s
  });
  it('OutlierGate drops one wild sample but believes a real jump', () => {
    const g = new OutlierGate(1, 1); const dt = 0.033;
    expect(g.accept([0], dt)).toBe(true); expect(g.accept([0.1], dt)).toBe(true);
    expect(g.accept([5], dt)).toBe(false); expect(g.accept([0.2], dt)).toBe(true);
    expect(g.accept([5], dt)).toBe(false); expect(g.accept([5.1], dt)).toBe(true); expect(g.accept([5.2], dt)).toBe(true);
  });
  it('OutlierGate never blocks steady fast motion', () => {
    const g = new OutlierGate(1, 1); let v = 0, x = 0, ok = 0;
    for (let i = 0; i < 20; i++) { v = Math.min(60, v + 12); x += v * 0.033; if (g.accept([x], 0.033)) ok++; }
    expect(ok).toBe(20);
  });
  it('Glide keeps moving between samples at any rate, follows closely and barely swings past a stop', () => {
    for (const every of [4, 8, 12]) {
      // A reaching arm: speeds up, slows down, stands.
      const g = new Glide(1), dt = 1 / 120, T = every * dt, D = 0.6; let prev = 0, peak = 0, still = 0, late = 0;
      const pos = (t: number) => { const u = Math.min(1, t / D); return 3 * u ** 3 * (10 - 15 * u + 6 * u * u); };
      g.push([0], T);
      for (let i = 0; i < 150; i++) {
        const t = i * dt; if (i % every === 0) g.push([pos(t)], T);
        const x = g.step(dt)[0];
        if (t > 0.15 && t < 0.45) { if (x - prev < 0.004) still++; late = Math.max(late, pos(t) - x); }
        peak = Math.max(peak, x); prev = x;
      }
      expect(still, `standing at ${every}`).toBeLessThan(every > 8 ? 4 : 2);
      expect(late / 9.4, `seconds behind at ${every}`).toBeLessThan(0.8 * T); // 9.4 units/s is the top speed
      expect(peak - 3).toBeLessThan(0.06); expect(Math.abs(prev - 3)).toBeLessThan(0.004);
    }
  });
});

/** Projects a synthetic hand through a pinhole camera, exactly as the models would report it. */
function camHand(side: Side, pose: HandPose, dist: number, at: { u: number; v: number }, label: Side = side, W = 1280, H = 720, closed = 0): RawHand {
  const w = synthesizeHand(side, { ...pose, palm: { x: 0, y: 0, z: 0 }, ...(closed ? { pinch: 1 as const } : {}) }, new Float64Array(63), closed || 1);
  const image = new Float32Array(63), world = new Float32Array(63), f = W / 2 / Math.tan((70 * Math.PI) / 360), k = 0.09 / 0.75;
  for (let i = 0; i < 21; i++) {
    const x = -w[i * 3] * k, y = -w[i * 3 + 1] * k, z = w[i * 3 + 2] * k;
    world.set([x * 0.9, y * 0.9, z * 0.9], i * 3); // the real model's metric hand comes out about this much small
    const X = x + ((at.u - 0.5) * W * dist) / f, Y = y + ((at.v - 0.5) * H * dist) / f, Z = z + dist;
    image.set([0.5 + (f * X) / Z / W, 0.5 + (f * Y) / Z / H, (z * f) / dist / W], i * 3);
  }
  return { image, world, label, score: 0.95 };
}
const feed = (core: TrackingCore, hands: (i: number) => RawHand[], n: number, t0 = 0) => {
  for (let i = 0; i < n; i++) { const t = t0 + i * 33; core.pushHands(hands(i), 1280, 720, t, t + 30); core.update(0.0165, t + 30); core.update(0.0165, t + 46); }
};

describe('camera mapping', () => {
  it('mirrors, keeps hand proportions, and measures depth at any hand rotation', () => {
    const f = new TrackingCore(false); // neutral pose
    feed(f, () => [camHand('right', {} as HandPose, 0.475, { u: 0.35, v: 0.5 })], 30);
    const h = f.frame.hands.right;
    expect(h.present).toBe(true); expect(h.palm.x).toBeGreaterThan(0.3); // raw image left = user's right
    expect(Math.abs(h.palm.z - HAND_Z_NEUTRAL)).toBeLessThan(0.15);
    const flat = h.points.flatMap((p) => [p.x, p.y, p.z]);
    expect(dist(flat, 0, 12)).toBeGreaterThan(1.2); expect(dist(flat, 0, 12)).toBeLessThan(1.8);
    expect(h.points[12].y).toBeGreaterThan(h.points[0].y); expect(h.points[4].x).toBeLessThan(h.palm.x); // upright, thumb inward
    expect(Math.abs(h.roll)).toBeLessThan(0.1);
    for (const pose of [{ yaw: 1.4 }, { pitch: 1.2 }, { pitch: -1.2, roll: 1 }, { curl: [1, 1, 1, 1, 1] }, { yaw: 1.2, curl: [1, 1, 1, 1, 1] }])
      for (const d of [0.3, 0.475, 0.6]) {
        const core = new TrackingCore(false);
        feed(core, () => [camHand('left', {} as HandPose, 0.475, { u: 0.6, v: 0.5 })], 120); // where it usually is
        feed(core, () => [camHand('left', pose as HandPose, d, { u: 0.6, v: 0.5 })], 10, 4000);
        expect(Math.abs(core.frame.hands.left.palm.z - (HAND_Z_NEUTRAL + (d * 10 - 4.75) * 1.8)), JSON.stringify(pose) + d).toBeLessThan(0.5);
      }
  });
  it('pushing the hand toward the screen moves it deeper into the room', () => {
    const near = new TrackingCore(false), far = new TrackingCore(false);
    for (const c of [near, far]) feed(c, () => [camHand('right', {} as HandPose, 0.475, { u: 0.4, v: 0.5 })], 120);
    feed(near, () => [camHand('right', {} as HandPose, 0.35, { u: 0.4, v: 0.5 })], 20, 4000);
    feed(far, () => [camHand('right', {} as HandPose, 0.6, { u: 0.4, v: 0.5 })], 20, 4000);
    expect(near.frame.hands.right.palm.z).toBeLessThan(far.frame.hands.right.palm.z - 3);
  });
  it('the pinch cursor covers the whole screen from the comfortable central region, at any depth', () => {
    for (const d of [0.38, 0.475, 0.55]) {
      const at = (u: number, v: number) => { const c = new TrackingCore(false); feed(c, () => [camHand('right', { pinch: 1 } as HandPose, d, { u, v })], 25); return c.frame.hands.right.cursor; };
      expect(at(0.86, 0.5).x).toBeLessThan(0.05); expect(at(0.14, 0.5).x).toBeGreaterThan(0.9);
      expect(at(0.5, 0.22).y).toBeLessThan(0.05); expect(at(0.5, 0.87).y).toBeGreaterThan(0.95);
      const c = at(0.5, 0.54); expect(Math.abs(c.x - 0.5)).toBeLessThan(0.12); expect(Math.abs(c.y - 0.5)).toBeLessThan(0.12);
    }
  });
  it('the same movement goes equally far whatever the lens, and so does the camera view as far as it can', () => {
    const go = (fov: number, view: 'room' | 'ar') => {
      const c = new TrackingCore(false), f = 0.5 / Math.tan((fov * Math.PI) / 360), scr = { ...screen }; c.view = view; c.configure(DEFAULT_SETTINGS, scr);
      // through another lens the hand looks smaller or bigger, and is taken to be further away or nearer
      const seen = 0.475 * (0.5 / Math.tan((70 * Math.PI) / 360) / f), at = (m: number) => () => [camHand('right', {} as HandPose, seen, { u: 0.5 - (m * f) / 0.475, v: 0.5 })];
      feed(c, at(0), 40); const a = c.frame.hands.right.palm.x; feed(c, at(0.1), 40, 2000); return { way: c.frame.hands.right.palm.x - a, zoom: scr.zoom!, scale: c.frame.hands.right.seen.scale };
    };
    // Only a camera that shows less than the usual movement makes it smaller, so that the hand stays in the picture.
    const wide = go(90, 'room').way, wider = go(108, 'room').way, narrow = go(56, 'room').way; expect(wider / wide).toBeGreaterThan(0.95); expect(wider / wide).toBeLessThan(1.05); expect(narrow / wide).toBeGreaterThan(1.3);
    const ar = go(70, 'ar'), arWide = go(92, 'ar'); expect(ar.zoom).toBe(1); expect(arWide.zoom).toBeGreaterThan(1.2); expect(arWide.scale / ar.scale).toBeGreaterThan(0.8); expect(arWide.scale / ar.scale).toBeLessThan(1.2);
  });
  it('reach scales the travel', () => {
    const run = (reach: number) => { const c = new TrackingCore(false); c.configure({ ...DEFAULT_SETTINGS, reach }, screen); feed(c, () => [camHand('right', {} as HandPose, 0.475, { u: 0.35, v: 0.54 })], 20); return c.frame.hands.right.palm.x; };
    expect(run(1.5) / run(1)).toBeCloseTo(1.5, 1);
  });
  it('a jittery still hand holds still, a moving hand is smooth', () => {
    const n = rng(11), c = new TrackingCore(false), xs: number[] = [], zs: number[] = [];
    for (let i = 0; i < 120; i++) {
      const h = camHand('right', {} as HandPose, 0.475 + n() * 0.012, { u: 0.4 + n() * 0.003, v: 0.5 + n() * 0.003 });
      c.pushHands([h], 1280, 720, i * 33, i * 33 + 30); c.update(0.033, i * 33 + 30);
      if (i > 60) { xs.push(c.frame.hands.right.palm.x); zs.push(c.frame.hands.right.palm.z); }
    }
    const range = (a: number[]) => Math.max(...a) - Math.min(...a);
    expect(range(xs)).toBeLessThan(0.02); expect(range(zs)).toBeLessThan(0.1);
  });
  it('AR view puts every point exactly on its place in the cover-fitted picture', () => {
    for (const side of SIDES) for (const scr of [screen, { width: 3.2, height: 2.4, pxWidth: 1600, pxHeight: 1200 }]) {
      const c = new TrackingCore(false); c.view = 'ar'; c.configure(DEFAULT_SETTINGS, scr); c.head.state.eye.x = 2; // head parallax must not matter
      const h = camHand(side, { yaw: 0.6, roll: 0.5, curl: [0, 0.3, 0.6, 0, 0] } as HandPose, 0.4, { u: 0.3, v: 0.6 }), cover = coverSize(1280, 720, scr);
      feed(c, () => [h], 40);
      const s = c.frame.hands[side];
      s.points.forEach((p, i) => { const got = projectToScreen(p, NEUTRAL_EYE, scr), want = imageToScreen(h.image[i * 3], h.image[i * 3 + 1], cover); expect(got.x).toBeCloseTo(0.5 + want.x / scr.width, 3); expect(got.y).toBeCloseTo(0.5 - want.y / scr.height, 3); });
      const q = projectToScreen(s.pinchPoint, NEUTRAL_EYE, scr); expect(s.cursor.x).toBeCloseTo(q.x, 6); expect(s.cursor.y).toBeCloseTo(q.y, 6);
      expect(dist(s.points.flatMap((p) => [p.x, p.y, p.z]), 5, 17)).toBeGreaterThan(0.3); // no collapse in depth
    }
  });
  it('switching the view keeps the hand and its pinch', () => {
    const c = new TrackingCore(false), h = () => [camHand('right', { pinch: 1 } as HandPose, 0.45, { u: 0.4, v: 0.5 })]; let edges = 0, speed = 0;
    feed(c, h, 10); c.view = 'ar';
    for (let i = 10; i < 20; i++) { feed(c, h, 1, i * 33); const r = c.frame.hands.right; if (r.vanished || r.appeared || r.pinch[0].pressed || r.pinch[0].released) edges++; speed = Math.max(speed, Math.abs(r.velocity.x)); }
    expect(edges).toBe(0); expect(c.frame.hands.right.pinch[0].down).toBe(true); expect(speed).toBeLessThan(1);
  });
  it('ignores the hands of somebody in the background', () => {
    const c = new TrackingCore(false), other = () => camHand('left', {} as HandPose, 1.6, { u: 0.7, v: 0.4 });
    feed(c, () => [other(), camHand('right', {} as HandPose, 0.5, { u: 0.35, v: 0.5 })], 15);
    expect(c.strangers).toBe(true); expect(c.frame.hands.left.present).toBe(false); expect(c.frame.hands.right.present).toBe(true);
    feed(c, () => [other()], 2, 700); expect(c.strangers).toBe(false); // the model still has a free place
  });
  it('ignores a small hand seen inside a nearer one, but not a neighbour or an overlapping equal', () => {
    const run = (d: number, u: number, v: number) => { const c = new TrackingCore(false); feed(c, () => [camHand('right', {} as HandPose, 0.45, { u: 0.35, v: 0.5 }), camHand('left', {} as HandPose, d, { u, v })], 10); return [c.frame.hands.left.present, c.frame.hands.right.present]; };
    expect(run(0.8, 0.37, 0.45)).toEqual([false, true]);
    expect(run(0.8, 0.6, 0.45)).toEqual([true, true]);
    expect(run(0.5, 0.48, 0.45)).toEqual([true, true]);
  });
  it('needs two sightings to appear and ignores a teleporting frame', () => {
    const c = new TrackingCore(false), at = (u: number) => [camHand('right', {} as HandPose, 0.475, { u, v: 0.5 })];
    c.pushHands(at(0.4), 1280, 720, 0, 30); c.update(0.016, 30); expect(c.frame.hands.right.present).toBe(false);
    c.pushHands(at(0.4), 1280, 720, 33, 63); c.update(0.016, 63); expect(c.frame.hands.right.appeared).toBe(true);
    feed(c, () => at(0.4), 10, 66); const x = c.frame.hands.right.palm.x;
    c.pushHands([camHand('right', {} as HandPose, 0.475, { u: 0.4, v: 0.05 })], 1280, 720, 400, 430); c.update(0.016, 430);
    expect(Math.abs(c.frame.hands.right.palm.x - x)).toBeLessThan(0.02);
    expect(c.frame.hands.right.palm.y).toBeLessThan(0.5);
  });
});

describe('identity', () => {
  const det = (x: number, label: Side, y = 0.3): Detection => ({ x, y, size: 0.2, label, score: 0.95 });
  it('starts from the labels and never doubles a side', () => {
    const a = new HandAssigner();
    expect(a.assign([det(0.7, 'left'), det(0.3, 'right')], 0)).toEqual({ left: 0, right: 1 });
    const b = new HandAssigner();
    expect(b.assign([det(0.3, 'left'), det(0.7, 'left')], 0)).toEqual({ left: 1, right: 0 });
  });
  it('keeps both hands through a crossing, with useless labels in the middle', () => {
    const a = new HandAssigner();
    for (let i = 0; i <= 40; i++) {
      const l = 0.75 - i * 0.0125, r = 0.25 + i * 0.0125, mid = i > 14 && i < 26;
      const d = [det(l, mid ? 'right' : 'left', 0.33), det(r, mid ? 'left' : 'right', 0.27)];
      const flip = i % 2 === 1; // detector order is arbitrary
      const out = a.assign(flip ? [d[1], d[0]] : d, i * 33);
      expect(out, `step ${i}`).toEqual(flip ? { left: 1, right: 0 } : { left: 0, right: 1 });
    }
  });
  it('keeps the remaining hand when the other drops out while crossed', () => {
    const a = new HandAssigner();
    for (let i = 0; i < 10; i++) a.assign([det(0.3, 'left'), det(0.7, 'right')], i * 33);
    for (let i = 10; i < 25; i++) expect(a.assign([det(0.3, i % 2 ? 'right' : 'left')], i * 33)).toEqual({ left: 0, right: -1 });
    expect(a.assign([det(0.7, 'right'), det(0.31, 'left')], 25 * 33)).toEqual({ left: 1, right: 0 });
  });
  it('merges a double detection of one hand', () => {
    const a = new HandAssigner();
    expect(a.assign([det(0.5, 'left'), { ...det(0.51, 'right'), score: 0.7 }], 0)).toEqual({ left: 0, right: -1 });
  });
  it('corrects a hand picked up under the wrong label', () => {
    const a = new HandAssigner(); a.assign([det(0.5, 'left')], 0);
    let out = { left: 0, right: -1 }; for (let i = 1; i < 40; i++) out = a.assign([det(0.5, 'right')], i * 33);
    expect(out).toEqual({ left: -1, right: 0 });
  });
});

describe('which way is which', () => {
  type Way = { palm?: number[]; roll?: number; yaw?: number; pitch?: number };
  /** Moves from rest to `way` within a second, and says how palm and rotation changed. `way` is given as the user sees the
   *  hand: +x right, +y up, +z toward themselves, angles right-handed about those axes. */
  function move(view: 'room' | 'ar', way: Way, mirrored = false, side: Side = 'right') {
    const c = new TrackingCore(false); c.view = view; c.configure({ ...DEFAULT_SETTINGS, cameraMirrored: mirrored }, screen);
    const f = 640 / Math.tan((35 * Math.PI) / 180), rot = () => { const q = c.frame.hands[side].rotation; return new Quaternion(q.x, q.y, q.z, q.w); };
    const hand = (k: number) => {
      const [x, y, z] = (way.palm ?? [0, 0, 0]).map((v) => v * k), d = 0.475 + z;
      const h = camHand(side, { yaw: (way.yaw ?? 0) * k, pitch: (way.pitch ?? 0) * k, roll: (way.roll ?? 0) * k } as HandPose, d, { u: (side === 'right' ? 0.4 : 0.6) - (x * f) / d / 1280, v: 0.5 - (y * f) / d / 720 });
      return mirrored ? { ...h, label: (side === 'right' ? 'left' : 'right') as Side, image: h.image.map((v, i) => (i % 3 ? v : 1 - v)), world: h.world.map((v, i) => (i % 3 ? v : -v)) } : h;
    };
    feed(c, () => [hand(0)], 90); const p0 = { ...c.frame.hands[side].palm }, q0 = rot();
    feed(c, (i) => [hand(Math.min(1, i / 25))], 50, 90 * 33);
    const p = c.frame.hands[side].palm, d = rot().multiply(q0.invert()), a = new Vector3(d.x, d.y, d.z).multiplyScalar(d.w < 0 ? -2 : 2);
    return { x: p.x - p0.x, y: p.y - p0.y, z: p.z - p0.z, a, c };
  }
  it('room: like reaching through the screen. AR: like a mirror. An already mirrored picture changes nothing', () => {
    for (const side of SIDES) for (const mirrored of [false, true]) for (const view of ['room', 'ar'] as const) {
      const m = view === 'ar' ? -1 : 1, tag = `${side} ${view} ${mirrored}`;
      let r = move(view, { palm: [0.08, 0, 0] }, mirrored, side); expect(r.x, tag).toBeGreaterThan(0.4); expect(Math.abs(r.y)).toBeLessThan(0.1);
      r = move(view, { palm: [0, 0.06, 0] }, mirrored, side); expect(r.y, tag).toBeGreaterThan(0.3); expect(Math.abs(r.x)).toBeLessThan(0.1);
      r = move(view, { palm: [0, 0, 0.1] }, mirrored, side); expect(r.z * m, tag).toBeGreaterThan(0.8);
      r = move(view, { roll: 0.5 }, mirrored, side); expect(r.a.z, tag).toBeGreaterThan(0.4); expect(Math.hypot(r.a.x, r.a.y)).toBeLessThan(0.12);
      r = move(view, { yaw: 0.5 }, mirrored, side); expect(r.a.y * m, tag).toBeGreaterThan(0.4); expect(Math.hypot(r.a.x, r.a.z)).toBeLessThan(0.12);
      r = move(view, { pitch: 0.5 }, mirrored, side); expect(r.a.x * m, tag).toBeGreaterThan(0.4); expect(Math.hypot(r.a.y, r.a.z)).toBeLessThan(0.12);
    }
  });
  it('AR: the nearer finger is nearer to the viewer', () => {
    // Fingers tipped toward the camera.
    for (const [view, m] of [['room', 1], ['ar', -1]] as const) { const h = move(view, { pitch: -0.7 }).c.frame.hands.right; expect((h.points[12].z - h.points[0].z) * m).toBeLessThan(-0.4); }
  });
});

describe('where the hands usually are', () => {
  const at = (side: Side, d: number, pose: HandPose = {} as HandPose) => camHand(side, pose, d, { u: side === 'right' ? 0.35 : 0.65, v: 0.5 });
  const go = (view: 'room' | 'ar' = 'room') => { const c = new TrackingCore(false); c.view = view; c.configure(DEFAULT_SETTINGS, { ...screen }); return { c, z: (s: Side) => c.frame.hands[s].palm.z, t: 0, show(hands: () => ReturnType<typeof camHand>[], seconds: number) { const n = Math.round(seconds * 30); feed(c, hands, n, this.t); this.t += n * 33.4; } }; };
  it('a hand that stays pushed forward stays there, and comes back to the same place', () => {
    const g = go(); g.show(() => [at('right', 0.475)], 60); const rest = g.z('right');
    g.show(() => [at('right', 0.37)], 1.5); const pushed = g.z('right'); g.show(() => [at('right', 0.37)], 15);
    expect(pushed).toBeLessThan(rest - 1); expect(Math.abs(g.z('right') - pushed)).toBeLessThan(0.6);
    g.show(() => [at('right', 0.475)], 1.5); expect(Math.abs(g.z('right') - rest)).toBeLessThan(0.6);
  });
  it('each hand has its own usual distance', () => {
    const g = go(); g.show(() => [at('right', 0.55)], 10); const alone = g.z('right');
    g.show(() => [at('right', 0.55), at('left', 0.3)], 15);
    expect(Math.abs(g.z('right') - alone)).toBeLessThan(0.3); expect(Math.abs(g.z('left') - HAND_Z_NEUTRAL)).toBeLessThan(0.4);
  });
  it('a hand near the camera at the start is soon forgotten', () => {
    const g = go(); g.show(() => [at('right', 0.2)], 1.2); g.show(() => [at('right', 0.475)], 6);
    expect(Math.abs(g.z('right') - HAND_Z_NEUTRAL)).toBeLessThan(0.7);
  });
  it('a fist that has left the picture no longer counts as holding', () => {
    const g = go('ar'); g.show(() => [at('left', 0.475, { curl: [1, 1, 1, 1, 1] } as HandPose)], 3); expect(g.c.hands.left.holding).toBe(true);
    g.show(() => [], 3); expect(g.c.hands.left.holding).toBe(false);
    g.show(() => [at('right', 0.9)], 1); g.show(() => [], 1); g.show(() => [at('right', 0.9)], 4); expect(g.c.screen.zoom).toBeGreaterThan(1.3);
  });
  it('another camera view angle changes neither the enlargement nor the depth', () => {
    for (const view of ['room', 'ar'] as const) {
      const g = go(view), scr = g.c.screen; g.show(() => [at('right', 0.475)], 10); const z = g.z('right'), zoom = scr.zoom!;
      g.c.configure({ ...DEFAULT_SETTINGS, cameraFov: 100 }, scr);
      g.show(() => [at('right', 0.475)], 2); expect(Math.abs(g.z('right') - z), view).toBeLessThan(0.4); expect(Math.abs(scr.zoom! - zoom)).toBeLessThan(0.06);
    }
  });
  it('the picture does not change its size under open hands, and a simulator with the same screen does not reset it', () => {
    const g = go('ar'); g.show(() => [at('left', 0.5), at('right', 0.5)], 10); const zoom = g.c.screen.zoom!;
    g.show(() => [at('left', 0.64), at('right', 0.64)], 30); expect(g.c.screen.zoom).toBeCloseTo(zoom, 5);
    g.show(() => [], 2); g.show(() => [at('right', 0.9)], 0.2); const big = g.c.screen.zoom = 1.4; new TrackingCore(true).configure(DEFAULT_SETTINGS, g.c.screen); expect(g.c.screen.zoom).toBe(big);
  });
  it('before a hand is up the enlargement follows the face, and the first face does not move what is held', () => {
    const r = new Reach(); for (let i = 0; i < 40; i++) { r.face(0.3, 1.7, 1.4, 0.5625, false); r.update(0.033, false); } expect(r.zoom).toBeGreaterThan(1.4);
    for (let i = 0; i < 120; i++) { r.face(0.3, 0.6, 1.4, 0.5625, false); r.update(0.033, false); } expect(r.zoom).toBeLessThan(1.15);
    const held = new Reach(), was = held.centre; held.face(0.5, 0.6, 1.4, 0.5625, true); expect(held.centre).toBe(was);
  });
});

describe('recordings', () => {
  it('replayed raw output gives what the app saw, also after a trip through JSON', () => {
    const lines: string[] = [], live = new TrackingCore(false), seen: number[] = [], again: number[] = [];
    const records = Array.from({ length: 40 }, (_, i) => ({ now: i * 40 + 30, m: { type: 'hands' as const, ts: i * 40, ms: 12, width: 1280, height: 720, hands: [camHand('right', { pinch: i > 15 && i < 30 ? 1 : 0 } as HandPose, 0.475, { u: 0.4 + i * 0.003, v: 0.5 })] } }));
    for (const r of records) lines.push(JSON.stringify(packRaw(r.m, r.now)));
    const read = (c: TrackingCore, out: number[]) => () => { const h = c.frame.hands.right; out.push(h.pinchPoint.x, h.pinchPoint.y, h.palm.z, h.pinch[0].down ? 1 : 0); };
    replay(live, records, read(live, seen));
    const copy = new TrackingCore(false); replay(copy, lines.map((l) => unpackRaw(JSON.parse(l))), read(copy, again));
    expect(seen.length).toBeGreaterThan(400); expect(seen.some((v, i) => i % 4 === 3 && v === 1)).toBe(true);
    again.forEach((v, i) => { if (Math.abs(v - seen[i]) > 0.01) throw new Error(`${i}: ${v} ${seen[i]}`); });
  });
});

describe('at the rate of a slow machine', () => {
  /** One pinch, closing within `dur` ms at t=600 and opening at 1200; results every `gap` ms, 60 ms old. */
  function pinch(gap: number, dur: number, seed: number, drag = 0) {
    const c = new TrackingCore(false), n = rng(seed); let p: number[] = [], r: number[] = [], next = n() * gap, jump = 0, prev: { x: number; y: number } | null = null;
    const closed = (t: number) => Math.min(1, Math.max(0, (t - 600) / dur)) - Math.min(1, Math.max(0, (t - 1200) / dur));
    for (let t = 0; t < 2000; t += 1000 / 60) {
      while (next <= t) {
        const taken = next - 60, h = camHand('right', { palm: { x: 0, y: 0, z: 0 } } as HandPose, 0.475, { u: 0.4 - drag * Math.max(0, taken - 800) / 1000 * (taken < 1200 ? 1 : 0), v: 0.5 }, 'right', 1280, 720, closed(taken));
        for (let i = 0; i < 63; i++) { h.image[i] += n() * 0.004; h.world[i] += n() * 0.004; }
        c.pushHands([h], 1280, 720, taken, next); next += gap * (1 + n() * 0.3);
      }
      c.update(1 / 60, t); const h = c.frame.hands.right;
      if (h.pinch[0].pressed) p.push(t); if (h.pinch[0].released) r.push(t);
      if (h.pinch.slice(1).some((q) => q.down)) p.push(-1);
      if (t > 500 && !drag) { if (!prev) { prev = { x: h.pinchPoint.x, y: h.pinchPoint.y }; } jump = Math.max(jump, Math.hypot(h.pinchPoint.x - prev.x, h.pinchPoint.y - prev.y)); }
    }
    return { p, r, jump };
  }
  it('a pinch presses once and lets go once, soon, and the point it aims with stays put', () => {
    for (const gap of [33, 50, 80]) for (const dur of [90, 200]) for (let seed = 1; seed < 7; seed++) {
      const { p, r, jump } = pinch(gap, dur, seed), tag = `${gap} ms, closing in ${dur} ms, ${seed}: ${p} / ${r}`;
      expect(p.length, tag).toBe(1); expect(r.length, tag).toBe(1);
      expect(p[0], tag).toBeGreaterThan(600); expect(p[0] - 600, tag).toBeLessThan(dur + 60 + 2 * gap + 40);
      expect(r[0], tag).toBeGreaterThan(1200); expect(r[0] - 1200, tag).toBeLessThan(dur + 60 + 2 * gap + 70);
      expect(jump, tag).toBeLessThan(0.12);
    }
  });
  it('a fast drag does not let go', () => {
    for (const gap of [33, 80]) for (let seed = 1; seed < 7; seed++) { const { p, r } = pinch(gap, 120, seed, 0.6); expect([p.length, r.length]).toEqual([1, 1]); expect(r[0]).toBeGreaterThan(1200); }
  });
});

describe('mouse', () => {
  afterEach(() => vi.unstubAllGlobals());
  function mouse() {
    const win = new EventTarget(), el = Object.assign(new EventTarget(), { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1536, height: 864 }) });
    vi.stubGlobal('window', win);
    const s = sim(), detach = (s.t as SimTracker).attachMouse(el as unknown as HTMLElement); let x = 700, y = 400;
    const fire = (type: string, o: object = {}) => (type === 'pointerup' || type.startsWith('key') ? win : el).dispatchEvent(Object.assign(new Event(type), { clientX: x, clientY: y, button: 0, shiftKey: false, ctrlKey: false, altKey: false, ...o }));
    const go = (nx: number, ny: number, o: object = {}) => { const x0 = x, y0 = y; for (let i = 1; i <= 10; i++) { x = x0 + ((nx - x0) * i) / 10; y = y0 + ((ny - y0) * i) / 10; fire('pointermove', o); s.step(1); } };
    go(760, 420); s.step(10);
    return { s, fire, go, detach, h: () => s.hand('right'), px: () => { const c = s.hand('right').cursor; return [c.x * 1536, c.y * 864]; } };
  }
  it('the hand stands still while either button closes and opens it, right under the mouse', () => {
    for (const button of [0, 2]) {
      const m = mouse(), p0 = { ...m.h().palm };
      const still = (n: number) => m.s.step(n, () => { const p = m.h().palm; expect(Math.hypot(p.x - p0.x, p.y - p0.y, p.z - p0.z)).toBeLessThan(0.002); expect(Math.abs(m.px()[0] - 760)).toBeLessThan(6); expect(Math.abs(m.px()[1] - 420)).toBeLessThan(6); });
      m.fire('pointerdown', { button }); still(30);
      expect(button ? m.h().gesture : m.h().pinch[0].down).toBe(button ? 'fist' : true);
      m.fire('pointerup', { button }); still(30); expect(m.h().pinch[0].down).toBe(false); m.detach();
    }
  });
  it('Ctrl turns the held hand on the spot, and it catches up with the mouse once open', () => {
    const m = mouse(); m.fire('pointerdown'); m.s.step(20);
    const p0 = { ...m.h().palm }, q0 = { ...m.h().rotation }; m.go(960, 420, { ctrlKey: true }); m.s.step(5);
    const p = m.h().palm, q = m.h().rotation; expect(Math.hypot(p.x - p0.x, p.y - p0.y, p.z - p0.z)).toBeLessThan(0.02);
    const d = new Quaternion(q.x, q.y, q.z, q.w).multiply(new Quaternion(q0.x, q0.y, q0.z, q0.w).invert());
    expect(2 * Math.asin(d.y * Math.sign(d.w))).toBeCloseTo(1.6, 0); expect(m.h().pinch[0].down).toBe(true);
    m.go(1060, 420); m.s.step(5); expect(m.h().palm.x - p0.x).toBeGreaterThan(0.15); expect(m.h().palm.x - p0.x).toBeLessThan(0.4); expect(m.h().pinch[0].down).toBe(true); // goes on from where it is
    m.fire('pointerup'); m.s.step(40); expect(Math.abs(m.px()[0] - 1060)).toBeLessThan(8); expect(Math.abs(m.h().rotation.y - q0.y)).toBeLessThan(0.02);
  });
  it('Shift takes hold with the left hand right beside the right one, anywhere', () => {
    const m = mouse(); m.go(300, 300); m.fire('pointerdown'); m.s.step(20); m.fire('keydown', { key: 'Shift' }); let pressed = 0, present = false;
    m.s.step(30, (f) => { if (f.hands.left.pinch[0].pressed) { pressed++; expect(present).toBe(true); } present = f.hands.left.present; });
    expect(pressed).toBe(1); const l = m.s.hand('left').cursor.x * 1536; expect(l).toBeLessThan(230); expect(l).toBeGreaterThan(140);
    m.go(400, 300, { shiftKey: true }); m.s.step(3); expect(m.s.hand('left').cursor.x * 1536).toBeLessThan(l - 80);
    m.fire('keyup', { key: 'Shift' }); m.fire('pointerup'); m.s.step(40); expect(m.s.hand('left').present).toBe(false);
  });
});

describe('head', () => {
  /** eye position relative to the camera in 10 cm units, raw camera axes: x right, y down */
  const face = (x: number, y: number, z: number, over: Partial<RawFace> = {}, focal = 640 / Math.tan((35 * Math.PI) / 180)): RawFace => {
    const image = new Float32Array(FACE_POINTS.length * 2), put = (i: number, dx: number) => { image[i * 2] = 0.5 + ((x + dx) * focal) / z / 1280; image[i * 2 + 1] = 0.5 + (y * focal) / z / 720; };
    [-0.45, -0.17, 0.17, 0.45].forEach((d, i) => put(i, d));
    const r = 0.0585; [[4, -0.31], [9, 0.31]].forEach(([c, dx]) => { put(c, dx); put(c + 1, dx + r); put(c + 2, dx); put(c + 3, dx - r); put(c + 4, dx); });
    const matrix = Float32Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -(z * 10 * (360 / Math.tan((31.5 * Math.PI) / 180))) / focal - 3.3, 1]);
    return { image, matrix, jawOpen: 0, smile: 0, browRaise: 0, blinkLeft: 0, blinkRight: 0, ...over };
  };
  const run = (core: TrackingCore, f: (i: number) => RawFace | null, n: number, t0 = 0) => { for (let i = 0; i < n; i++) { core.pushFace(f(i), 1280, 720, t0 + i * 33); core.update(0.0165, t0 + i * 33); core.update(0.0165, t0 + i * 33 + 16); } };
  it('measures the mirrored eye position with the camera above the screen', () => {
    const c = new TrackingCore(false); run(c, () => face(-1, 0.5, 6.5), 60);
    const e = c.frame.head.eye;
    expect(e.x).toBeCloseTo(1, 1); expect(e.y).toBeCloseTo(-0.5 + screen.height / 2, 1); expect(e.z).toBeCloseTo(6.5, 1);
  });
  it('moving the head shows what the near edge hid: right uncovers the right side of a near thing and the room behind the left edge', () => {
    // Raw image left = the user's right.
    const at = (x: number) => { const c = new TrackingCore(false); c.head.autoCenter = true; run(c, () => face(0, 0.4, 6), 60); run(c, () => face(-x, 0.4, 6), 60, 2000); return { ...c.frame.head.eye }; };
    const mid = at(0), right = at(1); expect(right.x).toBeGreaterThan(0.9); expect(mid.x).toBeCloseTo(0, 1);
    const near = { x: 0, y: 0, z: 0.5 }, far = { x: 0, y: 0, z: -4 }, on = (p: typeof near, e: typeof mid) => projectToScreen(p, e, screen).x;
    // Seen from the right, the far thing slides right relative to the near one: it comes out on its right side...
    expect(on(far, right) - on(near, right)).toBeGreaterThan(on(far, mid) - on(near, mid) + 0.1);
    // ...and a point of the back wall left of the window's view comes into it at the left edge.
    const wall = { x: -3, y: 0, z: -4 }; expect(on(wall, mid)).toBeLessThan(0); expect(on(wall, right)).toBeGreaterThan(0);
  });
  it('the room waits for a steady second, then glides to where the eyes really are, on whichever side that is', () => {
    for (const x of [-1.5, 0, 1.5]) {
      const c = new TrackingCore(false), n = rng(9); c.head.autoCenter = true; let worst = 0;
      const lid = { ...screen, lid: true, cameraX: 0, cameraY: 1 }; c.configure({ ...DEFAULT_SETTINGS }, lid);
      let was = { ...c.frame.head.eye }, first = 0;
      const steady = (i: number) => { const e = c.frame.head.eye; if (i < 20) first = Math.max(first, Math.hypot(e.x, e.y, e.z - 6)); worst = Math.max(worst, Math.hypot(e.x - was.x, e.y - was.y, e.z - was.z)); was = { ...e }; return face(x + n() * 0.02, 0.8, 7 + n() * 0.05); };
      run(c, steady, 120); expect(first).toBeLessThan(0.01); expect(worst).toBeLessThan(0.4);
      const e = c.frame.head.eye; expect(e.x).toBeCloseTo(-x, 1); expect(e.y).toBeCloseTo(0.2, 1); expect(e.z).toBeCloseTo(7, 1);
      run(c, () => face(x - 1, 0.8, 7), 60, 4000); expect(e.x).toBeCloseTo(1 - x, 1);
      c.configure({ ...DEFAULT_SETTINGS, centred: true }, lid); run(c, () => face(x - 1, 0.8, 7), 40, 6000); expect(e.x).toBeCloseTo(1, 1); expect(e.y).toBeCloseTo(0, 1); expect(e.z).toBeCloseTo(7, 1);
    }
  });
  it('a camera on a monitor is taken to look down so that the eyes are level with the upper part of the screen', () => {
    // 15 cm below the middle of the picture although the user looks straight at the screen: it is tilted down, not they low.
    const c = new TrackingCore(false); c.head.autoCenter = true; c.configure({ ...DEFAULT_SETTINGS }, { ...screen, cameraX: 0, cameraY: 1 }); run(c, () => face(0, -1.5, 6), 120);
    const e = c.frame.head.eye; expect(e.y).toBeCloseTo(0.2 * screen.height, 1); expect(e.z).toBeGreaterThan(5.9); expect(e.z).toBeLessThan(6.3);
    run(c, () => face(0, -2, 6), 60, 6000); expect(e.y).toBeGreaterThan(0.2 * screen.height + 0.4); expect(e.y).toBeLessThan(0.2 * screen.height + 0.6); // still follows up and down
  });
  it('draws for one eye when asked to', () => {
    const at = (eyes: 'both' | 'left' | 'right') => { const c = new TrackingCore(false); c.configure({ ...DEFAULT_SETTINGS, eyes }, screen); run(c, () => face(0, 0.4, 6), 60); return c.frame.head.eye.x; };
    expect(at('both')).toBeCloseTo(0, 2); expect(at('right')).toBeCloseTo(0.31, 1); expect(at('left')).toBeCloseTo(-0.31, 1);
  });
  it('stays when the face is lost for a moment, and goes back to the seat after a while', () => {
    const c = new TrackingCore(false); run(c, () => face(-1, 0.5, 7), 60); c.head.recenter(); run(c, () => face(-1, 0.5, 7), 60, 2000);
    const e = c.frame.head.eye; expect(e.x).toBeCloseTo(1, 1); expect(e.z).toBeCloseTo(7, 1);
    run(c, () => face(-2, 0.5, 7), 60, 4000); expect(e.x).toBeCloseTo(2, 1);
    run(c, () => null, 13, 6000); expect(c.frame.head.present).toBe(true);
    run(c, () => null, 90, 6500); expect(e.x).toBeGreaterThan(1.9); expect(c.frame.head.present).toBe(false);
    run(c, () => null, 200, 9500); expect(e.x).toBeCloseTo(1, 1);
  });
  const lid = { ...screen, lid: true, cameraX: 0, cameraY: 1, display: screen.height }, desk = { ...lid, lid: false };
  const seated = (scr: typeof lid, s: Partial<typeof DEFAULT_SETTINGS> = {}, f = () => face(0, -1.5, 6)) => { const c = new TrackingCore(false); c.head.autoCenter = true; c.configure({ ...DEFAULT_SETTINGS, ...s }, scr); run(c, f, 120); return c; };
  it('knows the tilt of a camera on a monitor again after the window was on the laptop', () => {
    const c = seated(desk), e = c.frame.head.eye, y = e.y;
    c.configure({ ...DEFAULT_SETTINGS }, lid); run(c, () => face(0, -1.5, 6), 60, 4000); expect(e.y).toBeCloseTo(2.5, 1);
    c.configure({ ...DEFAULT_SETTINGS }, desk); run(c, () => face(0, -1.5, 6), 60, 6000); expect(e.y).toBeCloseTo(y, 1); expect(y).toBeCloseTo(0.2 * screen.height, 1);
  });
  it('a new view angle or screen size leaves the eyes level with the same part of the screen, without R', () => {
    for (const centred of [false, true]) for (const [s, scr] of [[{ cameraFov: 90 }, desk], [{ cameraFov: 55 }, desk], [{}, { ...desk, cameraY: 1.7, height: 3.2, display: 3.2 }]] as const) {
      const c = seated(desk, { centred }); c.configure({ ...DEFAULT_SETTINGS, centred, ...s }, scr); run(c, () => face(0, -1.5, 6), 90, 4000);
      expect(Math.abs(c.frame.head.eye.y - (centred ? 0 : scr.cameraY - 0.06 - 0.3 * scr.display))).toBeLessThan(0.06);
      const y = c.frame.head.eye.y; expect(c.head.recenter()).toBe('set'); run(c, () => face(0, -1.5, 6), 60, 7000); expect(c.frame.head.eye.y).toBeCloseTo(y, 1);
    }
  });
  it('does not take a head that is still sinking onto the chair for the seat', () => {
    // Without a rest first, and after a calm second in which the user still stood.
    for (const wait of [0, 40]) for (const n of [30, 45]) {
      const c = new TrackingCore(false); c.head.autoCenter = true; c.configure({ ...DEFAULT_SETTINGS }, desk);
      run(c, (i) => face(0, -4.5 + 3 * Math.min(1, Math.max(0, (i - wait) / n)), 6), 280); expect(c.frame.head.eye.y).toBeCloseTo(0.2 * screen.height, 1);
    }
  });
  it('R says when it could not do or change anything', () => {
    const c = seated(lid), y = c.frame.head.eye.y; expect(c.head.recenter()).toBe('same'); run(c, () => face(0, -1.5, 6), 40, 4000); expect(c.frame.head.eye.y).toBeCloseTo(y, 2);
    run(c, () => null, 60, 6000); expect(c.head.recenter()).toBe('nobody');
    expect(seated(lid, { centred: true }).head.recenter()).toBe('set');
  });
  it('a camera picture turned round puts the seat on the other side, wherever the window is', () => {
    const off = { ...lid, cameraX: -0.83 }, f = () => face(-1.5, 0.8, 6);
    const flipped = seated(lid, { headFlip: true }, f); expect(flipped.frame.head.eye.x).toBeCloseTo(-1.5, 1); run(flipped, () => face(-2.5, 0.8, 6), 60, 4000); expect(flipped.frame.head.eye.x).toBeCloseTo(-2.5, 1);
    for (const centred of [false, true]) { const c = seated(off, { centred }, f); c.configure({ ...DEFAULT_SETTINGS, centred, cameraMirrored: true }, off); run(c, f, 90, 4000); expect(c.frame.head.eye.x).toBeCloseTo(centred ? 0 : -1.5 - 0.83, 1); }
  });
  it('more strength moves nothing while the head is still, and exaggerates what it does', () => {
    const at = (parallax: number, x: number) => { const c = seated(lid, { parallax }, () => face(0, -1, 5.5)); run(c, () => face(-x, -1, 5.5), 90, 4000); return effectiveEye(c.frame.head.eye, parallax); };
    const still = at(1, 0), more = at(2, 0); expect(more.x).toBeCloseTo(still.x, 2); expect(more.y).toBeCloseTo(still.y, 2); expect(at(2, 0.5).x).toBeCloseTo(1, 1); expect(at(0, 0.5)).toMatchObject({ x: 0, y: 0, z: 6 });
  });
  it('hands are put into the room as seen from the seat, so reaching forward does not move them on the screen', () => {
    for (const f of [() => face(0, 0.4, 6), () => face(0, -1, 5.5), () => face(-1.5, 0.4, 7)]) {
      const c = seated(lid, {}, f), { seat } = c.head, e = c.frame.head.eye; expect(Math.hypot(seat.x - e.x, seat.y - e.y, seat.z - e.z)).toBeLessThan(0.1);
      for (const z of [-1, -2.5, -5]) { const p = unprojectFrom(seat, 0.6, -0.3, z, { x: 0, y: 0, z: 0 }), q = projectToScreen(p, e, screen); expect(q.x).toBeCloseTo(0.5 + 0.6 / screen.width, 1); expect(q.y).toBeCloseTo(0.5 + 0.3 / screen.height, 1); }
    }
  });
  it('in the room a hand plays the same note and height from any seat', () => {
    for (const eye of [{ x: 0, y: 0, z: 6 }, { x: 1.2, y: 1.6, z: 5.5 }]) {
      setSeat(eye, 1); for (const z of [-1, -2.5, -5]) { const p = unprojectFrom(eye, 0.25 * screen.width, -0.3 * screen.height, z, { x: 0, y: 0, z: 0 }), s = { x: 0, y: 0 }; toStage(p, screen, s); expect(s.x).toBeCloseTo(0.5, 6); expect(s.y).toBeCloseTo(-0.6, 6); const q = fromStage(s.x, s.y, z, screen, { x: 0, y: 0, z: 0 }); expect(q.x).toBeCloseTo(p.x, 6); expect(q.y).toBeCloseTo(p.y, 6); }
    }
    setSeat(undefined, 0);
  });
  // 1 mm: three times what the model does with the sharp picture of the drawn head in tests/window. No real webcam has been measured.
  it('is steady at rest and never jumps when the face returns', () => {
    const c = new TrackingCore(false), n = rng(5), xs: number[] = [];
    run(c, () => { const f = face(-1 + n() * 0.01, 0.5, 6.5 + n() * 0.05); xs.push(c.frame.head.eye.x); return f; }, 120);
    const tail = xs.slice(60); expect(Math.max(...tail) - Math.min(...tail)).toBeLessThan(0.02);
    run(c, () => null, 90, 5000); let prev = c.frame.head.eye.x, step = 0;
    run(c, () => { step = Math.max(step, Math.abs(c.frame.head.eye.x - prev)); prev = c.frame.head.eye.x; return face(-3, 0.5, 6.5); }, 60, 9000);
    expect(step).toBeLessThan(0.35); expect(c.frame.head.eye.x).toBeCloseTo(3, 1);
  });
  it('a noisy picture, three times as bad, hardly makes the room shiver', () => {
    for (const seed of [1, 5, 77]) {
      const c = new TrackingCore(false), n = rng(seed), xs: number[] = []; run(c, () => { xs.push(c.frame.head.eye.x); return face(-1 + n() * 0.03, 0.5, 6.5 + n() * 0.15); }, 240);
      const tail = xs.slice(120), mean = tail.reduce((a, b) => a + b) / tail.length; expect(Math.sqrt(tail.reduce((a, b) => a + (b - mean) ** 2, 0) / tail.length)).toBeLessThan(0.008); expect(Math.max(...tail) - Math.min(...tail)).toBeLessThan(0.035);
    }
  });
  it('reports a blink once', () => {
    const c = new TrackingCore(false); let blinks = 0;
    for (let i = 0; i < 20; i++) { const b = i > 5 && i < 9 ? 0.8 : 0.05; c.pushFace(face(0, 0, 6, { blinkLeft: b, blinkRight: b }), 1280, 720, i * 33); for (let k = 0; k < 3; k++) { c.update(0.011, i * 33 + k * 11); if (c.frame.head.blink) blinks++; } }
    expect(blinks).toBe(1);
  });
  it('the cursor uses the off-axis eye', () => {
    for (const parallax of [0, 0.6, 1.4]) {
      const s = sim(), eye = { x: 1.5, y: 0.8, z: 7 };
      s.t.configure({ ...DEFAULT_SETTINGS, parallax }, screen); s.t.setHead(eye); s.t.setHand('right', { palm, pinch: 1 }); s.step(3);
      const h = s.hand('right'), more = Math.max(1, parallax), want = projectToScreen(h.pinchPoint, effectiveEye({ x: eye.x * more, y: eye.y * more, z: eye.z }, parallax), screen);
      expect(h.cursor.x).toBeCloseTo(want.x, 6); expect(h.cursor.y).toBeCloseTo(want.y, 6);
    }
    const p = unprojectNeutral(0.8, -0.4, -4), c = projectToScreen(p, NEUTRAL_EYE, screen);
    expect(c.x).toBeCloseTo(0.5 + 0.8 / screen.width, 6); expect(c.y).toBeCloseTo(0.5 + 0.4 / screen.height, 6);
  });
});

describe('arms', () => {
  /** metres relative to the left/right shoulder midpoint, camera axes; user's right arm is on the image left */
  const pose = (el: number[], wr: number[], vis = [1, 1, 1]): RawPose => {
    const image = new Float32Array(18), world = new Float32Array(18), put = (i: number, p: number[], v: number) => { world.set(p, i * 3); image.set([0.5 + p[0] / 1.6, 0.5 + p[1] / 1.2, v], i * 3); };
    const sh = [-0.18, 0, 0]; put(0, [0.18, 0, 0], 1); put(1, sh, vis[0]);
    put(2, [0.2, 0.28, 0], 0.1); put(3, el.map((v, k) => v + sh[k]), vis[1]); put(4, [0.2, 0.5, 0], 0.1); put(5, wr.map((v, k) => v + sh[k]), vis[2]);
    return { image, world };
  };
  const run = (p: RawPose, prep?: (c: TrackingCore) => void) => { const c = new TrackingCore(false); for (let i = 0; i < 30; i++) { prep?.(c); c.pushPose(p, 1280, 720, i * 66); c.update(0.066, i * 66); } return c.frame.arms; };
  it('measures raise, extension and elbow', () => {
    let a = run(pose([-0.28, 0, 0], [-0.53, 0, 0])).right; expect(a.present).toBe(true); expect(a.raise).toBeCloseTo(0, 1); expect(a.extension).toBeGreaterThan(0.95); expect(a.elbow).toBeGreaterThan(3);
    expect(a.joints[2].x).toBeGreaterThan(a.joints[0].x); // mirrored: right arm reaches right
    a = run(pose([0, -0.2, 0], [0, -0.42, 0])).right; expect(a.raise).toBeCloseTo(1, 1);
    a = run(pose([0, 0.2, 0], [0, 0.42, 0])).right; expect(a.raise).toBeCloseTo(-1, 1);
    a = run(pose([-0.05, 0.28, 0], [-0.05, 0.02, 0])).right; expect(a.extension).toBeLessThan(0.1); expect(a.elbow).toBeLessThan(0.3);
  });
  it('is absent without a usable wrist, but recovers through the hand tracker', () => {
    const cut = pose([-0.05, 0.28, 0], [0, 0.1, -0.2], [1, 0.1, 0.1]);
    expect(run(cut).right.present).toBe(false);
    let t = 0;
    const a = run(cut, (c) => { c.pushHands([camHand('right', {} as HandPose, 0.35, { u: 0.25, v: 0.3 })], 1280, 720, (t += 66) - 66, t - 66); }).right;
    expect(a.present).toBe(true); expect(a.elbow).toBeGreaterThan(0.8); expect(a.extension).toBeGreaterThan(0.3); expect(a.extension).toBeLessThan(1);
    expect(Number.isFinite(a.raise)).toBe(true);
  });
});

describe('camera effects of Windows', () => {
  const stream = (settings: Record<string, unknown>, can: Record<string, unknown[]>, refuse = false) => {
    const track = { getSettings: () => settings, getCapabilities: () => can, applyConstraints: async (c: { advanced: Record<string, unknown>[] }) => { if (refuse) throw new Error('no'); Object.assign(settings, ...c.advanced); } };
    return { getVideoTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream;
  };
  afterEach(() => vi.unstubAllGlobals());
  it('are switched off, and named when they stay on', async () => {
    const open = (s: MediaStream) => { vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => s } }); return openCamera(); };
    expect(cameraEffects(await open(stream({ faceFraming: true, eyeGazeCorrection: 'on' }, { faceFraming: [true, false], eyeGazeCorrection: ['off', 'on', 'stare'] })))).toEqual([]);
    expect(cameraEffects(await open(stream({ faceFraming: true }, { faceFraming: [true] })))).toEqual(['Automatic framing']);
    expect(cameraEffects(await open(stream({ faceFraming: true }, { faceFraming: [true, false] }, true)))).toEqual(['Automatic framing']);
    expect(cameraEffects(await open(stream({ width: 1280 }, {})))).toEqual([]); // an ordinary webcam
  });
});

describe('the camera of a laptop', () => {
  afterEach(() => vi.unstubAllGlobals());
  const camera = (label: string, id: string, user = false) => ({ kind: 'videoinput', label, deviceId: id, getCapabilities: () => (user ? { facingMode: ['user'] } : {}) });
  const opened = (c: ReturnType<typeof camera>) => ({ getVideoTracks: () => [{ label: c.label, getCapabilities: c.getCapabilities, getSettings: () => ({ deviceId: c.deviceId }) }] }) as unknown as MediaStream;
  const ask = (use: ReturnType<typeof camera>, ...others: ReturnType<typeof camera>[]) => { vi.stubGlobal('navigator', { mediaDevices: { enumerateDevices: async () => [use, ...others] } }); return maybeInLid(opened(use)); };
  it('is taken for the one in the lid unless something speaks against it', async () => {
    const own = camera('Integrated Camera', 'a', true), silent = camera('USB2.0 HD UVC WebCam', 'b');
    expect(await ask(own)).toBe(true); expect(await ask(silent)).toBe(true); expect(await ask(own, silent)).toBe(true);
    expect(await ask(silent, own)).toBe(false); expect(await ask(camera('Logitech BRIO', 'c'))).toBe(false); expect(await maybeInLid(null)).toBe(true);
  });
});

describe('where the picture is on the display', () => {
  it('the camera sits above the whole display, not above the window', () => {
    const full = screenInfo(14, 1440, 900, 1440, 900), cm = full.height / 900;
    expect(full.cameraX).toBe(0); expect(full.cameraY).toBeCloseTo(full.height / 2 + 0.06, 5);
    const low = screenInfo(14, 1440, 820, 1440, 900, { left: 0, top: 32 }); expect(low.cameraY).toBeCloseTo((410 + 32) * cm + 0.06, 5);
    const right = screenInfo(14, 960, 600, 1440, 900, { left: 480, top: 300 }); expect(right.cameraX).toBeCloseTo(-240 * cm, 5); expect(right.cameraY).toBeCloseTo(600 * cm + 0.06, 5);
  });
  it('a head effect that was turned around in an earlier version starts the right way round', () => {
    const store = (v: object) => ({ getItem: () => JSON.stringify(v), setItem: () => {} });
    expect(createSettings(store({ cameraMirrored: false, headFlip: true })).value.headFlip).toBe(false);
    expect(createSettings(store({ cameraMirrored: false, headFlip: true, auto3d: true })).value.headFlip).toBe(true);
  });
});
