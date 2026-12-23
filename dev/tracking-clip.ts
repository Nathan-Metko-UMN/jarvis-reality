/**
 * Renders the fake webcam clip: a portrait photo plus computer-generated hands driven by the simulator's hand model,
 * seen through a 70 degree camera. Unlike photos this gives known positions, pinches and motion to check against.
 * window.draw(frame) paints one 30 fps frame and returns its ground truth.
 */
import * as THREE from 'three';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { synthesizeHand, type HandPose } from '../src/tracking/handModel';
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
function draw(frame: number, script = 1) {
  const t = (frame / 30) % LENGTH, w = (2 * Math.PI) / LENGTH;
  // Head sways: photo moved and scaled around the face.
  const hx = 0.5 + 0.06 * Math.sin(w * 2 * t), z = 1 + 0.08 * Math.sin(w * t);
  g.fillStyle = '#4b4f55'; g.fillRect(0, 0, W, H);
  if (portrait.width) {
    const s = 1.02 * z; g.imageSmoothingQuality = 'high';
    g.drawImage(portrait, hx * W - 408 * s, 250 - 185 * s, portrait.width * s, portrait.height * s);
    // The sample portrait has folded hands, which the tracker would rightly find: cover them with jacket.
    g.fillStyle = '#141a2a'; g.fillRect(hx * W - 270 * s, 250 + 435 * s, 480 * s, 230 * s);
  }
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
Object.assign(window, { selftest, draw, frames: LENGTH * 30, ready: true });
