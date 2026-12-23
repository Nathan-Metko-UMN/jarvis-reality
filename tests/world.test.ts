import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { coverSize, effectiveEye, imageToScreen, NEUTRAL_EYE, projectToScreen, unprojectNeutral } from '../src/core/projection';
import { coverFit } from '../src/world/backdrop';
import { OffAxisCamera } from '../src/world/offaxis';
import { chipKind, type Limits, ResolutionGovernor } from '../src/world/governor';
import { createPacer } from '../src/core/pacer';

const screen = { width: 3.32, height: 1.87, pxWidth: 1920, pxHeight: 1080 };
const eyes = [
  { x: 0, y: 0, z: 6 }, { x: 3, y: 1.5, z: 5 }, { x: -4, y: -2, z: 8 }, { x: 8, y: 6, z: 2.8 }, { x: -8, y: -6, z: 14 }, { x: 0.3, y: -0.2, z: 2.8 },
];
const toScreen = (cam: THREE.Camera, x: number, y: number, z: number) => {
  const v = new THREE.Vector3(x, y, z).project(cam);
  return { x: v.x * 0.5 + 0.5, y: 0.5 - v.y * 0.5, depth: v.z };
};

describe('off-axis camera', () => {
  it('matches projectToScreen for points all over the room and in front of the glass', () => {
    const cam = new OffAxisCamera();
    let n = 0;
    for (const e of eyes) {
      cam.setEye(e, screen);
      for (let x = -4; x <= 4; x += 1) for (let y = -2; y <= 2; y += 0.8) for (const z of [-12, -7.3, -2.5, -0.4, 0, 0.9, 2]) {
        const a = toScreen(cam, x, y, z), b = projectToScreen({ x, y, z }, e, screen);
        expect(a.x).toBeCloseTo(b.x, 5); expect(a.y).toBeCloseTo(b.y, 5);
        expect(Math.abs(a.depth)).toBeLessThan(1); // neither clipped by the near nor by the far plane
        n++;
      }
    }
    expect(n).toBeGreaterThan(1500);
  });

  it('keeps every point of z = 0 fixed on screen for every eye position', () => {
    const cam = new OffAxisCamera();
    for (const [x, y] of [[-1.66, -0.935], [1.66, 0.935], [-1.66, 0.935], [0, 0], [0.7, -0.31]]) for (const e of eyes) {
      cam.setEye(e, screen);
      const p = toScreen(cam, x, y, 0);
      expect(p.x).toBeCloseTo(x / screen.width + 0.5, 6);
      expect(p.y).toBeCloseTo(0.5 - y / screen.height, 6);
    }
  });

  it('survives updateProjectionMatrix() calls and property changes by others', () => {
    const cam = new OffAxisCamera();
    cam.setEye(eyes[1], screen);
    const before = cam.projectionMatrix.clone();
    cam.fov = 75; cam.aspect = 1; cam.updateProjectionMatrix();
    cam.projectionMatrix.elements.forEach((v, i) => expect(v).toBeCloseTo(before.elements[i], 12));
  });

  it('has a correct inverse, so raycasting works off-axis', () => {
    const cam = new OffAxisCamera();
    const target = new THREE.Vector3(0.8, -0.4, -3);
    for (const e of eyes) {
      cam.setEye(e, screen);
      const s = toScreen(cam, target.x, target.y, target.z), ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2(s.x * 2 - 1, 1 - s.y * 2), cam);
      expect(ray.ray.distanceToPoint(target)).toBeLessThan(1e-4);
    }
  });

  it('uses the same eye as the tracker cursor when parallax is scaled', () => {
    const cam = new OffAxisCamera(), e = effectiveEye({ x: 3, y: -1, z: 4 }, 0.5);
    cam.setEye(e, screen);
    const p = { x: 1, y: 0.4, z: -2 }, a = toScreen(cam, p.x, p.y, p.z), b = projectToScreen(p, e, screen);
    expect(a.x).toBeCloseTo(b.x, 6); expect(a.y).toBeCloseTo(b.y, 6);
  });
});

describe('camera view', () => {
  it('samples the picture exactly where the tracker puts a landmark, at any depth and aspect ratio', () => {
    const cam = new OffAxisCamera(), fit = new THREE.Vector2();
    for (const s of [screen, { ...screen, width: 1.4 }, { ...screen, width: 5 }]) for (const [w, h] of [[1280, 720], [640, 480], [480, 640]]) {
      coverFit(w, h, s, fit); cam.setEye(NEUTRAL_EYE, s);
      expect(Math.max(fit.x, fit.y)).toBeCloseTo(0.5, 9); // covers the screen, no larger than needed
      for (const [u, v] of [[0.5, 0.5], [0.42, 0.61], [0.55, 0.45]]) for (const z of [-8, -2.5, 1.5]) {
        const q = imageToScreen(u, v, coverSize(w, h, s)), p = unprojectNeutral(q.x, q.y, z), at = toScreen(cam, p.x, p.y, z);
        // the shader's lookup: image position = 0.5 - ndc * fit, with v pointing down
        expect(0.5 - (at.x * 2 - 1) * fit.x).toBeCloseTo(u, 6);
        expect(0.5 - (1 - at.y * 2) * fit.y).toBeCloseTo(v, 6);
      }
    }
  });
});

describe('graphics chip', () => {
  it('tells integrated from discrete by the driver name', () => {
    const wrap = (n: string) => `ANGLE (Vendor, ${n} (0x0000A780) Direct3D11 vs_5_0 ps_5_0, D3D11)`;
    for (const n of ['NVIDIA GeForce RTX 4060 Ti', 'AMD Radeon RX 7800 XT', 'AMD Radeon(TM) RX 6600M', 'Intel(R) Arc(TM) A770 Graphics', 'Intel(R) Arc(TM) B580 Graphics', 'NVIDIA T600'])
      expect(chipKind(wrap(n)), n).toBe('discrete');
    for (const n of ['Intel(R) UHD Graphics 770', 'Intel(R) Arc(TM) 140V GPU (16GB)', 'Intel(R) Arc(TM) Graphics', 'Intel(R) Iris(R) Xe Graphics', 'AMD Radeon(TM) Graphics', 'AMD Radeon(TM) 780M Graphics', 'Qualcomm(R) Adreno(TM) X1-85 GPU'])
      expect(chipKind(wrap(n)), n).toBe('integrated');
    expect(chipKind('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))')).toBe('software');
    expect(chipKind('')).toBe('integrated');
  });
});

describe('resolution governor', () => {
  const LIMITS: Limits = { pixels: 4.2e6, floor: 0.75e6, start: 1, msaa: false, startMsaa: false, budget: 4, eager: false };
  interface Machine {
    /** GPU ms at full share */
    cost: number;
    /** camera pictures per second, 0 = mouse */
    camera?: number;
    /** GPU ms per picture that hand tracking still tolerates */
    tolerates?: number;
    /** ms per picture the processor needs */
    cpu?: number;
    timer?: boolean;
    /** results halve at once above this many GPU ms */
    edge?: number;
  }
  /** A chip that draws and tracks at once: 60 Hz screen, fill-bound pictures, results that collapse once drawing takes too much. */
  class Rig {
    t = 0; id = 0; changes: { t: number; share: number }[] = []; frame = 0; results = 0;
    private due = 0;
    constructor(readonly g: ResolutionGovernor, public m: Machine) {}
    run(seconds: number, loading = false) {
      const { g } = this;
      for (const end = this.t + seconds * 1000; this.t < end;) {
        const { cost, camera = 0, tolerates = 5, cpu = 0, timer = true, edge = Infinity } = this.m;
        const gpu = cost * g.share * (g.msaa ? 1.75 : 1), dt = this.frame = Math.ceil(Math.max(gpu, cpu, 1) / 16.667) * 16.667;
        this.results = camera && Math.min(camera, camera * (gpu > edge ? 0.45 : (tolerates / gpu) ** 2));
        this.t += dt; this.due += (this.results * dt) / 1000;
        this.id += Math.floor(this.due); this.due %= 1;
        const load = camera ? { loading, resultFps: this.results, cameraFps: camera, latencyMs: 1200 / this.results } : null;
        if (g.sample({ dt, gpuMs: timer ? gpu : 0, frameId: this.id, load })) this.changes.push({ t: this.t / 1000, share: g.share });
      }
      return this;
    }
  }
  const rig = (m: Machine, l: Partial<Limits> = {}) => new Rig(new ResolutionGovernor({ ...LIMITS, ...l }), m);

  it('leaves a fast machine alone, with and without tracking', () => {
    for (const camera of [0, 30, 60]) for (const timer of [true, false]) expect(rig({ cost: 2, camera, timer }).run(60).changes).toEqual([]);
  });

  it('gives way to starving hand tracking within two seconds although the picture is smooth', () => {
    for (const cost of [8, 12, 16]) for (const timer of [true, false]) {
      const r = rig({ cost, camera: 30, timer }).run(1.5);
      expect(r.g.share, `${cost} ms`).toBeLessThan(0.7);
      r.run(timer ? 1.5 : 4);
      expect(r.results, `${cost} ms`).toBeGreaterThan(22);
      expect(r.frame).toBeLessThan(17);
    }
  });

  it('does not touch the resolution because a camera delivers few pictures in the dark', () => {
    expect(rig({ cost: 4, camera: 12 }).run(60).changes).toEqual([]);
  });

  it('finds its level under a sudden heavy load, whatever the moment it starts', () => {
    for (const ms of [24, 33, 40, 50, 60, 70, 80, 120]) for (const phase of [0, 0.2, 0.4, 0.6]) for (const timer of [true, false]) {
      const r = rig({ cost: 2, timer }).run(20 + phase);
      r.m.cost = ms; r.run(20);
      expect(r.frame, `${ms} ms, phase ${phase}, timer ${timer}`).toBeLessThan(ms > 90 ? 34 : 17); // 120 ms: even the smallest picture takes 21
    }
  });

  it('comes back once the load has gone, in few steps', () => {
    const r = rig({ cost: 60 }).run(20), low = r.g.share;
    expect(low).toBeLessThan(0.3);
    r.m.cost = 3; r.changes.length = 0; r.run(20);
    expect(r.g.share).toBe(1);
    expect(r.changes.length).toBeLessThan(4);
  });

  it('comes back without a GPU timer as well', () => {
    const r = rig({ cost: 40, timer: false }).run(20);
    r.m.cost = 2; r.run(90);
    expect(r.g.share).toBe(1);
  });

  it('puts the resolution back when lowering it does not help, and is still there when it does later', () => {
    for (const timer of [true, false]) {
      const r = rig({ cost: 3, cpu: 30, timer }).run(20);
      expect(r.g.share).toBeCloseTo(1, 6);
      r.m = { cost: 60, timer }; r.run(45);
      expect(r.frame).toBeLessThan(17);
    }
  });

  it('finds the edge below which tracking recovers although the first step changes nothing', () => {
    for (const edge of [1.9, 2.4, 2.9]) {
      const r = rig({ cost: 3.8, camera: 30 }).run(10);
      expect(r.changes).toEqual([]);
      r.m.edge = edge; r.run(4);
      expect(r.results, `edge at ${edge} ms`).toBeGreaterThan(28);
      r.changes.length = 0; let starved = 0;
      for (let i = 0; i < 1200; i++) if (r.run(0.5).results < 20) starved++;
      expect(starved / 1200, `edge at ${edge} ms, share of ten minutes`).toBeLessThan(0.03);
      expect(r.changes.length).toBeLessThan(20);
    }
  });

  it('ignores single hitches, a hidden window and the time while models load', () => {
    const g = new ResolutionGovernor(LIMITS);
    for (let i = 0; i < 6000; i++) expect(g.sample({ dt: i % 50 ? 16.7 : i % 100 ? 500 : 5000, gpuMs: 2, frameId: i, load: null })).toBe(false);
    expect(rig({ cost: 100, camera: 30 }).run(20, true).changes).toEqual([]);
  });

  it('starts low on an integrated chip and climbs to what fits, then stays there', () => {
    const r = rig({ cost: 7, camera: 30, tolerates: 5 }, { start: 0.35, eager: true, msaa: true }).run(12), found = r.g.share;
    expect(found).toBeGreaterThan(0.45); expect(found * 7).toBeLessThan(5);
    expect(r.results).toBeGreaterThan(27);
    r.changes.length = 0; r.run(300);
    expect(r.changes).toEqual([]);
  });

  it('does not pump when the timer promises more than tracking can bear', () => {
    const r = rig({ cost: 5, camera: 30, tolerates: 2.2 }, { start: 0.35 }).run(600);
    expect(r.changes.length).toBeLessThan(16); // doubling waits: a try now and then in ten minutes
    expect(r.results).toBeGreaterThan(24);
  });

  it('spends what is left on multisampling and gives that up first', () => {
    const r = rig({ cost: 1.5, camera: 30 }, { start: 0.35, eager: true, msaa: true }).run(25);
    expect([r.g.share, r.g.msaa]).toEqual([1, true]);
    r.m.cost = 3.6; r.run(2);
    expect(r.g.msaa).toBe(false); expect(r.g.share).toBeGreaterThan(0.7);
    r.g.allow(false); r.run(3); r.g.allow(true);
    expect(r.g.msaa).toBe(false); // it was off before, so it does not come back by itself
  });

  it('keeps the number of pixels when the window changes, but never less than a fresh start would give', () => {
    const size = (pixels: number, start = 1.4e6) => ({ ...LIMITS, pixels, start: start / pixels });
    const g = new ResolutionGovernor(size(1.3e6)); // a small window on an integrated chip ...
    expect(g.share).toBe(1);
    g.resize(size(4.2e6)); expect(g.share).toBeCloseTo(1 / 3, 6); // ... that fills the screen
    g.resize(size(2.8e6)); expect(g.share).toBeCloseTo(0.5, 6);
    g.resize(size(0.4e6)); expect(g.share).toBe(1); // smaller than the floor
    g.resize(size(4.2e6, 4.2e6)); expect(g.share).toBe(1); // a strong chip
    const r = rig({ cost: 16, camera: 30 }).run(5), drawn = r.g.share * 4.2e6;
    r.g.resize(size(3e6, 3e6)); expect(r.g.share * 3e6).toBeCloseTo(drawn, 0); // it has had trouble: stay careful
  });
});

describe('drawing pace', () => {
  /** pictures per second on a panel; busy(i) = extra ms the i-th frame arrives late */
  const rate = (hz: number, seconds = 5, loading = false, jitter = 0) => {
    const p = createPacer(); let n = 0, i = 0;
    for (let t = 0; t < (seconds + 1) * 1000; t = (++i * 1000) / hz) if (p.shouldDraw(t + jitter * Math.sin(i * 7.3), loading) && t >= 1000) n++;
    return n / seconds;
  };
  it('draws whole fractions of the display rate, near 60 and never below 48', () => {
    for (const [hz, want] of [[50, 50], [60, 60], [75, 75], [90, 90], [100, 100], [120, 60], [144, 72], [165, 55], [240, 60], [360, 60]]) for (const jitter of [0, 0.4])
      expect(Math.abs(rate(hz, 5, false, jitter) - want), `${hz} Hz`).toBeLessThan(1);
  });
  it('draws about ten pictures a second while the models load, and at once afterwards', () => {
    for (const hz of [60, 120, 165]) expect(Math.abs(rate(hz, 5, true) - 10), `${hz} Hz`).toBeLessThan(1);
    const p = createPacer();
    for (let t = 0; t < 1000; t += 1000 / 60) p.shouldDraw(t, true);
    expect([p.shouldDraw(1200, true), p.shouldDraw(1217, true), p.shouldDraw(1233, false)]).toEqual([true, false, true]);
  });
  it('does not wait longer when the browser drops frames', () => {
    const p = createPacer();
    for (let t = 0; t < 1000; t += 1000 / 120) p.shouldDraw(t, false);
    let last = 1000, worst = 0; // every other frame is lost
    for (let t = 1000; t < 2000; t += 1000 / 60) if (p.shouldDraw(t, false)) { worst = Math.max(worst, t - last); last = t; }
    expect(worst).toBeLessThan(17);
  });
});
