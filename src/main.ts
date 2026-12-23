import { createSettings, screenInfo } from './core/settings';
import type { FrameContext, Mode, ModeName, ScreenInfo, Settings, Tracker, ViewName } from './core/types';
import { createTracker, createSimTracker } from './tracking';
import { createWorld } from './world';
import { createWorkspace } from './workspace';
import { createAudioEngine } from './audio';
import { createMusicMode } from './music';
import { createUI } from './ui';

const canvas = document.getElementById('scene') as HTMLCanvasElement;
const settings = createSettings();
const camera = createTracker();
const sim = createSimTracker();
let tracker: Tracker = sim;

const measure = (): ScreenInfo =>
  screenInfo(settings.value.screenInches, innerWidth, innerHeight, screen.width, screen.height);
let info = measure();

const world = createWorld(canvas);
const audio = createAudioEngine();
const workspace = createWorkspace(world);
const music = createMusicMode(audio, world);
const modes: Record<ModeName, Mode> = { workspace, music };
let mode: ModeName = 'workspace';
for (const m of Object.values(modes)) { world.scene.add(m.root); m.root.visible = false; }

// Whichever tracker is live; the UI and modes never need to know about the switch.
const statusSubs = new Set<(s: Tracker['status']) => void>();
for (const t of [camera, sim]) t.onStatus(s => { if (t === tracker) statusSubs.forEach(cb => cb(s)); });
const activeTracker: Tracker = {
  get status() { return tracker.status; },
  get frame() { return tracker.frame; },
  get video() { return tracker.video; },
  get view() { return tracker.view; },
  set view(v) { camera.view = v; sim.view = v; },
  start: id => tracker.start(id),
  stop: () => tracker.stop(),
  listCameras: () => camera.listCameras(),
  update: (dt, now) => tracker.update(dt, now),
  recenter: () => tracker.recenter(),
  configure: (s, i) => { camera.configure(s, i); sim.configure(s, i); },
  onStatus: cb => { statusSubs.add(cb); return () => statusSubs.delete(cb); },
};

/** Browsers only allow sound after a user gesture; Electron allows it straight away. */
const wakeAudio = () => audio.start().catch(err => {
  console.error('audio', err);
  ui.toast('Sound could not start. Check that a speaker or headphones are connected.', 'error');
});

const viewFor = (): ViewName => (settings.value[mode === 'music' ? 'arMusic' : 'arWorkspace'] ? 'ar' : 'room');
/** In AR the camera picture is flat, so head parallax would slide holograms off the real hands. */
let effective: Readonly<Settings> = settings.value;

function setMode(next: ModeName) {
  if (next === mode && modes[mode].root.visible) return;
  modes[mode].exit(); modes[mode].root.visible = false;
  mode = next;
  modes[mode].root.visible = true; modes[mode].enter();
  world.setMode(mode);
  applySettings();
  if (mode === 'music') void wakeAudio();
}

let detachMouse: (() => void) | null = null;
async function startCamera(deviceId?: string) {
  detachMouse?.(); detachMouse = null;
  if (tracker !== camera) { tracker.stop(); tracker = camera; }
  await camera.start(deviceId || settings.value.cameraId || undefined);
}
function startMouseMode() {
  camera.stop();
  tracker = sim;
  detachMouse ??= sim.attachMouse(canvas);
  void sim.start();
}
const toggleFullscreen = () => {
  void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
};

const ui = createUI({
  root: document.getElementById('ui')!, settings, tracker: activeTracker, audio, workspace, music,
  getMode: () => mode, setMode, startCamera, startMouseMode, toggleFullscreen,
  quit: () => window.close(), version: __APP_VERSION__,
});

function applySettings() {
  info = measure();
  const view = viewFor();
  effective = view === 'ar' ? { ...settings.value, parallax: 0 } : settings.value;
  activeTracker.view = view;
  activeTracker.configure(effective, info);
  world.applySettings(effective);
  world.resize(innerWidth, innerHeight, info);
  audio.setVolume(settings.value.masterVolume);
  if (audio.transport.bpm !== settings.value.bpm) audio.transport.bpm = settings.value.bpm;
}
settings.subscribe(applySettings);
addEventListener('resize', applySettings);
applySettings();
setMode('workspace');
addEventListener('pointerdown', () => { if (mode === 'music') void wakeAudio(); });

const ctx: FrameContext = {
  dt: 0, time: 0, tracking: tracker.frame, settings: settings.value, screen: info,
  audio: audio.analysis, uiCapture: ui.capture, view: 'room', video: null,
};
let last = performance.now();
const failures = new Map<string, number>();
/** One broken subsystem must not freeze the picture: report it once a second and keep rendering. */
function guard(name: string, fn: () => void) {
  try { fn(); } catch (err) {
    const now = performance.now();
    if (now - (failures.get(name) ?? -1e9) > 1000) { failures.set(name, now); console.error(`[${name}]`, err); }
  }
}
function frame(now: number) {
  requestAnimationFrame(frame);
  ctx.dt = Math.min(0.1, Math.max(0, (now - last) / 1000)); last = now;
  ctx.time += ctx.dt;
  guard('tracker', () => tracker.update(ctx.dt, now));
  ctx.tracking = tracker.frame; ctx.settings = effective; ctx.screen = info;
  ctx.view = tracker.view; ctx.video = tracker.video;
  guard('audio', () => audio.update(ctx.dt));
  ctx.audio = audio.analysis;
  guard('ui', () => ui.update(ctx));
  ctx.uiCapture = ui.capture;
  guard('mode', () => modes[mode].update(ctx));
  guard('world', () => world.update(ctx));
}
requestAnimationFrame(frame);
addEventListener('beforeunload', () => { camera.stop(); });

// Used by the end-to-end tests and handy in dev tools.
Object.assign(window, { __jarvis: { sim, camera, world, audio, workspace, music, settings, ui, ctx, setMode, startMouseMode, startCamera } });
