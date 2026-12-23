import * as THREE from 'three';
import type { FrameContext, ModeName, ScreenInfo, Settings, TrackingLoad, Vec3, World } from '../core/types';
import { clamp, damp, smoothstep } from '../core/math';
import { effectiveEye, ROOM_DEPTH } from '../core/projection';
import { Backdrop, EXPOSURE } from './backdrop';
import { createUniforms, CYAN, SHADES } from './shared';
import { createEnvironment } from './env';
import { type Chip, chipKind, type Limits, ResolutionGovernor } from './governor';
import { HandRenderer } from './hands';
import { OffAxisCamera } from './offaxis';
import { Post } from './post';
import { Pulses } from './pulses';
import { MAX_DUST, Room } from './room';
import { GpuTimer } from './timer';

interface Tier { ratio: number; pixels: number; msaa: boolean; bloomScale: number; dust: number }
/** Upper limits. What is really drawn is up to the governor. */
const TIERS: Record<'low' | 'medium' | 'high', Tier> = {
  high: { ratio: 2, msaa: true, bloomScale: 1, dust: MAX_DUST, pixels: 4.2e6 },
  medium: { ratio: 1.5, msaa: true, bloomScale: 1, dust: 60, pixels: 2.6e6 },
  low: { ratio: 1, msaa: false, bloomScale: 0.5, dust: 30, pixels: 1.3e6 },
};
/** Where 'auto' begins. The start matters: the models load and the user looks at the first picture before anything can be measured. */
const AUTO: Record<Chip, Tier & { start: number }> = {
  discrete: { ...TIERS.high, start: 4.2e6 },
  integrated: { ...TIERS.high, bloomScale: 0.5, dust: 45, start: 1.5e6 },
  software: { ...TIERS.low, start: 0.5e6 },
};
const FLOOR = 0.75e6;
/** GPU milliseconds per picture next to hand tracking. On an Intel UHD 770 results fall behind the camera from about 4 ms on. */
const BUDGET: Record<Chip, number> = { discrete: 6, integrated: 3.6, software: 3.6 };

const FOG = 0.028;

export interface WorldDiagnostics {
  /** driver name of the graphics chip, and what it was taken for */
  gpu: string; chip: Chip;
  /** GPU milliseconds per picture, 0 where it cannot be measured */
  gpuMs: number;
  /** drawn pixels per CSS pixel; size of the picture; multisampling */
  ratio: number; width: number; height: number; samples: number;
  calls: number;
  /** where the scene was drawn from, and the head-effect strength that went into it */
  eye: Vec3; parallax: number;
  /** why the resolution changed last */
  reason: string;
}

export function createWorld(canvas: HTMLCanvasElement): World & { readonly diagnostics: Readonly<WorldDiagnostics> } {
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
  let quality: Settings['quality'] | null = null, tier: Tier = AUTO.integrated, bloom = 0;
  let mode: ModeName = 'workspace', lost = false, disposed = false, last = 0, load: Readonly<TrackingLoad> | null = null;
  const gl = renderer.getContext() as WebGL2RenderingContext, timer = new GpuTimer(gl), driver = gl.getExtension('WEBGL_debug_renderer_info');
  const gpu = String(driver ? gl.getParameter(driver.UNMASKED_RENDERER_WEBGL) : ''), chip = chipKind(gpu);
  const diagnostics: WorldDiagnostics = { gpu, chip, gpuMs: 0, ratio: 1, width: 0, height: 0, samples: 0, calls: 0, eye: { x: 0, y: 0, z: 6 }, parallax: 0, reason: '' }, { eye } = diagnostics;

  /** pixels this window may have at most */
  const allowed = () => {
    const css = Math.max(1, screen.pxWidth) * Math.max(1, screen.pxHeight), r = Math.min(globalThis.devicePixelRatio || 1, tier.ratio);
    return Math.min(tier.pixels, css * r * r); // a 3K laptop panel at ratio 2 is far more than an integrated chip should fill
  };
  /** Music draws lines that smooth their own edges; only models have bare polygon edges. */
  const smoothEdges = () => tier.msaa && mode === 'workspace';
  const limits = (): Limits => {
    const pixels = allowed(), auto = quality === 'auto';
    return { pixels, floor: Math.min(FLOOR, tier.pixels), start: auto ? AUTO[chip].start / pixels : 1, msaa: smoothEdges(), startMsaa: !auto || chip === 'discrete', budget: BUDGET[chip], eager: auto };
  };
  const governor = new ResolutionGovernor(limits());

  let sized = '';
  const applySize = () => {
    const w = Math.max(1, screen.pxWidth), h = Math.max(1, screen.pxHeight), samples = governor.msaa ? 4 : 0;
    const ratio = Math.sqrt((allowed() * governor.share) / (w * h)), size = `${w} ${h} ${ratio}`;
    post.configure(samples, samples === 0 && mode === 'workspace', tier.bloomScale, bloom);
    // This also runs on every notch of any settings slider; giving the canvas a size throws its content away.
    if (size !== sized) {
      sized = size;
      renderer.setDrawingBufferSize(w, h, ratio);
      canvas.style.width = `${w}px`; canvas.style.height = `${h}px`;
      post.resize();
    }
    u.uHalf.value.set(screen.width / 2, screen.height / 2);
    renderer.getDrawingBufferSize(u.uRes.value);
    u.uPx.value = u.uRes.value.y / screen.height;
    u.uDpr.value = u.uRes.value.y / h;
    Object.assign(diagnostics, { ratio, width: u.uRes.value.x, height: u.uRes.value.y, samples, reason: governor.reason });
  };
  applySize();

  const onLost = (e: Event) => { e.preventDefault(); lost = true; };
  const onRestored = () => {
    lost = false;
    // three re-uploads geometry, textures and programs itself; only GPU-rendered content is gone.
    // (The old env target belongs to the dead context: nothing to dispose.)
    buildEnv();
    backdrop.invalidate(); timer.restore(); governor.forget(); sized = ''; applySize();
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
    scene, camera, renderer, diagnostics,

    pulse(at, strength, color = 0x35e0ff) { if (!disposed) pulses.trigger(at, strength, color); },

    setMode(next) { if (next !== mode) { mode = next; room.showPosts(mode === 'workspace'); governor.allow(smoothEdges()); applySize(); } },

    setLoad(next) { load = next; },

    setShadows(list) {
      for (let i = 0; i < SHADES; i++) {
        const s = list[i];
        u.uDark.value.setComponent(i, s ? s.dark : 0);
        if (s) u.uShade.value[i].set(s.x, s.z, s.across, s.along);
      }
    },

    update(ctx) {
      if (disposed) return;
      const now = performance.now(), gpuMs = lost ? 0 : timer.read(), dt = ctx.dt;
      if (last && !lost && !document.hidden && governor.sample({ dt: now - last, gpuMs, frameId: ctx.tracking.frameId, load })) applySize();
      last = now; diagnostics.gpuMs = governor.gpuMs || gpuMs || diagnostics.gpuMs;

      u.uTime.value += dt;
      updateAudio(ctx);

      // the camera picture is flat: any parallax would slide the drawing off the real hands
      effectiveEye(ctx.tracking.head.eye, diagnostics.parallax = ctx.view === 'ar' ? 0 : ctx.settings.parallax, eye);
      camera.setEye(eye, ctx.screen);
      u.uEye.value.set(eye.x, eye.y, eye.z);
      u.uHalf.value.set(ctx.screen.width / 2, ctx.screen.height / 2);

      const ar = backdrop.update(ctx.view, ctx.video, ctx.settings.cameraMirrored, ctx.settings.cameraDim, ctx.screen, dt);
      u.uRoom.value = 1 - ar;
      room.group.visible = ar < 1;
      fog.density = FOG * (1 - ar);

      hands.update(ctx);
      pulses.update();
      if (lost || renderer.getContext().isContextLost()) return;
      renderer.info.reset();
      timer.begin();
      try { post.render(); } finally { timer.end(); }
      diagnostics.calls = renderer.info.render.calls;
    },

    resize(pxWidth, pxHeight, s) {
      screen = { width: s.width, height: s.height, pxWidth, pxHeight };
      governor.resize(limits()); applySize();
    },

    applySettings(s) {
      const picked = s.quality !== quality;
      quality = s.quality; bloom = clamp(s.bloom) * 0.3;
      tier = quality === 'auto' ? AUTO[chip] : TIERS[quality];
      if (picked) governor.configure(limits());
      room.setDust(tier.dust);
      pulses.effects = clamp(s.effects);
      applySize();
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
