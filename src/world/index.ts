import * as THREE from 'three';
import type { FrameContext, ModeName, ScreenInfo, Settings, Vec3, World } from '../core/types';
import { clamp, damp } from '../core/math';
import { effectiveEye, ROOM_DEPTH } from '../core/projection';
import { AMBER, BANDS, createUniforms, CYAN, MAGENTA, SCOPE } from './shared';
import { createEnvironment } from './env';
import { HandRenderer } from './hands';
import { OffAxisCamera } from './offaxis';
import { Post } from './post';
import { Pulses } from './pulses';
import { MAX_DUST, Room } from './room';

const QUALITY = {
  high: { ratio: 2, samples: 4, bloomScale: 1, dust: MAX_DUST, pixels: 4.2e6 },
  medium: { ratio: 1.25, samples: 4, bloomScale: 1, dust: 650, pixels: 2.6e6 },
  low: { ratio: 1, samples: 0, bloomScale: 0.5, dust: 300, pixels: 2.1e6 },
} as const;
const MORPH_SECONDS = 1.5;
const WAVE_SPEED = 11;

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
  renderer.toneMappingExposure = 1.05;
  renderer.setClearColor(0x01040a, 1);
  renderer.info.autoReset = false;

  const scene = new THREE.Scene();
  scene.name = 'world';
  const fogWork = new THREE.Color(0x031019), fogMusic = new THREE.Color(0x0b0418);
  scene.fog = new THREE.FogExp2(fogWork.getHex(), 0.028);
  const camera = new OffAxisCamera();
  scene.add(camera);

  // ── light for models: soft sky/ground, a neutral key from above the viewer, a cool rim from behind
  const hemi = new THREE.HemisphereLight(0xcfe9ff, 0x0a2030, 0.75);
  const key = new THREE.DirectionalLight(0xfff4e6, 2.3);
  key.position.set(3, 5, 5); key.target.position.set(0, 0, -2.5);
  const rim = new THREE.DirectionalLight(CYAN, 3.2);
  rim.position.set(-4, 2.5, -9); rim.target.position.set(0, 0, -2.5);
  const kick = new THREE.DirectionalLight(AMBER, 0.9);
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
  const room = new Room(u), pulses = new Pulses(u), hands = new HandRenderer(u);
  scene.add(room.group, pulses.group, hands.group);
  const post = new Post(renderer, scene, camera);
  post.configure(QUALITY.high.samples, QUALITY.high.bloomScale, 0.18);

  let screen: ScreenInfo = { width: 3.32, height: 1.87, pxWidth: canvas.clientWidth || 1280, pxHeight: canvas.clientHeight || 720 };
  let quality: Settings['quality'] = 'high';
  let mode: ModeName = 'workspace', lost = false, disposed = false, morph = 0, waveSlot = 0, last = 0;
  const governor = new ResolutionGovernor();
  const eye: Vec3 = { x: 0, y: 0, z: 6 };
  const bandBytes = u.uBands.value.image.data as Uint8Array, scopeBytes = u.uScope.value.image.data as Uint8Array;
  const bandLevel = new Float32Array(BANDS);

  const applySize = () => {
    const q = QUALITY[quality], w = Math.max(1, screen.pxWidth), h = Math.max(1, screen.pxHeight);
    const cap = Math.sqrt(q.pixels / (w * h)); // a 3K laptop panel at ratio 2 is far more than an iGPU should fill
    const ratio = Math.max(0.5, Math.min(globalThis.devicePixelRatio || 1, q.ratio, cap) * governor.scale);
    renderer.setPixelRatio(ratio);
    renderer.setSize(w, h);
    post.resize();
    u.uHalf.value.set(screen.width / 2, screen.height / 2);
    u.uPx.value = (h * ratio) / screen.height;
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

  function emitWave(strength: number): void {
    u.uWaveD.value.setComponent(waveSlot, ROOM_DEPTH + 0.5);
    u.uWaveA.value.setComponent(waveSlot, strength);
    waveSlot = (waveSlot + 1) % 4;
  }

  function updateAudio(ctx: FrameContext, dt: number): void {
    const a = ctx.audio, t = u.uTime.value, m = morph;
    const follow = (cur: number, target: number, up: number, down: number) => cur + (clamp(target) - cur) * damp(target > cur ? up : down, dt);
    u.uBass.value = follow(u.uBass.value, a.bass, 40, 7);
    u.uMid.value = follow(u.uMid.value, a.mid, 30, 7);
    u.uTreble.value = follow(u.uTreble.value, a.treble, 40, 9);
    u.uLevel.value = follow(u.uLevel.value, a.level, 20, 5);
    if (m <= 0) return;
    const n = a.bands.length;
    for (let i = 0; i < BANDS; i++) {
      // a barely moving floor keeps the room alive while nothing is playing
      const idle = 0.035 + 0.025 * Math.sin(t * 1.3 + i * 0.45) * Math.sin(t * 0.37 + i * 0.11);
      const target = Math.max(idle, n ? a.bands[Math.min(n - 1, (i * n / BANDS) | 0)] : 0);
      bandLevel[i] = follow(bandLevel[i], target, 45, 8);
      bandBytes[i] = bandLevel[i] * 255;
    }
    const wn = a.waveform.length;
    for (let i = 0; i < SCOPE; i++) {
      // window the ends so the ring closes without a jump where its two mirrored halves meet
      const w = Math.sin((i / (SCOPE - 1)) * Math.PI);
      const s = wn ? a.waveform[(i * wn / SCOPE) | 0] : 0;
      scopeBytes[i] = 127.5 + 127.5 * clamp(s * 1.4 * w, -1, 1);
    }
    u.uBands.value.needsUpdate = u.uScope.value.needsUpdate = true;
    if (a.beat) { u.uBeat.value = 1; emitWave(0.55 + 0.6 * u.uBass.value); }
  }

  return {
    scene, camera, renderer,

    pulse(at, strength, color = 0x35e0ff) { if (!disposed) pulses.trigger(at, strength, color); },

    setMode(next) {
      if (next === mode) return;
      mode = next;
      emitWave(1.1);
      u.uBeat.value = 1;
    },

    update(ctx) {
      if (disposed) return;
      const now = performance.now(), raw = last ? (now - last) / 1000 : 0, dt = ctx.dt;
      last = now;
      if (governor.sample(raw) && !lost) applySize();

      u.uTime.value += dt;
      morph = clamp(morph + (mode === 'music' ? dt : -dt) / MORPH_SECONDS);
      const m = u.uMusic.value = morph * morph * (3 - 2 * morph);
      u.uBeat.value *= Math.exp(-dt * 5);
      for (let i = 0; i < 4; i++) {
        const d = u.uWaveD.value.getComponent(i);
        if (d > -8) u.uWaveD.value.setComponent(i, d - dt * WAVE_SPEED);
      }
      updateAudio(ctx, dt);
      u.uFlow.value += dt * (1 + m * (0.8 + 5 * u.uLevel.value + 5 * u.uBeat.value * u.uBass.value));

      effectiveEye(ctx.tracking.head.eye, ctx.settings.parallax, eye);
      camera.setEye(eye, ctx.screen);
      u.uEye.value.set(eye.x, eye.y, eye.z);
      u.uHalf.value.set(ctx.screen.width / 2, ctx.screen.height / 2);

      (scene.fog as THREE.FogExp2).color.lerpColors(fogWork, fogMusic, m);
      rim.color.lerpColors(CYAN, MAGENTA, m * 0.75);
      rim.intensity = 3.2 + m * 2.5 * u.uBass.value;
      key.intensity = 2.3 - m * 0.8;
      kick.intensity = 0.9 + m * 1.6;

      hands.update(ctx);
      pulses.update();
      if (lost || renderer.getContext().isContextLost()) return;
      room.panels.update(ctx, renderer.info, mode === 'music');
      renderer.info.reset();
      post.render(dt, 0.008 + 0.014 * m * u.uBeat.value * u.uBass.value);
    },

    resize(pxWidth, pxHeight, s) {
      screen = { width: s.width, height: s.height, pxWidth, pxHeight };
      applySize();
    },

    applySettings(s) {
      const q = QUALITY[s.quality];
      if (s.quality !== quality) { quality = s.quality; governor.reset(); applySize(); }
      room.setDust(q.dust);
      post.configure(q.samples, q.bloomScale, clamp(s.bloom) * 0.3);
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      scene.remove(room.group, pulses.group, hands.group);
      room.dispose(); pulses.dispose(); hands.dispose(); post.dispose();
      u.uBands.value.dispose(); u.uScope.value.dispose();
      scene.environment = null; env?.dispose();
      for (const l of [hemi, key, rim, kick]) l.dispose();
      renderer.dispose();
    },
  };
}
