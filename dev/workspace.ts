/** Stand-alone page for the workspace: a small stand-in world and scripted hands. `window.hx` is the remote control for the test driver. */
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ROOM_DEPTH } from '../src/core/projection';
import { DEFAULT_SETTINGS } from '../src/core/settings';
import type { ScreenInfo, World } from '../src/core/types';
import { createWorkspace } from '../src/workspace';
import { FakeUser } from '../tests/workspace-hands';

// this page sits one folder below the app, whose assets are addressed relative to document.baseURI
document.head.append(Object.assign(document.createElement('base'), { href: new URL('../', location.href).href }));
const canvas = document.getElementById('c') as HTMLCanvasElement, w = innerWidth, h = innerHeight;
const screen: ScreenInfo = { width: 3.32, height: (3.32 * h) / w, pxWidth: w, pxHeight: h };
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setSize(w, h); renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.info.autoReset = false;
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(); scene.background = new THREE.Color(0x01060b);
const grid = (x: number, y: number, rx: number, rz: number, gw: number, gh: number) => {
  const p: number[] = []; for (let i = 0; i <= 8; i++) p.push((i / 8 - 0.5) * gw, 0, -gh / 2, (i / 8 - 0.5) * gw, 0, gh / 2); for (let i = 0; i <= 28; i++) p.push(-gw / 2, 0, (i / 28 - 0.5) * gh, gw / 2, 0, (i / 28 - 0.5) * gh);
  const l = new THREE.LineSegments(new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(p, 3)), new THREE.LineBasicMaterial({ color: 0x0c3a4a })); l.position.set(x, y, -ROOM_DEPTH / 2); l.rotation.set(rx, 0, rz); scene.add(l);
};
grid(0, -screen.height / 2, 0, 0, screen.width, ROOM_DEPTH); grid(0, screen.height / 2, 0, 0, screen.width, ROOM_DEPTH); grid(-screen.width / 2, 0, 0, Math.PI / 2, screen.height, ROOM_DEPTH); grid(screen.width / 2, 0, 0, Math.PI / 2, screen.height, ROOM_DEPTH);
const target = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 });
const composer = new EffectComposer(renderer, target);
composer.addPass(new RenderPass(scene, camera)); composer.addPass(new UnrealBloomPass(new THREE.Vector2(w / 2, h / 2), 0.55, 0.5, 0.75)); composer.addPass(new OutputPass());

const pulses: string[] = [];
const world = { scene, camera, renderer, pulse: (_: unknown, s: number) => pulses.push(s.toFixed(2)) } as unknown as World;
const real = new URLSearchParams(location.search).has('real');
if (real) renderer.dispose();
const live = real ? (await import('../src/world')).createWorld(canvas.parentNode!.insertBefore(document.createElement('canvas'), canvas) as HTMLCanvasElement) : null;
if (live) { canvas.remove(); live.resize(w, h, screen); live.applySettings(DEFAULT_SETTINGS); }
const user = new FakeUser(), ws = createWorkspace(live ?? world);
(live?.scene ?? scene).add(ws.root);
const dots = (['left', 'right'] as const).map((s) => { const m = new THREE.Mesh(new THREE.SphereGeometry(0.035, 16, 12), new THREE.MeshBasicMaterial({ color: s === 'left' ? 0x9ff4ff : 0xffe0a8 })); scene.add(m); return m; });
const log: string[] = [];
for (const e of ['change', 'progress', 'error', 'grab', 'release'] as const) ws.on(e, (d) => { log.push(`${e} ${JSON.stringify(d, (k, v) => (k === 'items' ? v.length : typeof v === 'number' ? +v.toFixed(3) : v))}`); });

const cpu: number[] = [];
let calls = 0;
function step(dt = 1 / 60) {
  user.step(dt);
  if (live) { const c = user.context(dt, screen); ws.update(c); live.update(c); calls = live.renderer.info.render.calls; return; }
  const e = user.eye, n = 0.1, k = n / e.z, hw = screen.width / 2, hh = screen.height / 2;
  camera.position.set(e.x, e.y, e.z); camera.near = n; camera.far = 40;
  camera.projectionMatrix.makePerspective((-hw - e.x) * k, (hw - e.x) * k, (hh - e.y) * k, (-hh - e.y) * k, n, 40); camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert(); camera.updateMatrixWorld(true);
  const t = performance.now();
  ws.update(user.context(dt, screen));
  cpu.push(performance.now() - t); if (cpu.length > 300) cpu.shift();
  (['left', 'right'] as const).forEach((s, i) => { const st = user[s].state; dots[i].visible = st.present; dots[i].position.set(st.pinchPoint.x, st.pinchPoint.y, st.pinchPoint.z); });
  renderer.info.reset(); composer.render(dt); calls = renderer.info.render.calls;
}
/** wall-clock mode for performance numbers; the default is deterministic stepping from the driver */
async function measure(frames: number) {
  const gl = (live?.renderer ?? renderer).getContext() as WebGL2RenderingContext, px = new Uint8Array(4), times: number[] = [];
  for (let i = 0; i < frames; i++) { const t = performance.now(); step(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); times.push(performance.now() - t); if (i % 20 === 0) await new Promise((r) => setTimeout(r)); }
  times.sort((a, b) => a - b); const c = [...cpu].sort((a, b) => a - b);
  return { frameMs: times[frames >> 1], p95: times[Math.floor(frames * 0.95)], updateMs: c[c.length >> 1], calls, gpu: gl.getParameter((gl.getExtension('WEBGL_debug_renderer_info') as any)?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) };
}
Object.assign(window, { hx: { ws, user, step: (n = 1, dt = 1 / 60) => { for (let i = 0; i < n; i++) step(dt); }, log, pulses, renderer, scene, THREE, measure, info: () => ({ ...renderer.info.memory, programs: renderer.info.programs?.length, calls }) } });
renderer.setAnimationLoop(null);
step();
