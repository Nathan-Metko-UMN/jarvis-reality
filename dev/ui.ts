/** UI harness: fake tracker, audio, workspace and music, driven from tests through window.t. */
import { createUI } from '../src/ui';
import { createSettings, screenInfo } from '../src/core/settings';
import type { InstrumentName, VoiceInput, ArmState, FrameContext, HandState, LoopTrackInfo, ModeName, PinchState, Side, Tracker, TrackerStatus, WorkspaceItemInfo } from '../src/core/types';

const q = new URLSearchParams(location.search);
const mem = new Map<string, string>();
const settings = createSettings({ getItem: k => mem.get(k) ?? null, setItem: (k, v) => { mem.set(k, v); } });
settings.set({ seenIntro: !q.has('intro') });
const log: string[] = [];
const say = (s: string) => { log.push(s); };

const v3 = (x = 0, y = 0, z = 0) => ({ x, y, z });
const pinch = (): PinchState => ({ strength: 0, down: false, pressed: false, released: false, heldFor: 0 });
const HANDPTS = [[0, 0], [-.35, .25], [-.6, .5], [-.75, .75], [-.85, .95], [-.3, .85], [-.38, 1.25], [-.42, 1.5], [-.45, 1.7], [0, .9], [0, 1.35], [0, 1.65], [0, 1.88], [.25, .85], [.3, 1.25], [.33, 1.5], [.35, 1.7], [.48, .72], [.6, 1.02], [.66, 1.2], [.7, 1.38]];
const hand = (side: Side): HandState => ({
  side, present: false, appeared: false, vanished: false, confidence: 1, points: HANDPTS.map(([x, y]) => v3(side === 'left' ? -x : x, y, -2.5)),
  palm: v3(0, 0, -2.5), velocity: v3(), pinchPoint: v3(), cursor: { x: .5, y: .5 }, rotation: { x: 0, y: 0, z: 0, w: 1 }, roll: 0,
  curl: [0, 0, 0, 0, 0], extended: [true, true, true, true, true], tap: [0, 0, 0, 0, 0], spread: .3, openness: 1,
  pinch: [pinch(), pinch(), pinch(), pinch()], gesture: 'open', gestureHeld: 0,
});
const arm = (l: boolean): ArmState => ({ present: false, extension: .5, raise: 0, elbow: 2, joints: l ? [v3(.36, .72), v3(.24, .88), v3(.2, .6)] : [v3(.64, .72), v3(.77, .88), v3(.8, .6)] });
const frame = {
  timestamp: 0, frameId: 0, hands: { left: hand('left'), right: hand('right') }, arms: { left: arm(true), right: arm(false) },
  head: { present: false, eye: v3(0, 0, 6), yaw: 0, pitch: 0, roll: 0, mouthOpen: 0, smile: 0, browRaise: 0, blink: false },
};
let status: TrackerStatus = { kind: 'idle' };
const tracker: Tracker = {
  get status() { return status; }, frame, video: null, start: async () => {}, stop() {}, update() {}, configure() {}, onStatus: () => () => {},
  listCameras: async () => [{ id: 'a', label: 'Integrated Camera (04f2:b7e8)' }, { id: 'b', label: 'Logitech BRIO' }],
  view: 'room', recenter: () => say('recenter'),
};

const track = (state: LoopTrackInfo['state'], bars: number, volume: number, progress: number, s: number): LoopTrackInfo =>
  ({ state, bars, volume, progress, level: .5, peaks: Float32Array.from({ length: 64 }, (_, i) => Math.abs(Math.sin(i * s) * Math.cos(i * .31 * s)) * (1 - (i % 16) / 22)) });
const tracks = [track('playing', 4, .8, .4, .9), track('muted', 1, .7, .2, 2.2), track('overdub', 4, 1, .4, .5), track('recording', 4, 1, .55, 1.1), track('armed', 2, 1, 0, 1.7), track('empty', 4, 1, 0, 1)];
if (!q.has('busy')) tracks.forEach((t, i) => { t.state = i ? 'empty' : q.has('empty') ? 'empty' : 'playing'; });
const pattern = Array.from({ length: 8 }, () => new Float32Array(16));
const drums = {
  pattern, styles: ['House', 'Hip-hop', 'Techno', 'Breakbeat'], playing: false, step: -1, hit() {}, onHit: () => () => {},
  setStep(l: number, s: number, v: number) { pattern[l][s] = v; say(`step ${l} ${s} ${v}`); },
  generate(d: number, s: number) { say(`generate ${d} ${s}`); pattern.forEach((p, l) => p.forEach((_, i) => { p[i] = ((l === 0 && i % 4 === 0) || (l === 1 && i % 8 === 4) || (l === 2 && i % 2 === 0) || (l === 5 && i % 7 === 3)) ? .5 + d / 2 : 0; })); },
  clear() { pattern.forEach(p => p.fill(0)); say('drums.clear'); },
};
const analysis = { bands: new Float32Array(64), waveform: new Float32Array(512), level: .4, bass: .4, mid: .3, treble: .2, beatPhase: 0, barPhase: 0, beat: false };
const transport = { running: false, bpm: 100, nextBeat: () => 0, nextBar: () => 0, nextSixteenth: () => 0, positionBars: () => clock / 2.4, start() { this.running = true; say('transport.start'); }, stop() { this.running = false; say('transport.stop'); }, onStep: () => () => {} };
const voice: VoiceInput = {
  state: 'on', level: .4, pitch: 57, feedback: false, start: async id => say(`voice.start ${id ?? ''}`), stop() {}, set() {},
  listInputs: async () => [{ id: '', label: 'Microphone Array (Intel Smart Sound)' }, { id: 'h', label: 'Headset (WH-1000XM5)' }],
};
const audio: any = {
  voice, bandGains: new Float32Array(8), setBand(i: number, v: number) { this.bandGains[i] = v; },
  ready: true, start: async () => say('audio.start'), transport, drums, analysis, capturing: false,
  looper: {
    tracks, bars: 4, toggle: (i: number) => say(`toggle ${i}`), overdub: (i: number) => say(`overdub ${i}`), clear: (i: number) => { say(`clear ${i}`); }, undo: (i: number) => say(`undo ${i}`),
    setVolume: (i: number, v: number) => { tracks[i].volume = v; say(`volume ${i} ${v.toFixed(2)}`); }, clearAll: () => say('clearAll'), update() {},
  },
  startCapture() { this.capturing = true; say('capture'); }, async stopCapture() { this.capturing = false; say('captured'); return new Blob(['x'], { type: 'audio/wav' }); },
};

const items: WorkspaceItemInfo[] = [];
const subs: Record<string, Set<(d: any) => void>> = {};
const fire = (e: string, d?: any) => subs[e]?.forEach(f => f(d));
const add = (name: string, triangles = 1234) => { items.forEach(i => { i.selected = false; }); items.push({ id: String(Math.random()), name, triangles, selected: true, explode: 0 }); fire('change'); };
const workspace: any = {
  name: 'workspace', items: () => items, select(id: string | null) { items.forEach(i => { i.selected = i.id === id; }); fire('change'); },
  async loadFiles(f: File[]) { say('load ' + f.map(x => x.webkitRelativePath || x.name).join(',')); }, addSample: (k: string) => { say('sample ' + k); add(k); },
  removeSelected() { say('remove'); const i = items.findIndex(x => x.selected); if (i >= 0) items.splice(i, 1); fire('change'); }, duplicateSelected: () => say('duplicate'), resetSelected: () => say('reset'),
  cycleStyle: () => say('style'), setExplode: (v: number) => { items.forEach(i => { if (i.selected) i.explode = v; }); say(`explode ${v}`); }, undo: () => say('undo'), on(e: string, cb: any) { (subs[e] ??= new Set()).add(cb); return () => subs[e].delete(cb); },
};
let mode: ModeName = 'workspace', clock = 0;
const HINTS: Partial<Record<InstrumentName, string>> = { strings: 'Pinch with both hands close together and pull apart to hang a string, then brush a finger through it.', voice: 'Sing, and pull your hands apart for echo' };
const music: any = {
  name: 'music', instrument: 'strings' as InstrumentName, read: '', onInstrument: () => () => {}, readout: () => music.read, hint: () => HINTS[music.instrument as InstrumentName] ?? 'Hold up fingers to choose a chord',
  tunings: ['Empty', 'Five strings', 'Minor pentatonic', 'Open E', 'Harp', 'Bass + lead'], loadTuning: (i: number) => say(`tuning ${i}`), clearStrings: () => say('clearStrings'), retryMicrophone: () => say('retryMicrophone'),
};
let outcome: TrackerStatus = { kind: 'running', fps: 30, latencyMs: 41 };

const ui = createUI({
  root: document.getElementById('ui')!, settings, tracker, audio, workspace, music, version: '0.1.0',
  getMode: () => mode, setMode: m => { mode = m; say('mode ' + m); backdrop(); },
  startCamera: async () => { say('startCamera'); status = { kind: 'loading', message: 'Loading hand model (GPU)' }; if (!q.has('hang')) { await new Promise(r => setTimeout(r, 60)); status = outcome; if (outcome.kind === 'error') throw new Error(outcome.message); } },
  startMouseMode: () => { status = { kind: 'simulated' }; say('mouse'); }, toggleFullscreen: () => say('fullscreen'), quit: () => say('quit'),
  suspend: () => say('suspend'), resume: () => say('resume'),
  log: { event: (n, d) => say(`event ${n} ${JSON.stringify(d ?? {})}`), beginTask: (id) => say(`begin ${id}`), endTask: r => say(`end ${r}`), save: async () => 'C:\\Users\\someone-with-a-long-name\\Downloads\\jarvis-reality-log_2026-01-31_12-00-00.json' },
});

// What the world would draw: the mirrored, dimmed camera picture (a still from the tracking tests, if there is one) or the dark room.
const canvas = document.getElementById('scene') as HTMLCanvasElement, photo = new Image();
photo.src = '/tests/out/tracking/' + (q.get('photo') ?? 'clip-150.jpg');
photo.onload = backdrop;
function backdrop() {
  const w = canvas.width = innerWidth, h = canvas.height = innerHeight, g = canvas.getContext('2d')!;
  g.fillStyle = '#070c12'; g.fillRect(0, 0, w, h);
  if (photo.naturalWidth && settings.value[mode === 'music' ? 'arMusic' : 'arWorkspace']) {
    const k = Math.max(w / photo.width, h / photo.height);
    g.setTransform(-k, 0, 0, k, w / 2 + photo.width * k / 2, h / 2 - photo.height * k / 2);
    g.drawImage(photo, 0, 0); g.resetTransform();
    g.fillStyle = `rgba(0,0,0,${settings.value.cameraDim})`; g.fillRect(0, 0, w, h);
    return;
  }
  g.strokeStyle = 'rgba(53,224,255,.2)';
  for (let k = 0; k < 7; k++) { const s = 1 / (1 + k * .35); g.strokeRect(w / 2 - w / 2 * s, h / 2 - h / 2 * s, w * s, h * s); }
}
addEventListener('resize', backdrop); settings.subscribe(backdrop); backdrop();

const ctx: FrameContext = { dt: 0, time: 0, tracking: frame, settings: settings.value, screen: screenInfo(15, innerWidth, innerHeight, screen.width, screen.height), audio: analysis, uiCapture: ui.capture, view: 'room', video: null };
/** One frame. Tests with ?manual step time themselves, exactly. */
const stats = { n: 0, ms: 0, max: 0 };
function tick(dt: number) {
  clock += dt; frame.frameId++; ctx.dt = dt; ctx.time += dt; ctx.settings = settings.value;
  if (transport.running) { analysis.barPhase = (clock / 2.4) % 1; analysis.beatPhase = (clock / .6) % 1; drums.step = Math.floor(analysis.barPhase * 16); }
  if (!q.has('still')) for (const t of tracks) if (t.state !== 'empty') t.progress = (t.progress + dt / 5) % 1;
  const t0 = performance.now(); ui.update(ctx); const ms = performance.now() - t0;
  stats.n++; stats.ms += ms; stats.max = Math.max(stats.max, ms);
  for (const h of [frame.hands.left, frame.hands.right]) { h.appeared = h.vanished = false; for (const p of h.pinch) p.pressed = p.released = false; }
}
let last = performance.now();
if (!q.has('manual')) requestAnimationFrame(function f(now) { requestAnimationFrame(f); tick(Math.min(.1, (now - last) / 1000)); last = now; });

Object.assign(window, { t: {
  ui, log, settings, frame, tick, items, add, fire, stats, music, drums, tracks, audio, transport, voice,
  mode: (m: ModeName) => { mode = m; backdrop(); }, status: (s: TrackerStatus) => { status = s; }, outcome: (s: TrackerStatus) => { outcome = s; },
  hand(side: Side, x: number, y: number, down = false, finger = 0) {
    const h = frame.hands[side], p = h.pinch[finger];
    if (!h.present) { h.present = h.appeared = true; }
    h.cursor.x = x / innerWidth; h.cursor.y = y / innerHeight;
    // The palm sits a little outside and below the finger tips.
    const s = ctx.screen, k = (6 - h.palm.z) / 6;
    h.palm.x = ((x + (side === 'right' ? 60 : -60)) / innerWidth - .5) * s.width * k; h.palm.y = (.5 - (y + 70) / innerHeight) * s.height * k;
    p.pressed = down && !p.down; p.released = !down && p.down; p.down = down; p.strength = down ? 1 : .2;
  },
  gone(side: Side) { const h = frame.hands[side]; h.present = false; h.vanished = true; h.pinch.forEach(p => { p.released = p.down; p.down = false; }); },
  crowd() { for (const s of ['left', 'right'] as Side[]) { frame.hands[s].present = true; frame.arms[s].present = true; } frame.head.present = true; },
} });
