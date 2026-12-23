import * as THREE from 'three';
import type { FrameContext, ModeName, ScreenInfo, Settings, Vec3, World } from '../core/types';
import { clamp, damp, smoothstep } from '../core/math';
import { effectiveEye, ROOM_DEPTH } from '../core/projection';
import { Backdrop, EXPOSURE } from './backdrop';
import { createUniforms, CYAN } from './shared';
import { createEnvironment } from './env';
import { HandRenderer } from './hands';
import { OffAxisCamera } from './offaxis';
import { Post } from './post';
import { Pulses } from './pulses';
import { MAX_DUST, Room } from './room';

const QUALITY = {
  high: { ratio: 2, samples: 4, bloomScale: 1, dust: MAX_DUST, pixels: 4.2e6 },
  medium: { ratio: 1.25, samples: 4, bloomScale: 1, dust: 60, pixels: 2.6e6 },
  low: { ratio: 1, samples: 0, bloomScale: 0.5, dust: 30, pixels: 2.1e6 },
} as const;

const FOG = 0.028;

/**
 * Lowers the internal resolution when frames are persistently slow. A step that does not buy a clear speed-up is
 * reverted for good: then the bottleneck is not the pixel count (tracking, audio, a huge model ...).
 */
export class ResolutionGovernor {
  scale = 1;
  private avg = 1 / 60; private clock = 0; private before = 0; private locked = false;
  /** Call with the raw frame time; returns true when `scale` changed. */
  sample(dt: number): boolean {
    if (this.locked || dt <= 0 || dt > 0.09) return false; // hitches, hidden windows and loading are not a trend
    this.avg += (dt - this.avg) * 0.04;
    if ((this.clock += dt) < 3) return false;
    this.clock = 0;
    if (this.before > 0) {
      const gain = this.before / this.avg; this.before = 0;
      if (gain < 1.06) { this.scale = Math.min(1, this.scale / 0.84); this.locked = true; return true; }
    }
    if (this.avg < 1 / 48 || this.scale < 0.66) return false;
    this.before = this.avg; this.scale *= 0.84;
    return true;
  }
  reset(): void { this.scale = 1; this.avg = 1 / 60; this.clock = this.before = 0; this.locked = false; }
}

export function createWorld(canvas: HTMLCanvasElement): World {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: 'high-performance' });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = EXPOSURE;
  renderer.setClearColor(0x01040a, 1);
  renderer.info.autoReset = false;

  const scene = new THREE.Scene();
  scene.name = 'world';
  const fog = scene.fog = new THREE.FogExp2(0x031019, FOG);
  const camera = new OffAxisCamera();
  scene.add(camera);

  // ── light for models: soft sky/ground, a neutral key from above the viewer, a cool rim from behind
  const hemi = new THREE.HemisphereLight(0xcfe9ff, 0x0a2030, 0.75);
  const key = new THREE.DirectionalLight(0xfff4e6, 2.3);
  key.position.set(3, 5, 5); key.target.position.set(0, 0, -2.5);
  const rim = new THREE.DirectionalLight(CYAN, 2.2);
  rim.position.set(-4, 2.5, -9); rim.target.position.set(0, 0, -2.5);
  const kick = new THREE.DirectionalLight(0xffe2bd, 0.9);
  kick.position.set(5, -1, -7); kick.target.position.set(0, 0, -2.5);
  scene.add(hemi, key, key.target, rim, rim.target, kick, kick.target);
  scene.environmentIntensity = 0.7;
  let env: THREE.WebGLRenderTarget | null = null;
  const buildEnv = () => {
    env = createEnvironment(renderer);
    scene.environment = env.texture;
  };
  buildEnv();

  const u = createUniforms();
  const backdrop = new Backdrop(), room = new Room(u), pulses = new Pulses(u), hands = new HandRenderer(u);
  scene.add(backdrop.mesh, room.group, pulses.group, hands.group);
  const post = new Post(renderer, scene, camera, backdrop);

  let screen: ScreenInfo = { width: 3.32, height: 1.87, pxWidth: canvas.clientWidth || 1280, pxHeight: canvas.clientHeight || 720 };
  let quality: Settings['quality'] = 'high';
  let mode: ModeName = 'workspace', lost = false, disposed = false, last = 0;
  const governor = new ResolutionGovernor();
  const eye: Vec3 = { x: 0, y: 0, z: 6 };

  const applySize = () => {
    const q = QUALITY[quality], w = Math.max(1, screen.pxWidth), h = Math.max(1, screen.pxHeight);
    const cap = Math.sqrt(q.pixels / (w * h)); // a 3K laptop panel at ratio 2 is far more than an iGPU should fill
    const ratio = Math.max(0.5, Math.min(globalThis.devicePixelRatio || 1, q.ratio, cap) * governor.scale);
    renderer.setPixelRatio(ratio);
    renderer.setSize(w, h);
    post.resize();
    u.uHalf.value.set(screen.width / 2, screen.height / 2);
    renderer.getDrawingBufferSize(u.uRes.value);
    u.uPx.value = u.uRes.value.y / screen.height;
    u.uDpr.value = u.uRes.value.y / h;
  };
  applySize();

  const onLost = (e: Event) => { e.preventDefault(); lost = true; };
  const onRestored = () => {
    lost = false;
    // three re-uploads geometry, textures and programs itself; only GPU-rendered content is gone.
    // (The old env target belongs to the dead context: nothing to dispose.)
    buildEnv();
    governor.reset(); applySize();
  };
  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);

  /** Music never changes the room, only its light: a slow swell, plus a wave per beat in the full light show. */
  function updateAudio(ctx: FrameContext): void {
    const a = ctx.audio, fx = ctx.settings.effects, target = mode === 'music' ? clamp(a.level * 1.3) * fx : 0;
    u.uBreath.value += (target - u.uBreath.value) * damp(target > u.uBreath.value ? 9 : 2.5, ctx.dt);
    u.uWave.value = smoothstep(0.8, 1, fx) * clamp(u.uBreath.value * 1.6);
    u.uWaveD.value = ROOM_DEPTH * (1 - a.beatPhase);
  }

  return {
    scene, camera, renderer,

    pulse(at, strength, color = 0x35e0ff) { if (!disposed) pulses.trigger(at, strength, color); },

    setMode(next) { mode = next; },

    update(ctx) {
      if (disposed) return;
      const now = performance.now(), raw = last ? (now - last) / 1000 : 0, dt = ctx.dt;
      last = now;
      if (governor.sample(raw) && !lost) applySize();

      u.uTime.value += dt;
      updateAudio(ctx);

      // the camera picture is flat: any parallax would slide the drawing off the real hands
      effectiveEye(ctx.tracking.head.eye, ctx.view === 'ar' ? 0 : ctx.settings.parallax, eye);
      camera.setEye(eye, ctx.screen);
      u.uEye.value.set(eye.x, eye.y, eye.z);
      u.uHalf.value.set(ctx.screen.width / 2, ctx.screen.height / 2);

      const ar = backdrop.update(ctx.view, ctx.video, ctx.settings.cameraDim, ctx.screen, dt);
      u.uRoom.value = 1 - ar;
      room.group.visible = ar < 1;
      fog.density = FOG * (1 - ar);

      hands.update(ctx);
      pulses.update();
      if (lost || renderer.getContext().isContextLost()) return;
      renderer.info.reset();
      post.render(dt);
    },

    resize(pxWidth, pxHeight, s) {
      screen = { width: s.width, height: s.height, pxWidth, pxHeight };
      applySize();
    },

    applySettings(s) {
      const q = QUALITY[s.quality];
      if (s.quality !== quality) { quality = s.quality; governor.reset(); applySize(); }
      room.setDust(q.dust);
      pulses.effects = clamp(s.effects);
      post.configure(q.samples, q.bloomScale, clamp(s.bloom) * 0.3);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      scene.remove(backdrop.mesh, room.group, pulses.group, hands.group);
      backdrop.dispose(); room.dispose(); pulses.dispose(); hands.dispose(); post.dispose();
      scene.environment = null; env?.dispose();
      for (const l of [hemi, key, rim, kick]) l.dispose();
      renderer.dispose();
    },
  };
}
