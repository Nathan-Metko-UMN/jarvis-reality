/** Scripted harness, driven through window.__m from dev/music-shots.mjs.
 *  ?view=room|ar  ?photo=<url> camera stand-in  ?fx=0..1 effects  ?audio=real uses the real engine. */
import { DEFAULT_SETTINGS, screenInfo } from '../src/core/settings';
import type { AudioEngine, FrameContext, InstrumentName, Side, ViewName } from '../src/core/types';
import { createMusicMode } from '../src/music';
import { fromStage } from '../src/music/mapping';
import { createSimTracker } from '../src/tracking';
import { synthesizeHand, type HandPose } from '../src/tracking/handModel';
import { createWorld } from '../src/world';
import { createFakeAudio } from './music-fake-audio';

const query = new URLSearchParams(location.search), real = query.get('audio') === 'real', view = (query.get('view') ?? 'ar') as ViewName;
const canvas = document.getElementById('scene') as HTMLCanvasElement;
const settings = { ...DEFAULT_SETTINGS, effects: +(query.get('fx') ?? DEFAULT_SETTINGS.effects), cameraDim: +(query.get('dim') ?? DEFAULT_SETTINGS.cameraDim) };
if (view === 'ar') settings.parallax = 0; // as main does
const screen = screenInfo(15, innerWidth, innerHeight, innerWidth, innerHeight);
const world = createWorld(canvas), sim = createSimTracker(), fake = createFakeAudio();
const audio: AudioEngine = real ? (await import('../src/audio')).createAudioEngine() : fake;
if (real) { audio.setVolume(0.8); await audio.start(); }
const music = createMusicMode(audio, world);
world.scene.add(music.root); world.setMode('music');
world.applySettings(settings); world.resize(innerWidth, innerHeight, screen);
sim.view = view; sim.configure(settings, screen); await sim.start();
music.enter();

/** A photo as the raw camera picture: a video fed from a canvas. The world mirrors it, so it is drawn mirrored here. */
async function camera(url: string): Promise<HTMLVideoElement> {
  const img = new Image(); img.src = url; await img.decode();
  const c = document.createElement('canvas'); c.width = 1280; c.height = 720;
  const g = c.getContext('2d')!, k = Math.max(1280 / img.width, 720 / img.height);
  const paint = () => { g.save(); g.translate(1280, 0); g.scale(-1, 1); g.drawImage(img, (1280 - img.width * k) / 2, 0, img.width * k, img.height * k); g.restore(); };
  const v = document.createElement('video'); v.muted = true; v.srcObject = c.captureStream(30); paint();
  const timer = setInterval(paint, 50); await v.play(); await new Promise(r => setTimeout(r, 200)); clearInterval(timer);
  return v;
}
const photo = query.get('photo');
const ctx: FrameContext = {
  dt: 0, time: 0, tracking: sim.frame, settings, screen, audio: audio.analysis, uiCapture: { left: false, right: false }, view, video: photo && view === 'ar' ? await camera(photo) : null,
};

const pts = new Float64Array(63), o = { x: 0, y: 0, z: 0 };
/** Hand whose pinch point (at: 'pinch') or palm lies on stage position x, y. */
function hand(side: Side, x: number, y: number, pose: Partial<HandPose> & { z?: number; at?: 'pinch' | 'palm' } = {}): HandPose {
  const { z = -2.5, at = pose.pinch ? 'pinch' : 'palm', ...rest } = pose, p: HandPose = { curl: [0.1, 0.1, 0.12, 0.15, 0.15], spread: 0.4, ...rest, palm: { x: 0, y: 0, z } };
  fromStage(x, y, z, screen, o);
  let dx = 0, dy = 0;
  if (at === 'pinch') { synthesizeHand(side, p, pts); dx = (pts[12] + pts[24]) / 2; dy = (pts[13] + pts[25]) / 2; }
  p.palm = { x: o.x - dx, y: o.y - dy, z };
  return p;
}
function step(dt: number) {
  ctx.dt = dt; ctx.time += dt;
  sim.update(dt, ctx.time * 1000);
  if (real) audio.update(dt); else fake.tick(dt);
  music.update(ctx); world.update(ctx);
}
type Script = (t: number, m: typeof api) => void;
const api = {
  music, world, audio, fake, sim, ctx, settings, hand, step,
  set(l: HandPose | null, r: HandPose | null) { sim.setHand('left', l); sim.setHand('right', r); },
  go(i: InstrumentName) { music.instrument = i; },
  /** run a script for `sec` seconds of scene time at 60 fps */
  async run(sec: number, fn: string) {
    const f = new Function('t', 'm', fn) as Script, t0 = performance.now();
    for (let t = 0; t < sec; t += 1 / 60) {
      f(t, api); step(1 / 60);
      if (real) await new Promise(r => setTimeout(r, Math.max(0, (t + 1 / 60) * 1000 - (performance.now() - t0)))); else if (((t * 60) | 0) % 6 === 0) await new Promise(r => setTimeout(r));
    }
  },
  /** CPU cost of the music mode alone and CPU + GPU cost of a whole frame */
  bench(n = 120) {
    const gl = world.renderer.getContext(), px = new Uint8Array(4), a = performance.now(); let cpu = 0;
    for (let i = 0; i < n; i++) { ctx.dt = 1 / 60; ctx.time += 1 / 60; sim.update(1 / 60, ctx.time * 1000); fake.tick(1 / 60); const s = performance.now(); music.update(ctx); cpu += performance.now() - s; world.update(ctx); }
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return { frameMs: (performance.now() - a) / n, musicCpuMs: cpu / n, calls: world.renderer.info.render.calls };
  },
};
Object.assign(window, { __m: api });
document.title = 'ready';
