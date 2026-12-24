/**
 * The app without its window: the real tracking, workspace, music mode and air pointer, wired up like src/main.ts, with
 * a virtual clock, a virtual person and a camera that makes mistakes. This is the only file that knows how the app is put
 * together: when an interface in src changes, change it here.
 */
import * as THREE from 'three';
import { createFakeAudio } from '../../dev/music-fake-audio';
import { effectiveEye, NEUTRAL_EYE, projectToScreen, unprojectFrom } from '../../src/core/projection';
import { DEFAULT_SETTINGS, screenInfo } from '../../src/core/settings';
import type { FrameContext, HandState, InstrumentName, LoopState, ModeName, MusicMode, Settings, Side, Vec3, ViewName, World } from '../../src/core/types';
import { createMusicMode } from '../../src/music';
import { TrackingCore } from '../../src/tracking/core';
import { AirLayer } from '../../src/ui/airdom';
import { createLoopBox } from '../../src/ui/loopbox';
import { Swipes } from '../../src/ui/swipe';
import { createWorkspace } from '../../src/workspace';
import { El, installDom } from './fakedom';
import type { Shape, V3 } from './hand';
import layout from './layout.json';
import { Person, type Hand, type Traits } from './person';
import { Rng } from './rng';
import { CH, CW, FOV, Sensor, face, perfect, useLens, type Condition } from './sensor';

export const W = layout.width, H = layout.height, SIDES: readonly Side[] = ['left', 'right'];
const clock = { t: 0 };
installDom(W, H, () => clock.t * 1000);
// A 14 inch laptop panel; the window is a little lower than the screen.
export const SCREEN = screenInfo(14, W, H, 1440, 900, { left: 0, top: 0, lid: true });

const makeWorld = () => {
  const camera = new THREE.PerspectiveCamera(); camera.position.z = 6; camera.updateMatrixWorld();
  return { scene: new THREE.Scene(), camera, pulse() {}, setMode() {}, update() {}, resize() {}, applySettings() {}, setLoad() {}, dispose() {} } as unknown as World;
};
/** What the rig reads of a model in the room. */
export interface Item { position: THREE.Vector3; quaternion: THREE.Quaternion; readonly size: number; half: THREE.Vector3; velocity: THREE.Vector3; spin: THREE.Vector3; explode: number; hovered: boolean; held: number; style: string; place(p: THREE.Vector3, q: THREE.Quaternion, s: number): void; setStyle(s: string): void; stopGlide(): void }
type Shop = ReturnType<typeof createWorkspace> & { bodies: Item[] };
let shop: Shop | null = null, size = 1;
/** One workspace with one model serves every trial of this process: building a model is the slow part. */
export async function openWorkspace(): Promise<Shop> {
  if (shop) return shop;
  const s = createWorkspace(makeWorld()) as unknown as Shop;
  s.enter();
  for (let i = 0; i < 400 && !s.bodies.length; i++) await new Promise((r) => setTimeout(r, 5));
  if (!s.bodies.length) throw new Error('The sample model did not load.');
  size = s.bodies[0].size;
  return (shop = s);
}

export interface Event { t: number; what: string; side?: Side; [k: string]: unknown }
/** What a person does, as a coroutine: every yield is a number of seconds to let pass. */
export type Act = Generator<number, void, void>;
export type Target = 'touch' | 'cursor' | 'fist' | 'index';
export interface Setup { mode: ModeName; view: ViewName; cond: Condition; who: Traits; seed: number; instrument?: InstrumentName; settings?: Partial<Settings>; noisy?: boolean }

export class App {
  readonly rng: Rng; readonly me: Person; readonly core = new TrackingCore(false); readonly sensor: Sensor;
  readonly settings: Settings; readonly view: ViewName; readonly mode: ModeName; readonly events: Event[] = [];
  readonly music: MusicMode | null = null; readonly audio = createFakeAudio(); readonly item: Item | null = null;
  readonly targets: { name: string; kind: string; edge: string; el: El; x: number; y: number; w: number; h: number }[] = [];
  readonly loops = Array.from({ length: 6 }, () => ({ state: 'empty' as LoopState, volume: 0.8, bars: 2, progress: 0, peaks: new Float32Array(64), canUndo: false }));
  private readonly swipes = new Swipes(); private readonly air: AirLayer; private readonly loopBox: ReturnType<typeof createLoopBox> | null = null; private readonly off: (() => void)[] = [];
  private readonly queue: { at: number; run: () => void }[] = []; private nextLook: number; private looks = 0; private readonly start: number;
  private readonly head = { x: 0, y: 0, d: 0 }; private readonly joints = { left: new Float64Array(63), right: new Float64Array(63) };
  private readonly ctx: FrameContext; private readonly cond: Condition; private calls = 0;
  /** runs after every drawn frame */
  readonly watch: ((dt: number) => void)[] = [];

  constructor(setup: Setup) {
    const { cond, who, seed } = setup;
    useLens(cond.lens); this.rng = new Rng(seed); this.cond = cond; this.view = setup.view; this.mode = setup.mode;
    // Each trial starts well after the one before, so that no state of the reused workspace is still running.
    clock.t += 10; this.start = clock.t;
    this.me = new Person(who, this.rng, clock); this.sensor = new Sensor(new Rng(seed + 77), setup.noisy ?? !cond.ideal);
    const s: Settings = { ...DEFAULT_SETTINGS, screenInches: 14, cameraFov: FOV, seenIntro: true, arMusic: setup.view === 'ar', arWorkspace: setup.view === 'ar', ...setup.settings };
    this.settings = setup.view === 'ar' ? { ...s, parallax: 0 } : s;
    this.core.view = setup.view; this.core.configure(this.settings, SCREEN);
    if ('autoCenter' in this.core.head) this.core.head.autoCenter = true;
    this.head.d = who.distance + 0.1;
    // Somebody has been sitting there for a moment before the first hand comes up.
    for (let i = 30; i > 0; i--) { const ms = clock.t * 1000 - i * 40; this.core.pushFace(face(0, 0.01, this.head.d, this.rng), CW, CH, ms); this.core.update(0.04, ms); }
    this.nextLook = clock.t + this.rng.u() / cond.rate;

    const root = new El(); this.air = new AirLayer(root as unknown as HTMLElement, () => ({ querySelectorAll: () => this.targets.map((t) => t.el) }) as unknown as HTMLElement, () => {});
    if (setup.mode === 'music') {
      const looper = {
        tracks: this.loops,
        toggle: (i: number) => { const t = this.loops[i]; this.note('loop tap', { i }); t.state = t.state === 'playing' ? 'muted' : 'playing'; },
        overdub: (i: number) => this.note('loop overdub', { i }), clear: (i: number) => { this.note('loop clear', { i }); this.loops[i].state = 'empty'; },
        undo: (i: number) => this.note('loop undo', { i }), setVolume: (i: number, v: number) => { this.loops[i].volume = v; this.note('loop volume', { i, v }); },
      };
      this.loopBox = createLoopBox({ layoutChanged() {}, deps: { audio: this.audio } } as never, looper as never);
    }
    const faces = this.loopBox ? find(this.loopBox.el as unknown as El, 'face') : [];
    let loop = 0;
    for (const t of layout[setup.mode]) {
      const el = t.name.startsWith('Loop') && faces[loop] ? faces[loop++] : new El('button');
      el.rect = t; el.edge = t.edge; if (!el.dataset.air) el.dataset.air = 'button';
      el.addEventListener('click', () => this.note('click', { name: t.name }));
      this.targets.push({ ...t, el });
    }
    if (setup.mode === 'music') {
      const world = makeWorld(); (world as { renderer: unknown }).renderer = { getPixelRatio: () => 1 };
      this.music = createMusicMode(this.audio, world); this.music.instrument = setup.instrument ?? 'strings'; this.music.enter();
      this.off.push(this.music.onInstrument((i) => this.note('instrument', { i })));
    } else {
      if (!shop) throw new Error('openWorkspace() first');
      const w = shop; if (!w.bodies.length) w.undo(); // the attempt before threw it away
      const m = w.bodies[0]; this.item = m;
      w.exit(); w.enter(); m.stopGlide(); m.velocity.set(0, 0, 0); m.spin.set(0, 0, 0); m.explode = 0; if (m.style !== 'original') m.setStyle('original');
      m.place(new THREE.Vector3(0, 0, -3.5), new THREE.Quaternion(), size * this.rng.pick([1, 0.6])); w.select?.((w.items()[0]).id);
      this.off.push(w.on('grab', (d: { side: Side; hands: number }) => this.note('grab', { side: d.side, hands: d.hands })), w.on('release', (d: { side: Side; thrown: boolean }) => this.note('release', { side: d.side, thrown: d.thrown, v: m.velocity.toArray() })),
        w.on('change', (d: { reason: string }) => { if (['style', 'explode', 'remove'].includes(d.reason)) this.note(d.reason); }));
    }
    this.ctx = { dt: 0, time: 0, tracking: this.core.frame, settings: this.settings, screen: SCREEN, audio: this.audio.analysis, view: this.view, video: null, uiCapture: this.air.capture };
  }
  /** seconds since the trial began */
  get t() { return clock.t - this.start; }
  /** where the ring of this hand is drawn, px */
  ring(s: Side): [number, number] { const p = (this.air as unknown as { pointers: Record<Side, { x: number; y: number }> }).pointers[s]; return [p.x, p.y]; }
  get capture() { return this.air.capture; }
  hand(s: Side): HandState { return this.core.frame.hands[s]; }
  note(what: string, more: Record<string, unknown> = {}) { this.events.push({ t: this.t, what, ...more }); }
  count(what: string, from = 0, to = Infinity) { return this.events.filter((e) => e.what === what && e.t >= from && e.t <= to).length; }
  first(what: string, from = 0) { return this.events.find((e) => e.what === what && e.t >= from); }
  place(name: string) { const t = this.targets.find((x) => x.name.startsWith(name)); if (!t) throw new Error(`No control "${name}"`); return t; }
  /** window pixels where the user sees a point of the room */
  px(p: Vec3): [number, number] { const e = effectiveEye(this.core.frame.head.eye, this.settings.parallax), q = projectToScreen(p, e, SCREEN); return [q.x * W, q.y * H]; }

  /** Lets the person do `act` and runs the app until they are done, plus `after` seconds. */
  async run(act: Act, after = 0) { await this.runAll([act], after); }
  async runAll(acts: Act[], after = 0) {
    const live = acts.map((act) => ({ act, wake: clock.t })); let left = after, n = 0;
    while (left > 0 || live.length) {
      for (let i = live.length - 1; i >= 0; i--) while (live[i] && clock.t >= live[i].wake - 1e-9) {
        const r = live[i].act.next();
        if (r.done) { live.splice(i, 1); break; }
        live[i].wake = Math.max(live[i].wake, clock.t - 0.05) + Math.max(0, r.value);
      }
      const dt = this.frame(); if (!live.length) left -= dt;
      if (this.mode === 'music' && ++n % 4 === 0) await Promise.resolve();
      if (this.t > 200) throw new Error('A trial never ended.');
    }
  }

  private frame(): number {
    const { cond, rng, core } = this;
    // Frames are not evenly spaced either, and now and then one takes twice as long.
    const dt = ((rng.chance(0.015) ? 2 : 1) * rng.between(0.94, 1.06)) / cond.app;
    clock.t += dt;
    const now = clock.t * 1000;
    while (this.nextLook <= clock.t) { this.look(this.nextLook); this.nextLook += rng.between(0.9, 1.1) / cond.rate; }
    this.queue.sort((a, b) => a.at - b.at);
    while (this.queue.length && this.queue[0].at <= now) this.queue.shift()!.run();
    core.update(dt, now);
    const c = this.ctx; c.dt = Math.min(0.1, dt); c.time += c.dt;
    this.audio.tick(c.dt);
    this.air.update(c, { kind: 'running', fps: cond.rate, latencyMs: cond.delay[0] });
    this.loopBox?.update(this.audio.analysis, false);
    const sw = this.swipes.update(core.frame.hands, c.dt, this.mode === 'workspace', this.air.capture);
    if (sw) this.note('swipe', { kind: sw.what, dir: sw.dir, side: sw.hand, cm: Math.round(sw.travel * 100), ms: Math.round(sw.seconds * 1000) });
    if (this.music) { this.music.update(c); this.hear(); } else shop!.update(c);
    for (const w of this.watch) w(dt);
    return dt;
  }
  /** Sounds the instruments asked for since the last frame become events. */
  private hear() {
    const { calls } = this.audio;
    if (calls.length < this.calls) this.calls = 0;
    for (; this.calls < calls.length; this.calls++) {
      const { name, args } = calls[this.calls];
      if (name === 'pluck') this.note('pluck', args[0] as object as Record<string, unknown>); else if (name === 'hit') this.note('hit', { drum: args[0], v: args[1] });
      else if (name === 'playing' || name === 'generate') this.note(name, { v: args[0] });
    }
  }
  /** One picture: taken now, looked at by the models, and delivered later. */
  private look(t: number) {
    const { rng, me, core, sensor } = this, seen: { side: Side; joints: Float64Array }[] = [], ms = t * 1000;
    for (const h of [me.left, me.right]) if (h.up) seen.push({ side: h.side, joints: h.joints(this.joints[h.side], t) });
    const hands = sensor.look(seen, t), late = Math.max(12, this.cond.delay[0] + this.cond.delay[1] * rng.g()), at = Math.max(ms + late, (this.queue.at(-1)?.at ?? 0) + 0.1);
    this.queue.push({ at, run: () => core.pushHands(hands, CW, CH, ms, at) });
    if (this.looks++ % 2 === 0) {
      const h = this.head, k = 0.15, s = t - this.start;
      h.x += (0.02 * Math.sin(s * 0.5) - h.x) * k; h.y += (0.01 + 0.006 * Math.sin(s * 0.8) - h.y) * k;
      const f = face(h.x, h.y, h.d, rng);
      this.queue.push({ at: at + 0.05, run: () => core.pushFace(f, CW, CH, ms) });
    }
  }
  end() { for (const f of this.off) f(); this.air.dispose(); if (this.music) { this.music.exit(); this.music.dispose(); } }

  // ── what a practised user knows: where to put the hand so that it shows up at a place on the screen ──
  /** The app's answer to a steady, perfectly seen hand. */
  private imagine(h: Hand, at: V3, shape: Shape, what: Target): { px: number; py: number; z: number } {
    const core = new TrackingCore(false); core.view = this.view; core.configure(this.settings, SCREEN); core.reach?.copy(this.core.reach);
    const j = h.imagine(new Float64Array(63), at, shape);
    // Only its settled answer counts, so the filters are given time.
    for (let i = 0; i < 14; i++) { core.pushHands([perfect({ side: h.side, joints: j })], CW, CH, 1000 + i * 33, 1010 + i * 33); core.update(0.033, 1012 + i * 33); }
    const s = core.frame.hands[h.side]; if (!s.present) return { px: NaN, py: NaN, z: 0 };
    const p = what === 'fist' ? s.palm : what === 'index' ? s.points[8] : s.pinchPoint, glass = projectToScreen(p, NEUTRAL_EYE, SCREEN);
    // This hand was placed for somebody straight ahead; the real one is placed for where the user sits.
    const room = this.view === 'ar' ? p : unprojectFrom(effectiveEye(this.core.head.seat, this.settings.parallax), (glass.x - 0.5) * SCREEN.width, (0.5 - glass.y) * SCREEN.height, p.z, { x: 0, y: 0, z: 0 });
    const q = projectToScreen(room, effectiveEye(this.core.frame.head.eye, this.settings.parallax), SCREEN);
    return { px: q.x * W, py: q.y * H, z: p.z };
  }
  private readonly gain: Record<Side, [number, number]> = { left: [0.0004, -0.0004], right: [0.0004, -0.0004] };
  /** Hand position (metres) at which its touching fingertips, the point between the open ones ('cursor'), its index tip,
   *  or the palm of its fist appear at x, y. */
  aim(h: Hand, x: number, y: number, what: Target = 'touch', dist = h.goal[2]): V3 {
    h.anchor(what === 'fist' ? 'palm' : what === 'cursor' ? 'touch' : what);
    const shape: Shape = what === 'fist' ? { curl: [1, 1, 1, 1, 1], spread: 0.3, touch: [0, 0, 0, 0] } : what === 'index' ? { curl: [0.6, 0.05, 0.8, 0.85, 0.85], spread: 0.3, touch: [0, 0, 0, 0] } : what === 'cursor' ? h.plannedShape() : h.plannedShape(1);
    const at: V3 = [h.goal[0], h.goal[1], dist], g = this.gain[h.side];
    // Within the picture, or there is nothing to learn from.
    at[0] = Math.max(-0.45, Math.min(0.45, at[0])) * 0.8; at[1] = Math.max(-0.15, Math.min(0.12, at[1]));
    let was = this.imagine(h, at, shape, what);
    for (let i = 0; i < 7; i++) {
      if (was.px !== was.px) { at[0] *= 0.8; at[1] *= 0.8; was = this.imagine(h, at, shape, what); continue; }
      const ex = x - was.px, ey = y - was.py; if (Math.hypot(ex, ey) < 3) break;
      const lim = (v: number) => Math.max(-0.25, Math.min(0.25, v)), dx = lim(ex * g[0]), dy = lim(ey * g[1]);
      at[0] += dx; at[1] += dy;
      const now = this.imagine(h, at, shape, what);
      if (now.px !== now.px) { at[0] -= dx / 2; at[1] -= dy / 2; was = this.imagine(h, at, shape, what); continue; }
      if (Math.abs(dx) > 0.004 && (now.px - was.px) / dx > 100) g[0] = dx / (now.px - was.px);
      if (Math.abs(dy) > 0.004 && (now.py - was.py) / dy < -100) g[1] = dy / (now.py - was.py);
      was = now;
    }
    return at;
  }
  /** metres of hand for one window pixel, after aim() */
  scale(s: Side) { return this.gain[s]; }
}
const find = (e: El, name: string, out: El[] = []): El[] => { if (e.classList.contains(name)) out.push(e); for (const c of e.children) find(c, name, out); return out; };
export const resetClock = () => { clock.t = 0; };
