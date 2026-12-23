import * as THREE from 'three';
import { createWorld } from '../src/world';
import { coverSize, imageToScreen, unprojectNeutral } from '../src/core/projection';
import { DEFAULT_SETTINGS, screenInfo } from '../src/core/settings';
import type { AudioAnalysis, FrameContext, HandState, Settings, Side, TrackingFrame, ViewName } from '../src/core/types';

const $ = (s: string) => document.querySelector(s) as HTMLElement;
const canvas = $('#c') as HTMLCanvasElement;
const world = createWorld(canvas);
let settings: Settings = { ...DEFAULT_SETTINGS };

// ── fake hands: a plausible open hand, bent finger by finger ──
function makeHand(side: Side): HandState {
  const pinch = () => ({ strength: 0, down: false, pressed: false, released: false, heldFor: 0 });
  return {
    side, present: true, appeared: false, vanished: false, confidence: 1, points: Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 })),
    palm: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: 0 }, pinchPoint: { x: 0, y: 0, z: 0 }, cursor: { x: .5, y: .5 },
    rotation: { x: 0, y: 0, z: 0, w: 1 }, roll: 0, curl: [0, 0, 0, 0, 0], extended: [true, true, true, true, true], tap: [0, 0, 0, 0, 0],
    spread: .5, openness: 1, pinch: [pinch(), pinch(), pinch(), pinch()], gesture: 'open', gestureHeld: 0,
  };
}
const q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3();
function poseHand(h: HandState, cx: number, cy: number, cz: number, roll: number, yaw: number, close: number, t: number) {
  const m = h.side === 'left' ? 1 : -1; // palm to camera, mirrored: the left hand's thumb points right
  e.set(-.25, yaw, roll); q.setFromEuler(e);
  h.rotation = { x: q.x, y: q.y, z: q.z, w: q.w }; h.roll = roll;
  const L: number[][] = [[0, -.45, 0]];
  const chain = (x: number, y: number, ang: number, lens: number[], bend: number) => {
    let a = ang, b = 0, px = x, py = y, pz = 0; L.push([px, py, pz]);
    for (const l of lens) { b += bend; px += Math.sin(a) * l * Math.cos(b); py += Math.cos(a) * l * Math.cos(b); pz += Math.sin(b) * l; L.push([px, py, pz]); }
  };
  chain(.20, -.30, .75 - close * .15, [.26, .24, .20], close * .42);
  const wig = (i: number) => .08 + .05 * Math.sin(t * 1.3 + i);
  chain(.24, .10, .16, [.28, .19, .16], wig(0) + close * .62);
  chain(.06, .14, .03, [.32, .21, .17], wig(1));
  chain(-.10, .11, -.08, [.29, .20, .16], wig(2));
  chain(-.25, .03, -.22, [.22, .15, .14], wig(3));
  L.forEach((p, i) => { v.set(p[0] * m, p[1], p[2]).applyQuaternion(q); h.points[i].x = cx + v.x; h.points[i].y = cy + v.y; h.points[i].z = cz + v.z; });
  h.palm = { x: cx, y: cy, z: cz };
  const was = h.pinch[0].down, now = close > .85;
  h.pinch[0].strength = close; h.pinch[0].down = now; h.pinch[0].pressed = now && !was; h.pinch[0].released = was && !now;
  h.pinchPoint = { x: (h.points[4].x + h.points[8].x) / 2, y: (h.points[4].y + h.points[8].y) / 2, z: (h.points[4].z + h.points[8].z) / 2 };
  h.openness = 1 - close * .3; h.gesture = now ? 'pinch' : 'open';
}

const arm = () => ({ present: false, extension: 0, raise: 0, elbow: Math.PI, joints: [{ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }] }) as any;
const tracking: TrackingFrame = {
  timestamp: 0, frameId: 0, hands: { left: makeHand('left'), right: makeHand('right') }, arms: { left: arm(), right: arm() },
  head: { present: true, eye: { x: 0, y: 0, z: 6 }, yaw: 0, pitch: 0, roll: 0, mouthOpen: 0, smile: 0, browRaise: 0, blink: false },
};
const audio: AudioAnalysis = { bands: new Float32Array(64), waveform: new Float32Array(512), level: 0, bass: 0, mid: 0, treble: 0, beatPhase: 0, barPhase: 0, beat: false };

function fakeAudio(t: number, on: boolean) {
  const phase = (t * 2) % 1;
  audio.beat = on && phase < audio.beatPhase; audio.beatPhase = phase;
  audio.level = on ? .4 + .35 * Math.exp(-phase * 5) : 0;
}

// ── fake camera: a canvas stream, so no device is ever opened ──
/** Raw image positions of the coloured test dots. */
const DOTS = [[.5, .5, '#f00'], [.3, .3, '#0f0'], [.7, .3, '#00f'], [.35, .72, '#ff0'], [.66, .66, '#0ff']] as const;
let video: HTMLVideoElement | null = null, stopFeed = () => {};
/** source: 'dots', 'white' or the url of a photo, fitted on grey exactly as dev/tracking-probe.ts does it. */
async function feed(source: string | null, w = 1280, h = 720): Promise<void> {
  stopFeed(); video = null;
  if (!source) return;
  const photo = /[./]/.test(source) ? await createImageBitmap(await (await fetch(source)).blob()) : null;
  const c = document.createElement('canvas'), g = c.getContext('2d')!;
  c.width = w; c.height = h;
  const paint = () => {
    g.fillStyle = photo ? '#777' : source === 'white' ? '#fff' : '#000'; g.fillRect(0, 0, w, h);
    if (photo) { const k = Math.min(w / photo.width, h / photo.height); g.drawImage(photo, (w - photo.width * k) / 2, (h - photo.height * k) / 2, photo.width * k, photo.height * k); }
    if (source === 'dots') for (const [u, v, color] of DOTS) { g.fillStyle = color; g.beginPath(); g.arc(u * w, v * h, h * .02, 0, 7); g.fill(); }
  };
  paint();
  const el = document.createElement('video'), stream = c.captureStream(30), timer = setInterval(paint, 33);
  el.muted = true; el.srcObject = stream; video = el;
  stopFeed = () => { clearInterval(timer); stream.getTracks().forEach(x => x.stop()); el.srcObject = null; };
  await el.play();
}
/** 21 raw image landmarks (x, y, z triples) -> hand points, the way the tracker places them in the camera view. */
function placeLandmarks(h: HandState, image: number[], z: number) {
  const s = screen(), cover = coverSize(video?.videoWidth || 1280, video?.videoHeight || 720, s);
  h.points.forEach((p, i) => { const q = imageToScreen(image[i * 3], image[i * 3 + 1], cover); unprojectNeutral(q.x, q.y, z, p); });
  Object.assign(h.palm, h.points[9]);
  for (const k of ['x', 'y', 'z'] as const) h.pinchPoint[k] = (h.points[4][k] + h.points[8][k]) / 2;
}

// ── sample objects: dark metal, glossy white (bloom must not wash it out), thin wire ──
const models = new THREE.Group();
const knot = new THREE.Mesh(new THREE.TorusKnotGeometry(.32, .11, 220, 28), new THREE.MeshPhysicalMaterial({ color: 0x8fa3b0, metalness: 1, roughness: .22 }));
knot.position.set(-.62, -.1, -2.6);
const ball = new THREE.Mesh(new THREE.SphereGeometry(.34, 64, 48), new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: .35, clearcoat: 1 }));
ball.position.set(.25, -.2, -2.8);
const cube = new THREE.Mesh(new THREE.BoxGeometry(.4, .4, .4), new THREE.MeshStandardMaterial({ color: 0xc8452c, roughness: .5 }));
cube.position.set(.95, .05, -2.2);
models.add(knot, ball, cube); world.scene.add(models);
// markers on the glass plane: must not move on screen when the eye moves
const pins = new THREE.Group();
for (const [x, y] of [[-1, -1], [1, -1], [-1, 1], [1, 1], [0, 0]]) { const p = new THREE.Mesh(new THREE.SphereGeometry(.02), new THREE.MeshBasicMaterial({ color: 0xff0000 })); p.position.set(x * 1.4, y * .75, 0); pins.add(p); }
pins.visible = false; world.scene.add(pins);

const state = { mode: 'workspace' as 'workspace' | 'music', hands: true, pinch: -1, audio: true, mouse: true, handZ: -1.6, paused: false, handY: -.05, handX: .95, view: 'room' as ViewName,
  /** real landmarks to show instead of the fake hands */
  landmarks: null as { left?: number[]; right?: number[] } | null };
function screen() { return screenInfo(settings.screenInches, innerWidth, innerHeight, innerWidth, innerHeight); }
function resize() { world.resize(innerWidth, innerHeight, screen()); }
addEventListener('resize', resize); resize(); world.applySettings(settings);
window.addEventListener('mousemove', (ev: MouseEvent) => { if (state.mouse) { tracking.head.eye.x = (ev.clientX / innerWidth - .5) * 9; tracking.head.eye.y = (.5 - ev.clientY / innerHeight) * 6; } });
function setMode(m: 'workspace' | 'music') { state.mode = m; world.setMode(m); }
function set(patch: Partial<Settings>) { settings = { ...settings, ...patch }; world.applySettings(settings); }
const burst = (n = 24) => { for (let i = 0; i < n; i++) world.pulse({ x: (Math.random() - .5) * 3, y: (Math.random() - .5) * 1.6, z: -1 - Math.random() * 4 }, Math.random(), i % 3 ? undefined : 0xffb347); };
$('#ui').addEventListener('click', (ev) => {
  const a = (ev.target as HTMLElement).dataset.a;
  if (a === 'mode') setMode(state.mode === 'music' ? 'workspace' : 'music');
  if (a === 'view') state.view = state.view === 'ar' ? 'room' : 'ar';
  if (a === 'feed') void feed(video ? null : 'dots');
  if (a === 'hands') state.hands = !state.hands;
  if (a === 'pinch') state.pinch = state.pinch < 0 ? 1 : -1;
  if (a === 'models') models.visible = !models.visible;
  if (a === 'pulse') burst();
  if (a === 'lose') { const x = world.renderer.getContext().getExtension('WEBGL_lose_context'); x?.loseContext(); setTimeout(() => x?.restoreContext(), 800); }
});
$('#q').addEventListener('change', (ev) => set({ quality: (ev.target as HTMLSelectElement).value as Settings['quality'] }));

let time = 0, last = performance.now(), frames = 0, cpu = 0;
function step(dt: number) {
  time += dt;
  const { left, right } = tracking.hands, t = time;
  left.present = right.present = state.hands;
  const c = state.pinch < 0 ? Math.max(0, Math.sin(t * .9)) : state.pinch;
  poseHand(left, -state.handX + .05 * Math.sin(t * .8), state.handY + .05 * Math.sin(t), state.handZ, .12, .25, 0, t);
  poseHand(right, state.handX + .05 * Math.cos(t * .7), state.handY + .1 + .05 * Math.cos(t), state.handZ + .3, -.15, -.25, c, t);
  if (state.landmarks) for (const side of ['left', 'right'] as const) {
    const l = state.landmarks[side], h = tracking.hands[side];
    h.present = !!l; if (l) placeLandmarks(h, l, state.handZ);
  }
  knot.rotation.y = t * .4; cube.rotation.set(t * .3, t * .5, 0);
  fakeAudio(t, state.audio && state.mode === 'music');
  const ctx: FrameContext = { dt, time, tracking, settings, screen: screen(), audio, uiCapture: { left: false, right: false }, view: state.view, video };
  const a = performance.now(); world.update(ctx); cpu += (performance.now() - a - cpu) * .05; frames++;
}
function loop(now: number) {
  requestAnimationFrame(loop);
  const dt = Math.min(.1, (now - last) / 1000); last = now;
  if (!state.paused) step(dt);
  if (frames % 20 === 0) $('#s').textContent = `${world.renderer.info.render.calls} calls  ${world.renderer.info.render.triangles} tris  cpu ${cpu.toFixed(2)} ms`;
}
requestAnimationFrame(loop);
(window as any).H = { DOTS, feed, video: () => video, world, state, tracking, models, pins, set, setMode, burst, step, stats: () => ({ frames, cpu, info: { ...world.renderer.info.render }, mem: { ...world.renderer.info.memory }, buf: [canvas.width, canvas.height] }) };
