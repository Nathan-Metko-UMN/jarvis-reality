import { AnimationMixer, type Material, Group, LineSegments, Mesh, type MeshStandardMaterial, type Object3D, Quaternion, type ShaderMaterial, type Texture, Vector3 } from 'three';
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js';
import { clamp, damp, smoothstep } from '../core/math';
import type { ModelAsset, Spin } from './build';
import type { GeometryClient } from './geometry-client';
import { type Body, type Pose, worldHalf } from './interaction';
import { type ModelUniforms, createModelUniforms, depthMaterial, hologramMaterial, lineMaterial, patchMaterial } from './shaders';

export const STYLES = ['original', 'hologram', 'wireframe'] as const;
export type StyleName = (typeof STYLES)[number];

const MATERIALISE = 0.85, DISSOLVE = 0.4, GLIDE = 0.28;
const tmp = new Vector3();
let counter = 0;

interface Surface { mesh: Mesh; original: Material | Material[]; depth: Mesh | null; lines: LineSegments | null; chunk: number; fx: boolean }

/** One object in the room: a cheap copy of an asset with its own pose, style and effects. */
export class Model implements Body {
  readonly id = `m${++counter}`;
  readonly root = new Group();
  readonly position = this.root.position;
  readonly quaternion = this.root.quaternion;
  readonly half = new Vector3();
  readonly velocity = new Vector3();
  readonly spin = new Vector3();
  /** wanted separation; the drawn one eases towards it */
  explode = 0;
  hovered = false;
  held = 0;
  style: StyleName = 'original';
  readonly home = { p: new Vector3(), q: new Quaternion(), s: 1 };
  readonly uniforms: ModelUniforms = createModelUniforms();
  /** < 0 = not started, 0..1 while appearing, 1 = there */
  private appear = 0;
  private vanish = -1;
  private onGone: (() => void) | null = null;
  private readonly surfaces: Surface[] = [];
  private readonly spinners: { node: Object3D; spin: Spin; rest: Quaternion }[] = [];
  private mixer: AnimationMixer | null = null;
  private holo: Material | null = null;
  private depthMat: Material | null = null;
  private thin: Material | null = null;
  private bright: Material | null = null;
  private glide: { t: number; p: Vector3; q: Quaternion; s: number; p1: Vector3; q1: Quaternion; s1: number } | null = null;
  private disposed = false;

  constructor(readonly name: string, readonly asset: ModelAsset, private readonly geometry: GeometryClient, envMap: Texture | null) {
    asset.retain();
    const content = cloneSkinned(asset.template) as Group;
    this.root.name = name;
    this.root.add(content);
    this.half.copy(asset.half);
    const patched = new Map<Material, Material>();
    const own = (m: Material) => {
      let c = patched.get(m);
      if (!c) {
        c = patchMaterial(m.clone(), this.uniforms);
        const s = c as MeshStandardMaterial;
        if (envMap && s.isMeshStandardMaterial && !s.envMap) { s.envMap = envMap; s.envMapIntensity = 1; }
        patched.set(m, c);
      }
      return c;
    };
    content.traverse((o) => {
      const spin = o.userData.spin as Spin | undefined;
      if (spin) this.spinners.push({ node: o, spin, rest: o.quaternion.clone() });
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(own) : own(mesh.material);
      const chunk = (mesh.userData.chunk as number | undefined) ?? -1;
      this.surfaces.push({ mesh, original: mesh.material, depth: null, lines: null, chunk, fx: asset.chunks[chunk]?.material.userData.fx === true });
    });
    if (asset.clips.length) {
      this.mixer = new AnimationMixer(content);
      for (const c of asset.clips) this.mixer.clipAction(c).play();
    }
    this.uniforms.jvRevealOn.value = 1;
  }

  get size() { return this.root.scale.x; }
  setScale(s: number) { this.root.scale.setScalar(s); }
  get grabbable() { return this.vanish < 0; }
  /** true while materialising */
  get arriving() { return this.appear < 1; }

  place(p: Vector3, q: Quaternion, s: number): void {
    this.position.copy(p); this.quaternion.copy(q); this.setScale(s);
    this.home.p.copy(p); this.home.q.copy(q); this.home.s = s;
  }

  /** Ease to a pose (undo, reset). */
  glideTo(p: Vector3, q: Quaternion, s: number): void {
    this.velocity.set(0, 0, 0); this.spin.set(0, 0, 0);
    this.glide = { t: 0, p: this.position.clone(), q: this.quaternion.clone(), s: this.size, p1: p.clone(), q1: q.clone(), s1: s };
  }
  stopGlide(): void { this.glide = null; }
  /** Where it is or is on its way to. */
  pose(): Pose {
    const g = this.glide;
    return g ? { body: this, p: g.p1.clone(), q: g.q1.clone(), s: g.s1 } : { body: this, p: this.position.clone(), q: this.quaternion.clone(), s: this.size };
  }

  setStyle(style: StyleName): void {
    this.style = style;
    const u = this.uniforms;
    if (style !== 'original') {
      this.holo ??= hologramMaterial(u);
      this.thin ??= lineMaterial(u, 0.42);
      this.bright ??= lineMaterial(u, 0.95);
      this.depthMat ??= depthMaterial(u);
      if (this.surfaces.some((s) => s.chunk >= 0)) {
        this.asset.ensureLines(this.geometry).then(() => { if (!this.disposed) { this.addLines(); this.show(); } }, (e) => console.warn('[workspace] edges:', e));
      }
    }
    this.show();
  }

  private addLines(): void {
    // Thousands of additive lines in the same place add up to white: the denser the drawing, the fainter each stroke.
    const n = this.asset.chunks.reduce((t, c) => t + (c.lines ? c.lines.getAttribute('position').count / 2 : 0), 0);
    const k = clamp(1.05 - 0.36 * Math.log10(Math.max(1, n / 600)), 0.16, 1);
    (this.bright as ShaderMaterial).uniforms.uGain.value = 0.9 * k;
    (this.thin as ShaderMaterial).uniforms.uGain.value = 0.4 * Math.sqrt(k);
    for (const s of this.surfaces) {
      const g = s.chunk >= 0 ? this.asset.chunks[s.chunk]?.lines : null;
      if (!g || s.lines || s.fx) continue;
      s.lines = new LineSegments(g, this.bright!);
      s.lines.frustumCulled = false;
      s.lines.renderOrder = 12;
      s.mesh.parent!.add(s.lines);
    }
  }

  private show(): void {
    const { style } = this;
    for (const s of this.surfaces) {
      const holo = style === 'hologram', wire = style === 'wireframe';
      // until the edges have been computed (or for skinned meshes, which have none) wireframe shows the hologram
      // stand-ins such as motion blur only make sense with real shading
      const surface = style === 'original' || (!s.fx && (!wire || !s.lines));
      s.mesh.visible = surface;
      s.mesh.material = style === 'original' ? s.original : this.holo!;
      s.mesh.renderOrder = style === 'original' ? 0 : 11;
      if (surface && style !== 'original' && !s.depth) {
        s.depth = s.mesh.clone(false);
        s.depth.material = this.depthMat!;
        s.depth.renderOrder = 10;
        s.mesh.parent!.add(s.depth);
      }
      if (s.depth) s.depth.visible = surface && style !== 'original';
      if (s.lines) { s.lines.visible = holo || wire; s.lines.material = wire ? this.bright! : this.thin!; }
    }
  }

  /** Reverse materialise, then call back. */
  dissolve(done: () => void): void { this.vanish = 0; this.onGone = done; this.velocity.set(0, 0, 0); this.spin.set(0, 0, 0); this.glide = null; }

  /** Bring back after a deletion was undone. */
  revive(): void { this.vanish = -1; this.onGone = null; this.appear = 0; this.uniforms.jvRevealOn.value = 1; }

  update(dt: number, time: number): void {
    const u = this.uniforms;
    u.jvTime.value = time;
    u.jvPulse.value = 1 + 0.16 * Math.sin(time * 2.3) + 0.05 * Math.sin(time * 7.1);
    for (const { node, spin, rest } of this.spinners) {
      let a = time * spin.speed;
      if (spin.step) { const t = (time + spin.step.phase) / spin.step.period, i = Math.floor(t); a = (i + smoothstep(0.55, 1, t - i)) * (Math.PI / 2) * Math.sign(spin.speed); }
      tmp.set(spin.axis === 'x' ? 1 : 0, spin.axis === 'y' ? 1 : 0, spin.axis === 'z' ? 1 : 0);
      node.quaternion.setFromAxisAngle(tmp, a % (Math.PI * 2)).premultiply(rest);
    }
    this.mixer?.update(dt);

    if (this.held) this.glide = null;
    const g = this.glide;
    if (g) {
      g.t = Math.min(1, g.t + dt / GLIDE);
      const k = 1 - (1 - g.t) ** 3;
      this.position.lerpVectors(g.p, g.p1, k); this.quaternion.slerpQuaternions(g.q, g.q1, k); this.setScale(g.s + (g.s1 - g.s) * k);
      if (g.t >= 1) { this.position.copy(g.p1); this.quaternion.copy(g.q1); this.setScale(g.s1); this.glide = null; }
    }

    const e = u.jvExplode;
    e.value += (this.explode - e.value) * damp(11, dt);
    if (Math.abs(this.explode - e.value) < 5e-4) e.value = this.explode;
    this.half.lerpVectors(this.asset.half, this.asset.halfExploded, e.value);
    u.jvScale.value = this.size;
    const glow = this.held ? 1 : this.hovered ? 0.6 : 0;
    u.jvGlow.value += (glow - u.jvGlow.value) * damp(14, dt);

    const wh = worldHalf(this, tmp);
    u.jvDepth.value.x = this.position.z; u.jvDepth.value.y = Math.max(0.05, wh.z);
    if (this.vanish >= 0) {
      this.vanish += dt / DISSOLVE;
      u.jvRevealOn.value = 1;
      u.jvReveal.value = this.position.y + wh.y * (1 - 2 * Math.min(1, this.vanish)) ;
      if (this.vanish >= 1) { const f = this.onGone; this.onGone = null; f?.(); }
    } else if (this.appear < 1) {
      this.appear = Math.min(1, this.appear + dt / MATERIALISE);
      const k = clamp(this.appear / 0.86);
      u.jvReveal.value = this.position.y + wh.y * (2.04 * (k * k * (3 - 2 * k)) - 1.02);
      u.jvRevealOn.value = 1 - smoothstep(0.86, 1, this.appear);
      if (this.appear >= 1) { u.jvReveal.value = 1e5; u.jvRevealOn.value = 0; }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.root.removeFromParent();
    this.mixer?.stopAllAction();
    for (const s of this.surfaces) for (const m of Array.isArray(s.original) ? s.original : [s.original]) m.dispose();
    for (const m of [this.holo, this.depthMat, this.thin, this.bright]) m?.dispose();
    this.asset.release();
  }
}
