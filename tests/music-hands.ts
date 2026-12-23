/** Plays the real music mode with synthetic camera hands (noise, tremor, delay, any frame rate) through the real tracking. */
import * as THREE from 'three';
import { TrackingCore } from '../src/tracking/core';
import { synthesizeHand, type HandPose } from '../src/tracking/handModel';
import { DEFAULT_SETTINGS, screenInfo } from '../src/core/settings';
import { createMusicMode } from '../src/music';
import { createFakeAudio } from '../dev/music-fake-audio';
import type { FrameContext, InstrumentName, Settings, Side, World } from '../src/core/types';
import type { RawHand } from '../src/tracking/protocol';

const CW = 1280, CH = 720, FOV = 70, F = CW / 2 / Math.tan((FOV * Math.PI) / 360), M = 0.12, D = 0.5;
export const W = 1440, H = 820, DT = 1 / 60;
const COVER = Math.max(W / CW, H / CH);
export const metres = (m: number) => (m / D) * F * COVER;
export const OPEN = [0.05, 0.1, 0.1, 0.1, 0.12], POINT = [0.8, 0.05, 0.9, 0.9, 0.9], FIST = [0.9, 0.95, 0.95, 0.95, 0.95], RELAX = [0.3, 0.3, 0.35, 0.4, 0.4];
/** x, y: where the palm (or the index tip, or the closed pinch point) is, in window pixels */
export interface Pose extends Omit<HandPose, 'palm' | 'pinch'> { x: number; y: number; at?: 'palm' | 'index' | 'pinch'; pinch?: 0 | 1 | 2 | 3 | 4; amount?: number; /** 'pinch' is placed as if the fingers were closed this far (default 1) */ aim?: number }
export type Act = Pose | null | ((t: number) => Pose | null);

export class Player {
  readonly core = new TrackingCore(false); readonly audio = createFakeAudio(); readonly settings: Settings = { ...DEFAULT_SETTINGS, parallax: 0 }; readonly screen = screenInfo(14, W, H, 1440, 900);
  readonly music; readonly inside: any; time = 0; each: (() => void) | null = null; sigma = 1.5;
  private camera = 0; private readonly queue: { at: number; t: number; hands: RawHand[] }[] = []; private readonly shake: Record<Side, number[]> = { left: [0, 0], right: [0, 0] };
  constructor(inst: InstrumentName, private readonly fps = 30, private seed = 1) {
    this.seed = seed * 7919 + 13; this.core.view = 'ar'; this.core.configure(this.settings, this.screen);
    const camera = new THREE.PerspectiveCamera(); camera.position.z = 6; camera.updateMatrixWorld();
    this.music = createMusicMode(this.audio, { scene: new THREE.Scene(), camera, renderer: { getPixelRatio: () => 1 }, pulse() {} } as unknown as World); this.inside = this.music;
    this.music.instrument = inst; this.music.enter();
  }
  random(): number { let t = (this.seed += 0x6d2b79f5); t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }
  private noise(): number { return Math.sqrt(-2 * Math.log(this.random() + 1e-12)) * Math.cos(2 * Math.PI * this.random()); }
  private raw(side: Side, p: Pose): RawHand | null {
    const pts = new Float64Array(63), ref = new Float64Array(63), pose: HandPose = { palm: { x: 0, y: 0, z: 0 }, curl: p.curl, spread: p.spread, roll: p.roll, yaw: p.yaw, pitch: p.pitch ?? -0.15, pinch: p.pinch };
    synthesizeHand(side, pose, pts, p.amount ?? 1); synthesizeHand(side, pose, ref, p.aim ?? 1);
    const from = p.at === 'pinch' ? [4, 8] : p.at === 'index' ? [8] : []; let ax = 0, ay = 0, az = 0;
    for (const i of from) { ax += ref[i * 3] / from.length; ay += ref[i * 3 + 1] / from.length; az += ref[i * 3 + 2] / from.length; }
    const X = ((p.x - W / 2) / COVER) * (D + az * M) / F, Y = ((H / 2 - p.y) / COVER) * (D + az * M) / F, tr = this.shake[side];
    for (let k = 0; k < 2; k++) tr[k] = tr[k] * 0.75 + this.noise() * 0.001;
    const image = new Float32Array(63), world = new Float32Array(63), s = this.sigma; let seen = 0, palm = 0;
    for (let i = 0; i < 21; i++) {
      const d = D + pts[i * 3 + 2] * M, u = 0.5 - ((X + (pts[i * 3] - ax) * M + tr[0]) * F) / d / CW, v = 0.5 - ((Y + (pts[i * 3 + 1] - ay) * M + tr[1]) * F) / d / CH;
      if (u > 0 && u < 1 && v > 0 && v < 1) { seen++; if ([0, 5, 9, 13, 17].includes(i)) palm++; }
      image[i * 3] = u + (this.noise() * s) / CW; image[i * 3 + 1] = v + (this.noise() * s) / CH; image[i * 3 + 2] = ((pts[i * 3 + 2] - pts[2]) * M * F) / D / CW + (this.noise() * s * 2) / CW;
      for (let k = 0; k < 3; k++) world[i * 3 + k] = pts[i * 3 + k] * M * (k < 2 ? -1 : 1) + this.noise() * s * 0.0005 * (k < 2 ? 1 : 2);
    }
    return palm < 3 || seen < 9 ? null : { image, world, label: side, score: 0.95 };
  }
  async run(sec: number, left: Act, right: Act): Promise<void> {
    for (let k = 0, n = Math.round(sec / DT); k < n; k++) {
      const t = k * DT; this.time += DT;
      while (this.camera <= this.time) {
        const hands: RawHand[] = []; for (const [s, a] of [['left', left], ['right', right]] as const) { const p = typeof a === 'function' ? a(t) : a, h = p && this.raw(s, p); if (h) hands.push(h); }
        this.queue.push({ at: this.camera + (this.fps < 20 ? 0.09 : 0.045), t: this.camera, hands }); this.camera += 1 / this.fps;
      }
      while (this.queue.length && this.queue[0].at <= this.time) { const q = this.queue.shift()!; this.core.pushHands(q.hands, CW, CH, q.t * 1000, q.at * 1000); }
      this.core.update(DT, this.time * 1000); this.audio.tick(DT);
      this.music.update({ dt: DT, time: this.time, tracking: this.core.frame, settings: this.settings, screen: this.screen, audio: this.audio.analysis, uiCapture: { left: false, right: false }, view: 'ar', video: null } as FrameContext);
      this.each?.(); await Promise.resolve();
    }
  }
  args(name: string): unknown[][] { return this.audio.calls.filter(c => c.name === name).map(c => c.args); }
  strings(): any[] { return this.inside.strings.strings.filter((s: any) => !s.gone); }
}
