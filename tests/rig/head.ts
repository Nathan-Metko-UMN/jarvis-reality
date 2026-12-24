/**
 * The head effect of the room view: does the picture follow the head, how late, and does it keep still when the head does?
 * A picture that comes half a sway late moves AGAINST the head and looks inverted, so delay matters more than anything else.
 */
import { NEUTRAL_EYE } from '../../src/core/projection';
import { DEFAULT_SETTINGS } from '../../src/core/settings';
import type { Settings } from '../../src/core/types';
import { TrackingCore } from '../../src/tracking/core';
import { SCREEN } from './app';
import { Rng } from './rng';
import { CH, CW, FOV, face, useLens } from './sensor';

/** face results per second and ms from picture to result, as measured on fast, busy and starved computers */
export const HEAD_CONDITIONS = [[30, 30], [15, 60], [8, 120], [4.7, 210]] as const;
type Path = (s: number) => [number, number, number];
const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * x * (10 + x * (6 * x - 15)));

/** Where the rig's person sits: 12 cm above the camera. */
const HOME = { x: 0, y: SCREEN.cameraY! + 1.2, z: NEUTRAL_EYE.z };
/** Eye positions as drawn 60 times a second, next to the true ones, in units of 10 cm from the true start position. */
export function follow(path: Path, seconds: number, rate: number, delay: number, o: { noise?: number; settings?: Partial<Settings>; seed?: number } = {}) {
  useLens();
  const core = new TrackingCore(false), rng = new Rng(o.seed ?? 5), queue: { at: number; t: number }[] = [], out: { t: number; eye: [number, number, number]; true: [number, number, number] }[] = [];
  core.configure({ ...DEFAULT_SETTINGS, cameraFov: FOV, ...o.settings }, SCREEN); core.head.autoCenter = true;
  // Two seconds to find the neutral place come first.
  const at = (ms: number): [number, number, number] => (ms < 2500 ? [0, 0, 0] : path((ms - 2500) / 1000));
  let next = 0, last = 0;
  for (let now = 0; now < 2500 + seconds * 1000; now += 1000 / 60) {
    while (next <= now) { last = Math.max(last + 1, next + delay * rng.between(0.85, 1.2)); queue.push({ at: last, t: next }); next += (1000 / rate) * rng.between(0.9, 1.1); }
    while (queue.length && queue[0].at <= now) { const { t } = queue.shift()!, p = at(t); core.pushFace(face(p[0], 0.12 + p[1], 0.6 + p[2], rng, o.noise ?? 1), CW, CH, t); }
    core.update(1 / 60, now);
    const e = core.frame.head.eye, p = at(now);
    if (now >= 2500) out.push({ t: (now - 2500) / 1000, eye: [e.x - HOME.x, e.y - HOME.y, e.z - HOME.z], true: [p[0] * 10, p[1] * 10, p[2] * 10] });
  }
  return { out, core };
}

export interface HeadScore {
  rate: number; delay: number;
  /** swaying 8 cm to both sides: ms late and share of the true size, slow (0.5 Hz) and quick (1 Hz) */
  /** uneven: movement between pictures that is not part of the sway, as a share of it; 0 = perfectly smooth */
  slow: { late: number; phase: number; gain: number; uneven: number }; quick: { late: number; phase: number; gain: number; uneven: number };
  /** leaning 10 cm to the side within 0.4 to 0.9 s and staying there: how far the picture runs past the place, in % */
  over: number;
  /** a still head: spread of the drawn position and movement per picture, mm */
  rest: number; step: number;
  /** lag the tracker reports, ms, and how much of the effect is left */
  lag: number; strength: number;
}
export function headScore(rate: number, delay: number): HeadScore {
  const sway = (hz: number) => {
    const { out } = follow((s) => [0.08 * Math.sin(2 * Math.PI * hz * s), 0, 0], 14, rate, delay); let S = 0, C = 0, n = 0;
    for (const o of out) if (o.t > 4 && o.t <= 14) { const p = 2 * Math.PI * hz * o.t; S += o.eye[0] * Math.sin(p); C += o.eye[0] * Math.cos(p); n++; }
    const phase = (Math.atan2(-C, S) * 180) / Math.PI; // below 0: ahead of the head
    const amp = (2 * Math.hypot(S, C)) / n, w = 2 * Math.PI * hz; let off = 0;
    for (let i = 1; i < out.length; i++) if (out[i].t > 4) { const at = (t: number) => amp * Math.sin(w * t - (phase * Math.PI) / 180); off += (out[i].eye[0] - out[i - 1].eye[0] - at(out[i].t) + at(out[i - 1].t)) ** 2; }
    return { late: (phase / 360 / hz) * 1000, phase, gain: amp / 0.8, uneven: Math.sqrt(off / n) / Math.max(1e-6, (amp * w) / 60 / Math.SQRT2) };
  };
  let over = 0, n = 0;
  for (let k = 0; k < 8; k++) {
    const T = 0.4 + 0.07 * k, start = 1.5 + k * 0.03, { out } = follow((s) => [0.1 * ease((s - start) / T), 0, 0], 5, rate, delay, { seed: 5 + k, noise: 0.2 }), end = out.at(-1)!.eye[0];
    if (end > 0.3) { over += (Math.max(...out.map((o) => o.eye[0])) / end - 1) * 100; n++; }
  }
  const { out, core } = follow(() => [0, 0, 0], 8, rate, delay), late = out.slice(120), mean = [0, 1].map((a) => late.reduce((s, o) => s + o.eye[a], 0) / late.length);
  const rest = Math.sqrt(late.reduce((s, o) => s + (o.eye[0] - mean[0]) ** 2 + (o.eye[1] - mean[1]) ** 2, 0) / late.length) * 100;
  let step = 0; for (let i = 1; i < late.length; i++) step += Math.hypot(late[i].eye[0] - late[i - 1].eye[0], late[i].eye[1] - late[i - 1].eye[1]); step *= 100 / (late.length - 1);
  const r = 'reading' in core.head ? core.head.reading : { lagMs: NaN, strength: 1 };
  return { rate, delay, slow: sway(0.5), quick: sway(1), over: n ? over / n : 0, rest, step, lag: r.lagMs, strength: r.strength };
}
export const headTable = (rows: readonly HeadScore[]) => ['Head effect        sway 0.5 Hz late / size / uneven   1 Hz late / phase / size / uneven   runs past   still head: spread / per picture   reports   strength',
  ...rows.map((r) => `${`${r.rate}/s, ${r.delay} ms`.padEnd(18)} ${`${r.slow.late.toFixed(0)} ms / ${r.slow.gain.toFixed(2)} / ${r.slow.uneven.toFixed(2)}`.padEnd(33)} ${`${r.quick.late.toFixed(0)} ms / ${r.quick.phase.toFixed(0)} deg / ${r.quick.gain.toFixed(2)} / ${r.quick.uneven.toFixed(2)}`.padEnd(34)} ${`${r.over.toFixed(0)} %`.padEnd(11)} ${`${r.rest.toFixed(2)} mm / ${r.step.toFixed(3)} mm`.padEnd(34)} ${`${r.lag.toFixed(0)} ms`.padEnd(9)} ${r.strength.toFixed(2)}`)].join('\n');
