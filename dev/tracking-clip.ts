/**
 * Renders the fake webcam clip: a portrait photo plus computer-generated hands driven by the simulator's hand model,
 * seen through a 70 degree camera. Unlike photos this gives known positions, pinches and motion to check against.
 * window.draw(frame) paints one 30 fps frame and returns its ground truth.
 */
import * as THREE from 'three';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { synthesizeHand, type HandPose } from '../src/tracking/handModel';
import { packRaw } from '../src/tracking/replay';
import type { FromWorker } from '../src/tracking/protocol';
import type { Side } from '../src/core/types';

const canvas = document.getElementById('c') as HTMLCanvasElement;
const W = 1280, H = 720, UNIT = 0.09 / 0.75; // metres per hand-model unit
const g = canvas.getContext('2d')!;
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setSize(W, H, false);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(2 * Math.atan(Math.tan((35 * Math.PI) / 180) * (H / W)) * (180 / Math.PI), W / H, 0.05, 5);
scene.add(new THREE.HemisphereLight(0xfff4ea, 0x6a4a3c, 1.7));
const sun = new THREE.DirectionalLight(0xffffff, 2.4);
sun.position.set(-0.5, 0.9, 0.5); sun.target.position.set(0, 0, -0.5); sun.castShadow = true;
Object.assign(sun.shadow.camera, { left: -0.5, right: 0.5, top: 0.5, bottom: -0.5, near: 0.1, far: 3 });
sun.shadow.mapSize.set(2048, 2048); sun.shadow.bias = -0.0015; sun.shadow.radius = 5;
scene.add(sun, sun.target);
const skin = new THREE.MeshStandardMaterial({ color: 0xd29a7c, roughness: 0.62 });
const nail = new THREE.MeshStandardMaterial({ color: 0xe9bfae, roughness: 0.35 });

const BONES: [number, number, number, number][] = [ // from, to, radius at each end (metres)
  [1, 2, 0.0155, 0.0125], [2, 3, 0.0125, 0.0112], [3, 4, 0.0112, 0.0088],
  [5, 6, 0.0118, 0.0098], [6, 7, 0.0098, 0.0088], [7, 8, 0.0088, 0.0074],
  [9, 10, 0.0118, 0.01], [10, 11, 0.01, 0.009], [11, 12, 0.009, 0.0076],
  [13, 14, 0.0114, 0.0095], [14, 15, 0.0095, 0.0086], [15, 16, 0.0086, 0.0072],
  [17, 18, 0.0102, 0.0083], [18, 19, 0.0083, 0.0075], [19, 20, 0.0075, 0.0064],
];
const up = new THREE.Vector3(0, 1, 0), a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3();
let group = new THREE.Group();
scene.add(group);

function addHand(side: Side, pose: HandPose, dist: number, u: number, v: number, pinchAmount: number) {
  const w = synthesizeHand(side, { ...pose, palm: { x: 0, y: 0, z: 0 } }, new Float64Array(63), pinchAmount);
  const f = W / 2 / Math.tan((35 * Math.PI) / 180), ox = ((u - 0.5) * W * dist) / f, oy = (-(v - 0.5) * H * dist) / f;
  const at = (i: number, o: THREE.Vector3) => o.set(-w[i * 3] * UNIT + ox, w[i * 3 + 1] * UNIT + oy, -w[i * 3 + 2] * UNIT - dist);
  const mesh = (geo: THREE.BufferGeometry, m = skin) => { const o = new THREE.Mesh(geo, m); o.castShadow = o.receiveShadow = true; group.add(o); return o; };
  const ball = (p: THREE.Vector3, r: number) => mesh(new THREE.SphereGeometry(r, 20, 14)).position.copy(p);
  const bone = (p: THREE.Vector3, q: THREE.Vector3, r0: number, r1: number) => {
    const o = mesh(new THREE.CylinderGeometry(r1, r0, p.distanceTo(q), 20));
    o.position.copy(p).lerp(q, 0.5); o.quaternion.setFromUnitVectors(up, d.copy(q).sub(p).normalize());
  };
  for (const [i, j, r0, r1] of BONES) { bone(at(i, a), at(j, b), r0, r1); ball(a, r0); ball(b, r1); }
  // Palm: hull of inflated anchor points. The back of the hand is flat, the palm side carries thumb and pinky pads.
  const wrist = at(0, new THREE.Vector3()), i5 = at(5, new THREE.Vector3()), p17 = at(17, new THREE.Vector3());
  const n = new THREE.Vector3().crossVectors(i5.clone().sub(wrist), p17.clone().sub(wrist)).normalize().multiplyScalar(side === 'right' ? 1 : -1);
  const hull: THREE.Vector3[] = [], blob = (p: THREE.Vector3, r: number) => { const s = new THREE.IcosahedronGeometry(r, 2).attributes.position; for (let k = 0; k < s.count; k++) hull.push(new THREE.Vector3().fromBufferAttribute(s, k).add(p)); };
  for (const [i, r] of [[5, 0.0125], [9, 0.0125], [13, 0.012], [17, 0.0108]] as const) blob(at(i, a), r);
  const across = i5.clone().sub(p17).normalize();
  blob(wrist.clone().addScaledVector(across, 0.014), 0.014); blob(wrist.clone().addScaledVector(across, -0.014), 0.014);
  blob(p17.clone().lerp(wrist, 0.6).addScaledVector(across, -0.006), 0.014);
  mesh(new ConvexGeometry(hull));
  hull.length = 0;
  blob(at(1, a).addScaledVector(n, 0.002), 0.016); blob(at(2, a), 0.0135); blob(wrist.clone().lerp(i5, 0.62), 0.012); blob(wrist.clone().lerp(i5, 0.2), 0.013);
  mesh(new ConvexGeometry(hull));
  // Forearm toward the lower outside corner.
  const elbow = wrist.clone().add(new THREE.Vector3(side === 'right' ? -0.06 : 0.06, -0.26, -0.05).applyAxisAngle(new THREE.Vector3(0, 0, 1), -(pose.roll ?? 0) * 0.7));
  bone(wrist, elbow, 0.024, 0.036); ball(wrist, 0.024);
  for (const t of [4, 8, 12, 16, 20]) {
    at(t, a); at(t - 1, b); d.copy(a).sub(b).normalize();
    const out = n.clone().addScaledVector(d, -n.dot(d)).normalize().multiplyScalar(-1);
    if (t === 4) continue;
    const o = mesh(new THREE.SphereGeometry(0.0055, 12, 8), nail); o.scale.set(0.9, 1.2, 0.5);
    o.position.copy(a).addScaledVector(out, 0.0052); o.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), out);
  }
}

const portrait = new Image();
Object.assign(window, { setPortrait: (url: string) => new Promise<void>((r) => { portrait.onload = () => r(); portrait.src = url; }) });

const mix = (x: number, y: number, t: number) => x + (y - x) * Math.min(1, Math.max(0, t));
type Curl = [number, number, number, number, number];
const CURLS: Record<string, Curl> = { open: [0.1, 0.08, 0.05, 0.08, 0.1], fist: [1, 1, 1, 1, 1], point: [1, 0, 1, 1, 1], peace: [1, 0, 0, 1, 1], relaxed: [0.3, 0.3, 0.32, 0.35, 0.36] };
/** [start second, left shape, right shape]; "pinch:n" closes a pinch */
const SCRIPT: [number, string, string][] = [
  [0, 'open', 'open'], [4, 'open', 'pinch:1'], [6, 'open', 'open'], [7, 'pinch:1', 'pinch:1'], [10, 'open', 'open'],
  [11, 'open', 'fist'], [12.5, 'fist', 'point'], [14, 'open', 'peace'], [15.5, 'open', 'pinch:2'], [17, 'open', 'open'], [18, '', 'open'], [19, 'open', 'open'], [20, 'open', 'open'],
];
const LENGTH = 20;
function shape(which: 1 | 2, t: number) {
  let k = SCRIPT.length - 1; while (k > 0 && SCRIPT[k][0] > t) k--;
  const now = SCRIPT[k][which], before = SCRIPT[Math.max(0, k - 1)][which], f = (t - SCRIPT[k][0]) / 0.2, e = f >= 1 ? 1 : f * f * (3 - 2 * f);
  const parse = (s: string) => ({ curl: CURLS[s] ?? CURLS.open, pinch: s.startsWith('pinch') ? +s.slice(6) : 0 });
  const p = parse(before), q = parse(now);
  return { name: now, curl: q.curl.map((v, i) => mix(p.curl[i], v, e)) as Curl, pinch: (q.pinch || p.pinch) as 0 | 1 | 2 | 3 | 4, amount: mix(p.pinch ? 1 : 0, q.pinch ? 1 : 0, e) };
}

/** Second clip: finger taps, stretching with two pinches, crossing hands, rolling. */
const TAPS = [1, 2, 3, 4, 0];
function drill(side: Side, t: number) {
  const m = side === 'right' ? 1 : -1, curl: Curl = [0.15, 0.12, 0.12, 0.15, 0.18];
  let u = 0.5 - m * 0.22, v = 0.55, roll = m * 0.1, yaw = m * 0.3, dist = 0.46, pinch = 0, tap = -1;
  const strike = (every: number, t0: number) => {
    const n = Math.floor((t - t0) / every), p = ((t - t0) - n * every) / 0.2;
    if (p < 1) { tap = TAPS[n % 5]; curl[tap] += 0.5 * Math.sin(Math.PI * p) ** 2; }
  };
  if (side === 'right' && t > 1 && t < 10) strike(0.6, 1);
  if (side === 'right' && t > 17) strike(0.3, 17);
  if (t > 10 && t < 12) { pinch = 1; u = 0.5 - m * (0.22 + 0.14 * Math.sin((t - 10) * Math.PI)); }
  if (t >= 12 && t < 15) { const p = Math.sin(((t - 12) / 3) * Math.PI); u += m * 0.4 * p; v += m * 0.13 * p; dist += m * 0.03 * p; }
  if (t >= 15 && t < 17) { roll += 1.2 * Math.sin((t - 15) * Math.PI); yaw += 0.5 * Math.sin((t - 15) * 2 * Math.PI); }
  return { u, v, dist, tap, pinch, pose: { curl, pinch, spread: 0.4, roll, yaw, pitch: -0.15 } as unknown as HandPose };
}

/** What one hand does at time t in the measuring scripts below. pinch: 0..1 how far closed. */
interface Act { u: number; v: number; dist: number; roll: number; yaw: number; pitch: number; curl: Curl; finger: 0 | 1 | 2 | 3 | 4; pinch: number; what: string }
const rest = (side: Side): Act => ({ u: side === 'right' ? 0.3 : 0.7, v: 0.55, dist: 0.46, roll: 0, yaw: 0, pitch: -0.1, curl: [0.12, 0.1, 0.1, 0.12, 0.15], finger: 0, pinch: 0, what: 'open' });
const ease = (x: number) => { const c = Math.min(1, Math.max(0, x)); return c * c * c * (10 - 15 * c + 6 * c * c); };
/** Script 'axes': one movement at a time, 3 s each: right, up, toward the camera, roll, yaw, pitch. Signs are the USER'S
 *  own, in the world of the room view: +x right, +y up, +z away from the screen, turns right-handed about them. */
const AXES = ['x', 'y', 'z', 'roll', 'yaw', 'pitch'] as const;
function axes(side: Side, t: number): Act {
  const a = rest(side), k = Math.max(0, Math.min(AXES.length - 1, Math.floor(t / 3))), s = Math.sin(((t - k * 3) / 3) * 2 * Math.PI);
  a.what = AXES[k];
  if (k === 0) a.u -= 0.1 * s; else if (k === 1) a.v -= 0.16 * s; else if (k === 2) a.dist += 0.12 * s;
  else a[AXES[k] as 'roll' | 'yaw' | 'pitch'] += 0.7 * s;
  return a;
}
/** Script 'pinch': the things people do with a pinch, `[what, seconds]`, at several closing speeds. */
const PINCHES: [string, number][] = [
  ['tap 0.25', 1.2], ['tap 0.15', 1.2], ['tap 0.4', 1.4], ['hold', 2], ['drag', 2.4], ['fast drag', 2.4], ['turn', 3], ['away', 2.4],
  ['curled', 2], ['middle', 1.8], ['fist', 2], ['grab fist', 2], ['swing', 2], ['half', 2], ['slow', 2.6], ['point', 1.8], ['depth', 2.4],
];
export const PINCH_LENGTH = PINCHES.reduce((n, p) => n + p[1], 0);
function pinches(side: Side, t: number): Act {
  const a = rest(side), m = side === 'right' ? 1 : -1;
  let k = 0, s = t;
  while (k < PINCHES.length - 1 && s >= PINCHES[k][1]) s -= PINCHES[k++][1];
  const [what, len] = PINCHES[k];
  a.what = what; a.yaw = m * 0.25; a.roll = m * 0.08; a.finger = 1;
  /** closed between two times, each edge taking `edge` seconds */
  const held = (from: number, to: number, edge = 0.12) => Math.min(ease((s - from) / edge), 1 - ease((s - to) / edge));
  const swing = Math.sin(Math.max(0, Math.min(1, (s - 0.5) / (len - 1))) * 2 * Math.PI);
  if (what.startsWith('tap')) a.pinch = held(0.4, 0.4 + +what.slice(4), 0.1);
  else if (what === 'hold') a.pinch = held(0.4, 1.5);
  else if (what === 'drag') { a.pinch = held(0.3, 2); a.u -= m * 0.08 * swing; a.v -= 0.1 * swing; }
  else if (what === 'fast drag') { a.pinch = held(0.3, 2); a.u = 0.5 - m * 0.2 - 0.14 * Math.sin(Math.max(0, Math.min(1, (s - 0.5) / 1.4)) * 6 * Math.PI); }
  else if (what === 'turn') { a.pinch = held(0.3, 2.6); a.yaw += m * 1.1 * Math.max(0, swing) - m * 0.7 * Math.max(0, -swing); }
  else if (what === 'away') { a.pinch = held(0.3, 1.9); a.pitch -= 1.1 * Math.sin(Math.max(0, Math.min(1, (s - 0.5) / 1.3)) * Math.PI); }
  else if (what === 'curled') { a.pinch = held(0.4, 1.5); a.curl = [0.2, 0.15, 0.75, 0.8, 0.85]; }
  else if (what === 'middle') { a.pinch = held(0.4, 1.2); a.finger = 2; }
  else if (what === 'fist') { a.finger = 0; const c = held(0.4, 1.5, 0.2); a.curl = a.curl.map((v) => mix(v, 1, c)) as Curl; }
  else if (what === 'grab fist') { a.finger = 0; const c = held(0.4, 1.5, 0.35); a.curl = [mix(0.2, 0.6, c), mix(0.15, 0.9, c), mix(0.15, 0.95, c), mix(0.15, 1, c), mix(0.15, 1, c)]; }
  else if (what === 'swing') { a.finger = 0; a.u += m * 0.1 * Math.sin(s * 3 * Math.PI); a.v -= 0.06 * Math.sin(s * 5 * Math.PI); a.curl = [0.25, 0.35, 0.35, 0.4, 0.4]; }
  else if (what === 'half') a.pinch = 0.55 * held(0.4, 1.5, 0.2);
  else if (what === 'slow') a.pinch = held(0.3, 1.5, 0.8);
  else if (what === 'point') { a.finger = 0; a.curl = [1, 0.05, 1, 1, 1]; }
  else if (what === 'depth') { a.pinch = held(0.3, 2); a.dist += 0.1 * swing; }
  return a;
}
/** Script 'reach': aimed movements of 0.3 to 0.6 s with rests, for lag, overshoot and jitter. */
const REACH: [number, number, number][] = [[0.3, 0.55, 0.45], [0.42, 0.45, 0.4], [0.24, 0.62, 0.5], [0.4, 0.62, 0.36], [0.28, 0.42, 0.46], [0.36, 0.55, 0.46], [0.3, 0.55, 0.45]];
export const REACH_LENGTH = REACH.length * 1.3;
function reach(side: Side, t: number): Act {
  const a = rest(side), k = Math.max(0, Math.min(REACH.length - 1, Math.floor(t / 1.3))), p = REACH[Math.max(0, k - 1)], q = REACH[k], e = ease((t - k * 1.3) / (0.3 + 0.06 * (k % 5)));
  a.u = mix(p[0], q[0], e); if (side === 'left') a.u = 1 - a.u;
  a.v = mix(p[1], q[1], e); a.dist = mix(p[2], q[2], e); a.what = 'reach';
  return a;
}
const SCRIPTS = { axes, pinch: pinches, reach }, LENGTHS = { axes: AXES.length * 3, pinch: PINCH_LENGTH, reach: REACH_LENGTH };
type ScriptName = keyof typeof SCRIPTS;

function background(t: number) {
  const w = (2 * Math.PI) / LENGTH, hx = 0.5 + 0.06 * Math.sin(w * 2 * t), z = 1 + 0.08 * Math.sin(w * t);
  paintPortrait(hx, z);
}
const clearHands = () => { scene.remove(group); group.traverse((o) => (o as THREE.Mesh).geometry?.dispose()); group = new THREE.Group(); scene.add(group); };
const sharp = new OffscreenCanvas(W, H), ink = sharp.getContext('2d')!;
/** Grain of a webcam in a room: +-6 of 255, a different part of it for every picture. */
const grain = new OffscreenCanvas(W + 256, H + 256);
{ const q = grain.getContext('2d')!, d = q.createImageData(grain.width, grain.height); for (let i = 0, r = 1; i < d.data.length; i += 4) { r = (r * 1664525 + 1013904223) >>> 0; d.data[i] = d.data[i + 1] = d.data[i + 2] = r & 0x10000 ? 255 : 0; d.data[i + 3] = (r >>> 17) % 12; } q.putImageData(d, 0, 0); }
/** One picture of a measuring script as a webcam would take it: blurred over the exposure time, with sensor noise. */
function shoot(script: ScriptName, sides: Side[], t: number, exposure = 0.016) {
  const steps = exposure > 0 ? 5 : 1, r = Math.round(t * 1000);
  clearHands(); background(t);
  ink.drawImage(canvas, 0, 0);
  for (let i = 0; i < steps; i++) {
    clearHands();
    for (const side of sides) { const a = SCRIPTS[script](side, t + (steps > 1 ? (i / (steps - 1) - 0.5) * exposure : 0)); addHand(side, { curl: a.curl, pinch: a.finger, spread: 0.4, roll: a.roll, yaw: a.yaw, pitch: a.pitch } as unknown as HandPose, a.dist, a.u, a.v, a.pinch); }
    renderer.render(scene, camera);
    // Running mean of the pictures so far.
    blend.globalCompositeOperation = 'source-over'; blend.drawImage(sharp, 0, 0); blend.drawImage(renderer.domElement, 0, 0);
    g.globalAlpha = 1 / (i + 1); g.drawImage(mixed, 0, 0); g.globalAlpha = 1;
  }
  g.drawImage(grain, -((r * 37) % 256), -((r * 91) % 256));
  return Object.fromEntries(sides.map((s) => [s, SCRIPTS[script](s, t)]));
}
const mixed = new OffscreenCanvas(W, H), blend = mixed.getContext('2d')!;
function paintPortrait(hx: number, z: number) {
  g.fillStyle = '#4b4f55'; g.fillRect(0, 0, W, H);
  if (portrait.width) {
    const s = 1.02 * z; g.imageSmoothingQuality = 'high';
    g.drawImage(portrait, hx * W - 408 * s, 250 - 185 * s, portrait.width * s, portrait.height * s);
    // The sample portrait has folded hands, which the tracker would rightly find: cover them with jacket.
    g.fillStyle = '#141a2a'; g.fillRect(hx * W - 270 * s, 250 + 435 * s, 480 * s, 230 * s);
  }
}

/**
 * Runs a measuring script through the REAL models at `fps` pictures per second and returns what a tracker would have
 * received (records in the format of src/tracking/replay.ts) next to the truth. latency: ms from picture to result.
 */
async function record(script: ScriptName, { fps = 30, latency = 45, sides = ['right'] as Side[], exposure = 0.016, delegate = 'GPU' as 'GPU' | 'CPU', face = false } = {}) {
  const worker = new Worker(new URL('../src/tracking/vision.worker.ts', import.meta.url), { type: 'module' });
  let on: (m: FromWorker) => void = () => {};
  worker.onmessage = (e) => on(e.data);
  await new Promise<void>((res, rej) => {
    on = (m) => { if (m.type === 'ready') res(); if (m.type === 'error') rej(new Error(m.message)); };
    worker.postMessage({ type: 'init', wasmBase: location.origin + '/vendor/mediapipe', modelBase: location.origin + '/models', delegate, models: face ? ['hands', 'face'] : ['hands'] });
  });
  const records: object[] = [], truth: object[] = [], n = Math.floor(LENGTHS[script] * fps);
  for (let i = 0; i < n; i++) {
    const t = i / fps, ts = 1000 + t * 1000, acts = shoot(script, sides, t, exposure), frame = new VideoFrame(canvas, { timestamp: ts * 1000 });
    await new Promise<void>((res) => {
      on = (m) => { if (m.type === 'idle') res(); else if (m.type === 'hands' || m.type === 'face') records.push(packRaw({ ...m, ms: 0 }, ts + latency)); };
      worker.postMessage({ type: 'frame', frame, ts, run: face ? ['hands', 'face'] : ['hands'] }, [frame]);
    });
    truth.push({ t: ts, ...acts });
  }
  worker.terminate();
  return { script, fps, records, truth };
}

function draw(frame: number, script = 1) {
  const t = (frame / 30) % LENGTH, w = (2 * Math.PI) / LENGTH;
  // Head sways: photo moved and scaled around the face.
  const hx = 0.5 + 0.06 * Math.sin(w * 2 * t), z = 1 + 0.08 * Math.sin(w * t);
  paintPortrait(hx, z);
  scene.remove(group); group.traverse((o) => (o as THREE.Mesh).geometry?.dispose()); group = new THREE.Group(); scene.add(group);
  const truth: any = { t, headX: hx, hands: {} };
  if (script === 2) for (const side of ['right', 'left'] as const) {
    const s = drill(side, t);
    addHand(side, s.pose, s.dist, s.u, s.v, s.pinch ? 1 : 0);
    truth.hands[side] = s.pinch ? 'pinch:1' : 'open'; truth[side] = { u: s.u, v: s.v, dist: s.dist, tap: s.tap };
  } else for (const side of ['left', 'right'] as const) {
    const s = shape(side === 'left' ? 1 : 2, t), m = side === 'right' ? 1 : -1;
    truth.hands[side] = s.name;
    if (!s.name) continue;
    const u = 0.5 - m * (0.25 + 0.07 * Math.sin(w * 4 * t + (m > 0 ? 0 : 1))), v = 0.56 + 0.12 * Math.sin(w * 3 * t + (m > 0 ? 0.5 : 2)), dist = 0.46 + 0.05 * Math.sin(w * 2 * t + m);
    const pose = { curl: s.curl, pinch: s.pinch, spread: 0.45, roll: m * 0.12 + 0.15 * Math.sin(w * 3 * t), yaw: m * 0.35, pitch: -0.15 };
    addHand(side, pose as unknown as HandPose, dist, u, v, s.amount);
    truth[side] = { u, v, dist };
  }
  renderer.render(scene, camera);
  g.drawImage(renderer.domElement, 0, 0);
  return truth;
}
/** The picture src/tracking/selftest.jpg: one open right hand, 256 x 256. */
function selftest(): string {
  group.traverse((o) => (o as THREE.Mesh).geometry?.dispose()); scene.remove(group); group = new THREE.Group(); scene.add(group);
  addHand('right', { curl: [0.1, 0.08, 0.05, 0.08, 0.1], spread: 0.5, yaw: 0.2, pitch: -0.1 } as unknown as HandPose, 0.36, 0.5, 0.58, 0);
  renderer.render(scene, camera);
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const q = c.getContext('2d')!, sky = q.createLinearGradient(0, 0, 256, 256);
  sky.addColorStop(0, '#5a6470'); sky.addColorStop(1, '#343a44'); q.fillStyle = sky; q.fillRect(0, 0, 256, 256);
  q.imageSmoothingQuality = 'high'; q.drawImage(renderer.domElement, 280, 0, 720, 720, 0, 0, 256, 256);
  return c.toDataURL('image/jpeg', 0.85);
}
/** The exact pose at any time of a script, for checking a replay against. */
const truthAt = (script: ScriptName, side: Side, t: number) => SCRIPTS[script](side, t);
Object.assign(window, { selftest, draw, record, shoot, truthAt, frames: LENGTH * 30, ready: true });
