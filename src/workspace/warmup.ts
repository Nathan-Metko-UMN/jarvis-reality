import { BufferAttribute, BufferGeometry, Group, HalfFloatType, LineSegments, type Material, Mesh, MeshBasicMaterial, type Object3D, Scene, Texture, type WebGLRenderer, WebGLRenderTarget } from 'three';
import type { World } from '../core/types';
import { createModelUniforms, depthMaterial, hologramMaterial, lineMaterial } from './shaders';

const nextFrame = () => new Promise<void>((r) => setTimeout(r, 17));
/** A driver that never reports a program as ready must not keep the model away. */
const PATIENCE = 2500;

/**
 * Gives the graphics card everything a new model needs before it is shown: programs in the background, then one texture
 * or mesh per frame. Otherwise all of it happens inside the first picture that contains the model.
 */
export class Warmup {
  private readonly renderer: WebGLRenderer | null;
  private target: WebGLRenderTarget | null = null;
  private readonly stage = new Scene();
  private readonly flat = new MeshBasicMaterial();
  private kit: Group | null = null;
  private disposed = false;
  constructor(private readonly world: World) { this.renderer = world.renderer ?? null; }
  get idle() { return !this.renderer; }

  private async compile(o: Object3D): Promise<void> {
    const r = this.renderer!, before = r.getRenderTarget();
    // Programs differ between the canvas and an off-screen picture, and the room is always drawn off screen.
    this.target ??= new WebGLRenderTarget(1, 1, { type: HalfFloatType });
    r.setRenderTarget(this.target);
    let ready: Promise<unknown>;
    try { ready = r.compileAsync(o, this.world.camera, this.world.scene); } finally { r.setRenderTarget(before); }
    let timer = 0;
    await Promise.race([ready, new Promise((ok) => { timer = setTimeout(ok, PATIENCE) as unknown as number; })]);
    clearTimeout(timer);
  }

  /** `stop`: nobody is waiting for it any more. */
  async model(root: Object3D, stop: () => boolean): Promise<void> {
    const r = this.renderer;
    if (!r || r.getContext().isContextLost()) return;
    try {
      const textures = new Set<Texture>(), shapes = new Set<BufferGeometry>();
      root.traverse((o) => {
        const m = o as Mesh;
        if (!m.isMesh) return;
        shapes.add(m.geometry);
        for (const x of Array.isArray(m.material) ? m.material : [m.material]) for (const v of Object.values(x)) if (v instanceof Texture && v !== this.world.scene.environment && v.image) textures.add(v);
      });
      await this.compile(root);
      for (const t of textures) { if (stop() || this.disposed) return; r.initTexture(t); await nextFrame(); }
      const probe = new Mesh(new BufferGeometry(), this.flat);
      probe.frustumCulled = false;
      let points = 0;
      for (const g of shapes) {
        if (stop() || this.disposed) return;
        const { start, count } = g.drawRange;
        // drawing a single triangle sends the whole mesh
        g.setDrawRange(0, 3);
        probe.geometry = g; this.stage.add(probe);
        const before = r.getRenderTarget();
        r.setRenderTarget(this.target);
        try { r.render(this.stage, this.world.camera); } finally { r.setRenderTarget(before); g.setDrawRange(start, count); this.stage.clear(); }
        if ((points += g.getAttribute('position')?.count ?? 0) > 60000) { points = 0; await nextFrame(); }
      }
    } catch (e) { console.warn('[workspace] warm-up:', e); }   // it only costs a hitch
  }

  /** The other looks and the markers, so that the first change of style does not stop the picture. */
  async looks(markers: Object3D): Promise<void> {
    if (!this.renderer || this.kit || this.disposed) return;
    const u = createModelUniforms(), g = new BufferGeometry(), kit = (this.kit = new Group());
    g.setAttribute('position', new BufferAttribute(new Float32Array(9), 3)); g.setAttribute('normal', new BufferAttribute(new Int16Array(12), 4, true)); g.setAttribute('aExplode', new BufferAttribute(new Int16Array(12), 4, true));
    kit.add(new Mesh(g, hologramMaterial(u)), new Mesh(g, depthMaterial(u)), new LineSegments(g, lineMaterial(u, 1)));
    try { await this.compile(markers); await nextFrame(); if (!this.disposed) await this.compile(kit); } catch (e) { console.warn('[workspace] warm-up:', e); }
  }

  dispose(): void {
    this.disposed = true;
    this.target?.dispose(); this.flat.dispose();
    this.kit?.traverse((o) => { const m = o as Mesh; m.geometry?.dispose(); (m.material as Material | undefined)?.dispose(); });
  }
}
