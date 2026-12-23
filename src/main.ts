import { createPacer } from './core/pacer';
import { saveFile, unsavedTakes } from './core/save';
import { createSettings, screenInfo } from './core/settings';
import { createAuto3d, openedCamera } from './core/auto3d';
import type { FrameContext, Mode, ModeName, ScreenInfo, Settings, Tracker, ViewName } from './core/types';
import { createDiag, type Part } from './diag';
import { describeMachine, type HostInfo } from './diag/machine';
import { watchApp } from './diag/watch';
import { createTracker, createSimTracker } from './tracking';
import { createWorld } from './world';
import { createWorkspace } from './workspace';
import { createAudioEngine } from './audio';
import { createMusicMode } from './music';
import { createUI } from './ui';
import { stampedName } from './ui/tempo';
import { cameraEffects, maybeInLid, surelyInLid } from './tracking/camera';

const canvas = document.getElementById('scene') as HTMLCanvasElement;
const settings = createSettings();
const camera = createTracker();
const sim = createSimTracker();
let tracker: Tracker = sim;

/** The picture on the display. Window borders are the same on three sides; the rest of the height is the title bar. */
/** The window is on the screen of a laptop; and the camera may be the one in its frame. */
let panel = false, inLid = true, ownCamera = false;
const place = () => { const edge = (outerWidth - innerWidth) / 2, s = screen as Screen & { availLeft?: number; availTop?: number }; return { left: screenX + edge - (s.availLeft ?? 0), top: screenY + outerHeight - innerHeight - edge - (s.availTop ?? 0), lid: panel && inLid, elsewhere: !panel && ownCamera }; };
const measure = (): ScreenInfo =>
  screenInfo(settings.value.screenInches, innerWidth, innerHeight, screen.width, screen.height, place());
let placed = '';
let info = measure();

const world = createWorld(canvas);
const audio = createAudioEngine();
const workspace = createWorkspace(world);
const music = createMusicMode(audio, world);
const modes: Record<ModeName, Mode> = { workspace, music };
let mode: ModeName = 'workspace';
for (const m of Object.values(modes)) { world.scene.add(m.root); m.root.visible = false; }

const diag = createDiag({
  version: __APP_VERSION__, settings, save: saveFile,
  describe: () => describeMachine(world.renderer.getContext(), tracker, { ...camera.diagnostics, tilt: camera.head.tilt, aside: camera.head.aside }),
  probe: () => ({ drawing: world.diagnostics, mode, instrument: music.instrument, away: paused, delegate: camera.diagnostics.delegate, head: tracker === camera ? camera.head : sim.head }),
});
watchApp(diag, { camera, sim, music, workspace, ui: document.getElementById('ui')! });
camera.onRaw(diag.record);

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
  recenter: () => { const { x, y, z } = tracker.frame.head.eye; const did = tracker.recenter(); diag.event('recenter', { x, y, z, did, tilt: camera.head.tilt }); return did; },
  configure: (s, i) => { camera.configure(s, i); sim.configure(s, i); },
  onStatus: cb => { statusSubs.add(cb); return () => statusSubs.delete(cb); },
};

/** Browsers only allow sound after a user gesture; Electron allows it straight away. */
const wakeAudio = () => {
  asleep = false; quiet = 0;
  return audio.start().catch(err => {
    console.error('audio', err);
    ui.toast('Sound could not start. Check that a speaker or headphones are connected.', 'error');
  });
};
/** A silent audio engine still costs a tenth of a core, so it sleeps when nothing can be heard outside music mode. */
let asleep = true, quiet = 0;
const SLEEP_AFTER = 5; // seconds: the reverb has died away by then
function restAudio(dt: number) {
  const playing = audio.transport.running && (audio.drums.playing || audio.looper.tracks.some(t => t.state !== 'empty' && t.state !== 'muted'));
  if (playing || audio.capturing || audio.voice.state === 'on') { quiet = 0; if (asleep && playing) void wakeAudio(); }
  else if (mode === 'music' && !paused) quiet = 0;
  else if (!asleep && (quiet += dt) > SLEEP_AFTER) { asleep = true; void audio.suspend(); }
}

const viewFor = (): ViewName => (settings.value[mode === 'music' ? 'arMusic' : 'arWorkspace'] ? 'ar' : 'room');
/** In AR the camera picture is flat, so head parallax would slide holograms off the real hands. */
let effective: Readonly<Settings> = settings.value;

function setMode(next: ModeName) {
  if (next === mode && modes[mode].root.visible) return;
  if (!paused) { modes[mode].exit(); modes[mode].root.visible = false; }
  mode = next;
  if (!paused) { modes[mode].root.visible = true; modes[mode].enter(); }
  world.setMode(mode);
  applySettings();
  diag.event('mode', { to: mode });
  if (mode === 'music' && !paused) void wakeAudio();
}

// The mode lets go of the microphone and of held notes while the start screen covers it or the window is minimised.
let covered = false, hidden = false, paused = false;
/** What the start screen interrupted. A minimised window keeps beat, loops and recording: people listen while they do something else. */
let interrupted = { drums: false, clock: false };
function syncPause() {
  if (paused === (covered || hidden)) return;
  paused = !paused;
  if (paused) { modes[mode].exit(); modes[mode].root.visible = false; }
  else { modes[mode].root.visible = true; modes[mode].enter(); if (mode === 'music') void wakeAudio(); }
}
function suspend() {
  if (covered) return;
  covered = true; diag.event('suspend');
  interrupted = { drums: audio.drums.playing, clock: audio.transport.running };
  syncPause();
  audio.drums.playing = false; audio.transport.stop(); // silences the loops too and keeps them
}
function resume() {
  if (!covered) return;
  covered = false; diag.event('resume');
  if (interrupted.clock) audio.transport.start();
  audio.drums.playing = interrupted.drums;
  syncPause();
}
addEventListener('jarvis:hidden', () => { hidden = true; diag.event('window', { shown: false }); syncPause(); });
addEventListener('jarvis:shown', () => { if (hidden) { hidden = false; diag.event('window', { shown: true }); syncPause(); } });

/** pictures of the 3D scene per second */
let drawnFps = 0;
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
  quit: () => window.close(), version: __APP_VERSION__, suspend, resume, log: diag, pictureFps: () => drawnFps,
  head: () => (tracker === camera ? camera.head : sim.head),
});

const EFFECTS_SAID = new Set<string>();
let lookedAt: MediaStream | null = null;
camera.onStatus(s => {
  if (s.kind !== 'running') return;
  auto3d.camera();
  const stream = camera.video?.srcObject as MediaStream | null;
  if (stream && stream !== lookedAt) { lookedAt = stream; if (surelyInLid(stream) !== ownCamera) { ownCamera = !ownCamera; applySettings(); } void maybeInLid(stream).then(yes => { if (stream === lookedAt && yes !== inLid) { inLid = yes; applySettings(); } }); }
  const on = cameraEffects(camera.video?.srcObject as MediaStream | null).join(' and ');
  if (!on || EFFECTS_SAID.has(on)) return;
  EFFECTS_SAID.add(on); diag.event('camera-effects', { on });
  ui.toast(`Windows changes your camera picture (${on}), so the 3D view cannot follow your head correctly. Turn it off in Windows Settings > Bluetooth & devices > Cameras.`, 'error');
});

function applySettings() {
  info = measure();
  const view = viewFor();
  effective = view === 'ar' ? { ...settings.value, parallax: 0 } : settings.value;
  activeTracker.view = view;
  // Finding the arms costs more than hands and face together, and only the arm effects use them.
  camera.arms = mode === 'music' && settings.value.armFx;
  activeTracker.configure(effective, info);
  world.applySettings(effective);
  world.resize(innerWidth, innerHeight, info);
  audio.setVolume(settings.value.masterVolume);
  if (audio.transport.bpm !== settings.value.bpm) audio.transport.bpm = settings.value.bpm;
}
const auto3d = createAuto3d(settings, () => (tracker === camera && camera.status.kind === 'running' ? openedCamera(camera.video) : ''));
settings.subscribe(applySettings);
addEventListener('resize', applySettings);
addEventListener('jarvis:host', e => { const d = (e as CustomEvent<HostInfo | null>).detail; panel = d?.lid === true; auto3d.screen(d?.inches, panel); applySettings(); });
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
const pacer = createPacer();
let undrawn = 0, mark = 0, drawnCount = 0, drawnSince = 0;
const timed = (part: Part, fn: () => void) => { guard(part, fn); const t = performance.now(); diag.cost(part, t - mark); mark = t; };
function frame(now: number) {
  requestAnimationFrame(frame);
  mark = performance.now();
  ctx.dt = Math.min(0.1, Math.max(0, (now - last) / 1000)); last = now;
  ctx.time += ctx.dt;
  const spot = `${screenX} ${screenY}`; if (spot !== placed) { if (placed) applySettings(); placed = spot; } // moving a window tells nobody
  const load = tracker === camera ? camera.load() : null;
  timed('tracker', () => tracker.update(ctx.dt, now));
  ctx.tracking = tracker.frame; ctx.settings = effective; ctx.screen = info;
  ctx.view = tracker.view; ctx.video = tracker.video;
  timed('audio', () => { audio.update(ctx.dt); restAudio(ctx.dt); });
  ctx.audio = audio.analysis;
  timed('ui', () => ui.update(ctx));
  ctx.uiCapture = ui.capture;
  timed('mode', () => { if (!paused) modes[mode].update(ctx); });
  guard('world', () => world.setLoad(load));
  undrawn += ctx.dt;
  const draw = pacer.shouldDraw(now, load?.loading ?? false);
  if (draw) {
    const dt = ctx.dt;
    ctx.dt = Math.min(0.1, undrawn); undrawn = 0;
    timed('world', () => world.update(ctx));
    ctx.dt = dt; drawnCount++;
  }
  if (now - drawnSince >= 1000) { drawnFps = (drawnCount * 1000) / (now - drawnSince); drawnCount = 0; drawnSince = now; }
  diag.frame(now, ctx, draw ? world.diagnostics.eye : null, load);
}
requestAnimationFrame(frame);
addEventListener('beforeunload', () => { diag.close(); camera.stop(); });

/** Called by electron/main.cjs when the window is about to close. */
const closingApi = {
  /** true: something must be saved first */
  closing() { if (audio.capturing || unsavedTakes.size) return true; diag.close(); return false; },
  async finish() {
    try {
      if (audio.capturing) unsavedTakes.add(await audio.stopCapture());
      for (const take of [...unsavedTakes]) await saveFile(take, stampedName(new Date()));
      diag.close();
      return true;
    } catch (e) { console.error('recording', e); return false; }
  },
  stay() { ui.toast('The recording is not saved yet. It is tried again when you close the app.', 'error'); },
};

// Used by the end-to-end tests and handy in dev tools.
Object.assign(window, { __jarvisHost: closingApi, __jarvis: { diag, sim, camera, world, audio, workspace, music, settings, ui, ctx, setMode, startMouseMode, startCamera, suspend, resume, get paused() { return paused; } } });
