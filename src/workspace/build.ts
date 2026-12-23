import {
  type AnimationClip, Box3, BufferAttribute, BufferGeometry, Color, Group, type InstancedMesh, type Material, Matrix3, Matrix4, Mesh,
  type MeshBasicMaterial, type MeshPhongMaterial, type MeshPhysicalMaterial, MeshStandardMaterial, Object3D, PropertyBinding, type SkinnedMesh, Sphere, Texture, Vector3,
} from 'three';
import { LoadError } from './files';
import type { GeometryClient } from './geometry-client';
import { creaseNormals } from './geometry';

/** Every model is normalised so that its longest side has this length at scale 1. */
export const FIT = 2.2;
/** aExplode is a normalised int16; this is the offset ±1 stands for, in normalised model units. */
export const EXPLODE_RANGE = 4;
const MAX_VERTICES = 32e6;
const SLICE_MS = 10;
/** vertices between checks of the time slice */
const BATCH = 1 << 16;

/** One draw call. `anchor` = the animated node it rides on, null = the model itself. */
export interface Chunk { geometry: BufferGeometry; material: Material; lines: BufferGeometry | null }
export interface Spin { axis: 'x' | 'y' | 'z'; speed: number; step?: { period: number; phase: number } }

export interface BuildInput {
  root: Object3D; clips?: AnimationClip[]; unit?: string; zUp?: boolean;
}

/** Shared, immutable result of loading: any number of models can show it. */
export class ModelAsset {
  readonly template = new Group();
  readonly chunks: Chunk[] = [];
  clips: AnimationClip[] = [];
  triangles = 0;
  parts: string[] = [];
  /** in the units of the file, in the file's own x, y, z */
  readonly size = new Vector3();
  unit = '';
  /** normalised half extents, together and pulled apart */
  readonly half = new Vector3();
  readonly halfExploded = new Vector3();
  explodable = false;
  private refs = 0;
  private lines: Promise<void> | null = null;
  readonly extraMaterials = new Set<Material>();

  retain(): this { this.refs++; return this; }
  release(): void { if (--this.refs <= 0) this.dispose(); }

  /** Drop GPU copies only; three uploads them again if the model comes back (undo). */
  freeGpu(): void {
    this.each((g) => g.dispose());
    for (const t of this.textures()) t.dispose();
  }

  private each(f: (g: BufferGeometry) => void): void {
    this.template.traverse((o) => { const g = (o as Mesh).geometry; if (g) f(g); });
    for (const c of this.chunks) if (c.lines) f(c.lines);
  }

  private textures(): Set<Texture> {
    const out = new Set<Texture>();
    const scan = (m: Material) => { for (const v of Object.values(m)) if (v instanceof Texture) out.add(v); };
    for (const c of this.chunks) scan(c.material);
    for (const m of this.extraMaterials) scan(m);
    return out;
  }

  /** Edge lines, computed in the worker on first use and shared by all copies. */
  ensureLines(client: GeometryClient): Promise<void> {
    return (this.lines ??= (async () => {
      for (const c of this.chunks) {
        const g = c.geometry, p = g.getAttribute('position');
        if (!p || p.count > 9e6) continue;
        const e = g.getAttribute('aExplode');
        const r = await client.run('edges', { position: p.array as Float32Array, index: (g.index?.array as Uint32Array) ?? null, explode: (e?.array as Int16Array) ?? null });
        if (!r.position.length) continue;
        const l = new BufferGeometry();
        l.setAttribute('position', new BufferAttribute(r.position, 3));
        if (r.explode) l.setAttribute('aExplode', new BufferAttribute(r.explode, 4, true));
        c.lines = l;
      }
    })());
  }

  private dispose(): void {
    this.each((g) => g.dispose());
    for (const t of this.textures()) { t.dispose(); (t.source?.data as ImageBitmap | null)?.close?.(); }
    for (const c of this.chunks) c.material.dispose();
    for (const m of this.extraMaterials) m.dispose();
    this.chunks.length = 0;
    this.template.clear();
  }
}

interface Item {
  mesh: Mesh; anchor: Object3D | null; part: number;
  /** local -> anchor space (anchored) or -> source root space */
  toAnchor: Matrix4; toRoot: Matrix4;
}
interface Segment { item: Item; start: number; count: number; }
interface Bucket { material: Material; bake: boolean; anchor: Object3D | null; segments: Segment[]; vertices: number; indices: number }

const visibleIn = (o: Object3D, root: Object3D) => { for (let n: Object3D | null = o; n; n = n.parent) { if (!n.visible) return false; if (n === root) break; } return true; };

export async function buildAsset(input: BuildInput, geometry: GeometryClient, onProgress: (f: number) => void = () => {}): Promise<ModelAsset> {
  const { root, clips = [], unit = '', zUp = false } = input;
  let sliceStart = performance.now();
  /** keep frames coming while a big model is assembled */
  const breathe = async () => { if (performance.now() - sliceStart > SLICE_MS) { await new Promise((r) => setTimeout(r)); sliceStart = performance.now(); } };

  const asset = new ModelAsset();
  asset.unit = unit;
  asset.clips = chooseClips(clips);
  root.updateMatrixWorld(true);
  const rootInv = root.matrixWorld.clone().invert();

  nameTargets(root, asset.clips);
  const animated = new Set<string>();
  for (const c of asset.clips) for (const t of c.tracks) { const n = PropertyBinding.parseTrackName(t.name).nodeName; if (n) animated.add(n); }
  const isAnchor = (o: Object3D) => !!o.userData.spin || (animated.has(o.name));

  // ── collect ──
  const items: Item[] = [], loose: Mesh[] = [], extras: Object3D[] = [], drop: Object3D[] = [];
  const partOf = new Map<Object3D, number>(), partObjects: Object3D[] = [];
  let anchors = 0;
  root.traverse((o) => {
    if (isAnchor(o)) anchors++;
    const mesh = o as Mesh;
    if ((o as any).isLight || (o as any).isCamera) { if ((o as any).isLight) (o as any).intensity = 0; drop.push(o); return; }
    if ((o as any).isLine || (o as any).isPoints) { if (visibleIn(o, root)) extras.push(o); else drop.push(o); return; }
    if (!mesh.isMesh) return;
    if (!visibleIn(o, root) || !mesh.geometry?.getAttribute('position')?.count) { drop.push(o); return; }
    if ((mesh as SkinnedMesh).isSkinnedMesh || (mesh.morphTargetInfluences?.length ?? 0) > 0) { loose.push(mesh); return; }
    let anchor: Object3D | null = null, partRoot: Object3D = o;
    for (let n: Object3D | null = o; n && n !== root; n = n.parent) {
      if (!anchor && isAnchor(n)) anchor = n;
      if (n.userData.part) partRoot = n;
    }
    let part = partOf.get(partRoot);
    if (part === undefined) { part = partObjects.length; partObjects.push(partRoot); partOf.set(partRoot, part); }
    const toRoot = new Matrix4().multiplyMatrices(rootInv, mesh.matrixWorld);
    const toAnchor = anchor ? new Matrix4().copy(anchor.matrixWorld).invert().multiply(mesh.matrixWorld) : toRoot;
    const inst = mesh as InstancedMesh;
    if (inst.isInstancedMesh) {
      const m = new Matrix4();
      for (let i = 0; i < inst.count; i++) {
        inst.getMatrixAt(i, m);
        const own = partObjects.length; partObjects.push(partRoot);
        items.push({ mesh, anchor, part: own, toRoot: toRoot.clone().multiply(m), toAnchor: toAnchor.clone().multiply(m) });
      }
    } else items.push({ mesh, anchor, part, toRoot, toAnchor });
  });
  for (const o of drop) if (!o.children.length) o.removeFromParent();
  if (!items.length && !loose.length && !extras.length) throw new LoadError('contains no visible 3D geometry.');

  // ── bounds ──
  const boxes = partObjects.map(() => new Box3()), all = new Box3(), v = new Vector3();
  let vertices = 0;
  for (const it of items) {
    const p = it.mesh.geometry.getAttribute('position'), box = boxes[it.part];
    vertices += p.count;
    for (let i = 0; i < p.count; i++) {
      if (i % BATCH === BATCH - 1) await breathe();
      v.fromBufferAttribute(p, i).applyMatrix4(it.toRoot);
      if (Number.isFinite(v.x + v.y + v.z)) box.expandByPoint(v);
    }
    await breathe();
  }
  if (vertices > MAX_VERTICES) throw new LoadError(`is too detailed (${Math.round(vertices / 1e6)} million points). Export it with less detail.`);
  for (const b of boxes) all.union(b);
  const looseBox = new Box3();
  for (const o of [...loose, ...extras]) looseBox.expandByObject(o, true);
  if (!looseBox.isEmpty()) all.union(looseBox.applyMatrix4(rootInv));
  const size = all.getSize(new Vector3()), longest = Math.max(size.x, size.y, size.z);
  if (!(longest > 0) || !Number.isFinite(longest)) throw new LoadError('contains no usable geometry.');
  asset.size.set(size.x, zUp ? size.z : size.y, zUp ? size.y : size.z);
  const k = FIT / longest, centre = all.getCenter(new Vector3());
  const fit = new Matrix4().makeScale(k, k, k).multiply(new Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z));
  asset.half.copy(size).multiplyScalar(k / 2);
  // flat or linear things still need a volume that can be hit and framed
  asset.half.max(v.set(0.02, 0.02, 0.02));
  for (const it of items) await shareVertices(it.mesh.geometry, geometry);
  onProgress(0.25);

  // ── parts and where they go when pulled apart ──
  let split: Uint32Array | null = null;         // part per triangle, when a single part is divided
  let partBoxes = boxes;
  asset.parts = partObjects.map((o) => o.name || 'Part');
  if (items.length === 1) {
    const s = await splitSingle(items[0], geometry, breathe);
    if (s) { split = s.ofTriangle; partBoxes = s.boxes; asset.parts = s.boxes.map((_, i) => `${asset.parts[0] ?? 'Part'} ${i + 1}`); }
  }
  const offsets = explodeOffsets(partBoxes.map((b) => b.clone().applyMatrix4(fit)), asset.half, partObjects, split !== null);
  const apart = new Box3(new Vector3().copy(asset.half).negate(), asset.half.clone());
  partBoxes.forEach((b, i) => { if (!b.isEmpty()) apart.union(b.clone().applyMatrix4(fit).translate(offsets[i])); });
  asset.halfExploded.set(Math.max(apart.max.x, -apart.min.x), Math.max(apart.max.y, -apart.min.y), Math.max(apart.max.z, -apart.min.z));
  asset.explodable = offsets.some((o) => o.lengthSq() > 1e-6);

  // ── merge into one draw call per material and moving node ──
  const converted = new Map<Material, Material>(), buckets = new Map<string, Bucket>(), anchorId = new Map<Object3D, number>();
  for (const it of items) {
    const g = it.mesh.geometry, count = g.index ? g.index.count : g.getAttribute('position').count;
    const list = Array.isArray(it.mesh.material) ? it.mesh.material : [it.mesh.material];
    const groups = Array.isArray(it.mesh.material) && g.groups.length ? g.groups : [{ start: 0, count, materialIndex: 0 }];
    if (it.anchor && !anchorId.has(it.anchor)) anchorId.set(it.anchor, anchorId.size + 1);
    for (const gr of groups) {
      const source = list[gr.materialIndex ?? 0] ?? list[0], n = Math.min(gr.count, count - gr.start);
      if (n < 3 || !source || !source.visible) continue;
      let m = converted.get(source);
      if (!m) converted.set(source, (m = convertMaterial(source)));
      const bake = canBake(m);
      const key = `${it.anchor ? anchorId.get(it.anchor) : 0}|${bake ? bakeKey(m as MeshStandardMaterial) : m.uuid}|${bake ? '' : attributeKey(g, m)}`;
      let b = buckets.get(key);
      if (!b) buckets.set(key, (b = { material: m, bake, anchor: it.anchor, segments: [], vertices: 0, indices: 0 }));
      const whole = gr.start === 0 && n === count;
      b.segments.push({ item: it, start: gr.start, count: n });
      b.vertices += whole ? g.getAttribute('position').count : n;
      b.indices += n;
    }
  }
  let done = 0;
  const target = new Map<Object3D | null, Mesh[]>();
  for (const b of buckets.values()) {
    const g = await mergeBucket(b, fit, offsets, split, rootInv, breathe);
    const material = b.bake ? bakedMaterial(b.material as MeshStandardMaterial) : b.material;
    const mesh = new Mesh(g, material);
    mesh.userData.chunk = asset.chunks.length;
    asset.chunks.push({ geometry: g, material, lines: null });
    asset.triangles += b.indices / 3;
    const l = target.get(b.anchor); if (l) l.push(mesh); else target.set(b.anchor, [mesh]);
    onProgress(0.3 + (0.7 * ++done) / buckets.size);
    await breathe();
  }
  for (const m of loose) {
    const g = m.geometry;
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    asset.triangles += (g.index ? g.index.count : g.getAttribute('position').count) / 3;
    const cv = (x: Material) => { let c = converted.get(x); if (!c) converted.set(x, (c = convertMaterial(x))); asset.extraMaterials.add(c); return c; };
    m.material = Array.isArray(m.material) ? m.material.map(cv) : cv(m.material);
    m.userData = { loose: true };
    m.frustumCulled = false; // bones move it outside its rest bounds
  }
  for (const e of extras) { const m = (e as Mesh).material; for (const x of Array.isArray(m) ? m : [m]) asset.extraMaterials.add(x); }

  // ── the graph that gets drawn: keep nodes only if something moves or cannot be merged ──
  const merged = target.get(null);
  if (merged) asset.template.add(...merged);
  if (anchors || loose.length || extras.length) {
    const seen = new Set(items.map((i) => i.mesh));
    const attach = new Map(target);
    const swapped = new Map<Object3D, Object3D>();
    for (const m of seen) swapped.set(m, demote(m));
    for (const [a, meshes] of attach) if (a) (swapped.get(a) ?? a).add(...meshes);
    const holder = new Group();
    root.removeFromParent();
    // root's own transform is part of rootInv, so it must not apply again
    root.position.set(0, 0, 0); root.quaternion.identity(); root.scale.set(1, 1, 1); root.updateMatrix();
    holder.matrixAutoUpdate = true;
    holder.scale.setScalar(k);
    holder.position.copy(centre).multiplyScalar(-k);
    holder.add(root);
    asset.template.add(holder);
  }
  // sources that were copied into merged buffers
  const kept = new Set(loose.map((m) => m.geometry));
  for (const it of items) if (!kept.has(it.mesh.geometry)) it.mesh.geometry.dispose();
  asset.triangles = Math.round(asset.triangles);
  onProgress(1);
  return asset;
}

/** Replace a mesh by an empty node with the same identity, so animations and children keep working. */
function demote(m: Mesh): Object3D {
  const o = new Object3D();
  o.name = m.name; if (m.userData.spin) o.userData.spin = m.userData.spin;
  o.position.copy(m.position); o.quaternion.copy(m.quaternion); o.scale.copy(m.scale);
  if (!m.matrixAutoUpdate) { o.matrixAutoUpdate = false; o.matrix.copy(m.matrix); }
  const parent = m.parent;
  if (parent) { const i = parent.children.indexOf(m); o.parent = parent; parent.children[i] = o; m.parent = null; }
  for (const c of [...m.children]) o.add(c);
  return o;
}

/** Unnamed nodes are animated by uuid, which copies of the model would not keep. */
function nameTargets(root: Object3D, clips: AnimationClip[]): void {
  const byId = new Map<string, string>();
  for (const c of clips) for (const t of c.tracks) {
    const id = PropertyBinding.parseTrackName(t.name).nodeName;
    let name = byId.get(id);
    if (!name) {
      const node = root.getObjectByProperty('uuid', id);
      if (!node) continue;
      byId.set(id, (name = node.name = `node_${byId.size}_${id.slice(0, 8)}`));
    }
    t.name = name + t.name.slice(t.name.indexOf(id) + id.length);
  }
}

/** The first clip, plus every other clip that moves different things (exporters often write one clip per object). */
export function chooseClips(clips: AnimationClip[]): AnimationClip[] {
  const used = new Set<string>(), out: AnimationClip[] = [];
  for (const c of clips) {
    if (!c.tracks.length || c.tracks.some((t) => used.has(t.name))) continue;
    for (const t of c.tracks) used.add(t.name);
    out.push(c);
  }
  return out;
}

/** A model that is one solid piece can still be taken apart: loose shells first, then CAD faces. */
async function splitSingle(it: Item, client: GeometryClient, breathe: () => Promise<void>): Promise<{ ofTriangle: Uint32Array; boxes: Box3[] } | null> {
  const g = it.mesh.geometry, p = g.getAttribute('position'), tris = ((g.index ? g.index.count : p.count) / 3) | 0;
  if (tris < 2 || tris > 4e6 || it.anchor) return null;
  const position = new Float32Array(p.count * 3), v = new Vector3();
  for (let i = 0; i < p.count; i++) {
    if (i % BATCH === BATCH - 1) await breathe();
    v.fromBufferAttribute(p, i).applyMatrix4(it.toRoot).toArray(position, i * 3);
  }
  const index = g.index ? new Uint32Array(g.index.array) : null;   // copies in one go, unlike Uint32Array.from
  let { ofTriangle, count } = await client.run('shells', { position, index });
  const faces = it.mesh.userData.faces as Uint32Array | undefined;
  if (count < 2 && faces && faces.length >= 4) {
    // only safe if the faces do not share vertices
    const owner = new Int32Array(p.count).fill(-1);
    ofTriangle = new Uint32Array(tris); count = faces.length / 2;
    for (let f = 0; f < count; f++) for (let t = faces[f * 2]; t <= faces[f * 2 + 1]; t++) {
      ofTriangle[t] = f;
      for (let c = 0; c < 3; c++) { const i = index![t * 3 + c]; if (owner[i] >= 0 && owner[i] !== f) return null; owner[i] = f; }
    }
  }
  if (count < 2 || count > 4000) return null;
  const boxes = Array.from({ length: count }, () => new Box3());
  for (let t = 0; t < tris; t++) {
    if (t % BATCH === BATCH - 1) await breathe();
    for (let c = 0; c < 3; c++) boxes[ofTriangle[t]].expandByPoint(v.fromArray(position, (index ? index[t * 3 + c] : t * 3 + c) * 3));
  }
  return { ofTriangle, boxes };
}

function explodeOffsets(boxes: Box3[], half: Vector3, objects: Object3D[], split: boolean): Vector3[] {
  const c = boxes.map((b) => (b.isEmpty() ? new Vector3() : b.getCenter(new Vector3())));
  const out = c.map((p) => p.clone().multiplyScalar(1.15));
  // Rings, shafts and housings share a centre: stack those along the model's shortest axis instead.
  const axis = half.x <= half.y && half.x <= half.z ? 0 : half.y <= half.z ? 1 : 2;
  const same = c.map((p, i) => i).filter((i) => c[i].length() < 0.06 && !boxes[i].isEmpty());
  if (same.length > 1 && boxes.length > 1) {
    const vol = (i: number) => { const s = boxes[i].getSize(new Vector3()); return s.x * s.y * s.z; };
    same.sort((a, b) => vol(b) - vol(a));
    const step = Math.min(0.5, 1.8 / same.length);
    same.forEach((i, n) => { out[i].setComponent(axis, n === 0 ? 0 : (n % 2 ? 1 : -1) * Math.ceil(n / 2) * step); });
  }
  if (!split) objects.forEach((o, i) => { const e = o.userData.explode as Vector3 | undefined; if (e) out[i].copy(e); });
  for (const o of out) o.clampLength(0, EXPLODE_RANGE);
  return out;
}

// ───────────── materials ─────────────

/** One lighting model for everything, and nothing that needs an extra render pass. */
function convertMaterial(m: Material): Material {
  const s = m as MeshStandardMaterial;
  if (s.isMeshStandardMaterial) {
    const p = m as MeshPhysicalMaterial;
    if (p.isMeshPhysicalMaterial && p.transmission > 0) {
      // Real transmission renders the whole scene again; plain transparency looks nearly the same here.
      const o = Math.min(s.opacity, 1 - 0.72 * p.transmission);
      p.transmission = 0; p.transmissionMap = null; p.thickness = 0;
      s.transparent = true; s.opacity = o; s.depthWrite = false;
    }
    return m;
  }
  if ((m as MeshBasicMaterial).isMeshBasicMaterial) return m;
  const p = m as MeshPhongMaterial, out = new MeshStandardMaterial();
  out.name = m.name; out.side = m.side; out.transparent = m.transparent; out.opacity = m.opacity; out.alphaTest = m.alphaTest;
  out.vertexColors = m.vertexColors; out.depthWrite = m.depthWrite;
  if (p.color) out.color.copy(p.color);
  out.map = p.map ?? null; out.normalMap = p.normalMap ?? null; out.bumpMap = p.bumpMap ?? null; out.bumpScale = p.bumpScale ?? 1;
  if (p.normalScale) out.normalScale.copy(p.normalScale);
  out.alphaMap = p.alphaMap ?? null; out.aoMap = p.aoMap ?? null; out.flatShading = p.flatShading ?? false;
  if (p.emissive) { out.emissive.copy(p.emissive); out.emissiveMap = p.emissiveMap ?? null; out.emissiveIntensity = p.emissiveIntensity ?? 1; }
  out.roughness = p.isMeshPhongMaterial ? Math.min(1, Math.max(0.12, Math.sqrt(2 / ((p.shininess ?? 30) + 2)) * 1.25)) : 0.8;
  const spec = p.specular ? Math.max(p.specular.r, p.specular.g, p.specular.b) : 0;
  out.metalness = Math.min(0.5, spec * 0.5);
  m.dispose();
  return out;
}

/** Plain opaque colours can share one material with the colour stored per vertex: CAD often has hundreds of them. */
function canBake(m: Material): boolean {
  const s = m as MeshStandardMaterial;
  if (!s.isMeshStandardMaterial || (m as MeshPhysicalMaterial).isMeshPhysicalMaterial || s.transparent || s.opacity < 1 || s.alphaTest > 0 || s.userData.keep) return false;
  for (const v of Object.values(m)) if (v instanceof Texture) return false;
  return true;
}
const q = (x: number) => Math.round(x * 16);
const bakeKey = (m: MeshStandardMaterial) =>
  `${q(m.roughness)}/${q(m.metalness)}/${m.side}/${m.flatShading}/${m.emissive.getHex()}/${m.emissiveIntensity}/${m.wireframe}`;

function bakedMaterial(m: MeshStandardMaterial): MeshStandardMaterial {
  const o = m.clone();
  o.color = new Color(1, 1, 1); o.vertexColors = true;
  return o;
}

function attributeKey(g: BufferGeometry, m: Material): string {
  const has = ['uv', 'uv1', 'uv2', 'uv3', 'tangent', 'color'].filter((a) => g.getAttribute(a) && (a !== 'color' || m.vertexColors));
  return `${has.join()}${m.vertexColors && !g.getAttribute('color') ? '!' : ''}`;
}

/** Below this many corners nobody can tell the difference. */
const WORTH_SHARING = 30_000;
async function shareVertices(g: BufferGeometry, geometry: GeometryClient): Promise<void> {
  const count = g.getAttribute('position').count;
  if (g.index || count < WORTH_SHARING || !g.getAttribute('normal') || Object.keys(g.morphAttributes).length) return;
  const list = Object.entries(g.attributes) as [string, BufferAttribute][];
  if (list.some(([, a]) => !a.isBufferAttribute || !(a.array instanceof Float32Array) || a.normalized || a.count !== count)) return;
  const arrays = list.map(([, a]) => a.array as Float32Array), sizes = list.map(([, a]) => a.itemSize);
  try {
    const r = await geometry.run('share', { arrays, sizes, normal: list.findIndex(([name]) => name === 'normal') });
    list.forEach(([name], i) => g.setAttribute(name, new BufferAttribute(r.arrays[i], sizes[i])));
    g.setIndex(new BufferAttribute(r.index, 1));
  } catch { /* the model is only slower to draw */ }
}

// ───────────── merging ─────────────

const i16 = (x: number) => Math.round(Math.max(-1, Math.min(1, x)) * 32767);

async function mergeBucket(b: Bucket, fit: Matrix4, offsets: Vector3[], split: Uint32Array | null, rootInv: Matrix4, breathe: () => Promise<void>): Promise<BufferGeometry> {
  const n = b.vertices, first = b.segments[0].item.mesh.geometry, mat = b.material as MeshStandardMaterial;
  const position = new Float32Array(n * 3), normal = new Int16Array(n * 4), explode = new Int16Array(n * 4), index = n > 65535 ? new Uint32Array(b.indices) : new Uint16Array(b.indices);
  const uvs = b.bake ? [] : ['uv', 'uv1', 'uv2', 'uv3'].filter((a) => first.getAttribute(a)).map((name) => ({ name, out: new Float32Array(n * 2) }));
  const tangent = !b.bake && mat.normalMap && first.getAttribute('tangent') ? new Float32Array(n * 4) : null;
  const color = b.bake || mat.vertexColors ? new Uint16Array(n * 4) : null;
  // positions of chunks on moving nodes stay in that node's space, everything else is baked into normalised space
  const toLocal = new Matrix4();
  if (b.anchor) toLocal.multiplyMatrices(b.anchor.matrixWorld.clone().invert(), rootInv.clone().invert());
  const v = new Vector3(), off = new Vector3(), M = new Matrix4(), N = new Matrix3(), c = new Color();
  // Explode offsets on moving nodes are rotated into that node's space but keep normalised length; the shader rescales them.
  const undoFit = new Matrix3().setFromMatrix4(new Matrix4().copy(fit)).invert();
  const linear = new Matrix3().setFromMatrix4(toLocal);
  const scaleOfAnchor = b.anchor ? new Vector3().setFromMatrixScale(new Matrix4().multiplyMatrices(fit, new Matrix4().multiplyMatrices(rootInv, b.anchor.matrixWorld))).x : 1;
  let vo = 0, io = 0;
  const box = new Box3();
  for (const s of b.segments) {
    const it = s.item, g = it.mesh.geometry, p = g.getAttribute('position'), gi = g.index;
    M.copy(it.toAnchor);
    if (!b.anchor) M.premultiply(fit);
    N.getNormalMatrix(M);
    const flip = M.determinant() < 0;
    const src = it.mesh.material, own = (Array.isArray(src) ? null : src) as MeshStandardMaterial | null;
    const whole = s.start === 0 && s.count === (gi ? gi.count : p.count);
    const count = whole ? p.count : s.count;
    const at = whole ? (i: number) => i : gi ? (i: number) => gi.getX(s.start + i) : (i: number) => s.start + i;
    let nrm = g.getAttribute('normal');
    if (!nrm && !mat.flatShading) nrm = makeNormals(g);
    const gc = g.getAttribute('color'), baked = b.bake ? bakedColor(it, s, c) : null, useVertex = gc && (b.bake ? own?.vertexColors ?? anyVertexColors(src) : true);
    off.copy(offsets[it.part] ?? off.set(0, 0, 0));
    if (b.anchor) off.applyMatrix3(undoFit).applyMatrix3(linear).multiplyScalar(scaleOfAnchor);
    const ex = i16(off.x / EXPLODE_RANGE), ey = i16(off.y / EXPLODE_RANGE), ez = i16(off.z / EXPLODE_RANGE);
    for (let i = 0; i < count; i++) {
      if (i % BATCH === BATCH - 1) await breathe();
      const j = at(i), o = vo + i;
      v.fromBufferAttribute(p, j).applyMatrix4(M);
      if (Number.isFinite(v.x + v.y + v.z)) box.expandByPoint(v);
      position[o * 3] = v.x; position[o * 3 + 1] = v.y; position[o * 3 + 2] = v.z;
      if (nrm) {
        v.fromBufferAttribute(nrm, j).applyMatrix3(N).normalize();
        normal[o * 4] = i16(v.x); normal[o * 4 + 1] = i16(v.y); normal[o * 4 + 2] = i16(v.z);
      }
      explode[o * 4] = ex; explode[o * 4 + 1] = ey; explode[o * 4 + 2] = ez;
      for (const u of uvs) { const a = g.getAttribute(u.name); if (a) { u.out[o * 2] = a.getX(j); u.out[o * 2 + 1] = a.getY(j); } }
      if (tangent) {
        const a = g.getAttribute('tangent');
        if (a) { v.set(a.getX(j), a.getY(j), a.getZ(j)).transformDirection(M); tangent[o * 4] = v.x; tangent[o * 4 + 1] = v.y; tangent[o * 4 + 2] = v.z; tangent[o * 4 + 3] = a.getW(j) * (flip ? -1 : 1); }
      }
      if (color) {
        let r = baked ? baked.r : 1, gr = baked ? baked.g : 1, bl = baked ? baked.b : 1, al = 1;
        if (useVertex) { r *= gc.getX(j); gr *= gc.getY(j); bl *= gc.getZ(j); if (gc.itemSize === 4 && !b.bake) al = gc.getW(j); }
        color[o * 4] = u16(r); color[o * 4 + 1] = u16(gr); color[o * 4 + 2] = u16(bl); color[o * 4 + 3] = u16(al);
      }
    }
    if (split) for (let i = 0; i < s.count; i++) {
      if (i % BATCH === BATCH - 1) await breathe();
      const o = vo + (whole && gi ? gi.getX(i) : i), e = offsets[split[((s.start + i) / 3) | 0]];
      explode[o * 4] = i16(e.x / EXPLODE_RANGE); explode[o * 4 + 1] = i16(e.y / EXPLODE_RANGE); explode[o * 4 + 2] = i16(e.z / EXPLODE_RANGE);
    }
    for (let i = 0; i < s.count; i += 3) {
      if (i % (BATCH * 3) === 0) await breathe();
      const a = whole && gi ? gi.getX(i) : i, b1 = whole && gi ? gi.getX(i + 1) : i + 1, c1 = whole && gi ? gi.getX(i + 2) : i + 2;
      index[io++] = vo + a; index[io++] = vo + (flip ? c1 : b1); index[io++] = vo + (flip ? b1 : c1);
    }
    vo += count;
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(position, 3));
  g.setAttribute('normal', new BufferAttribute(normal, 4, true));
  g.setAttribute('aExplode', new BufferAttribute(explode, 4, true));
  for (const u of uvs) g.setAttribute(u.name, new BufferAttribute(u.out, 2));
  if (tangent) g.setAttribute('tangent', new BufferAttribute(tangent, 4));
  if (color) g.setAttribute('color', new BufferAttribute(color, 4, true));
  g.setIndex(new BufferAttribute(index, 1));
  g.boundingSphere = box.getBoundingSphere(new Sphere());
  // parts may travel when exploded; culling must not hide them
  g.boundingSphere!.radius += b.anchor ? EXPLODE_RANGE / scaleOfAnchor : EXPLODE_RANGE;
  return g;
}

const u16 = (x: number) => Math.round(Math.max(0, Math.min(1, x)) * 65535);
const anyVertexColors = (m: Material | Material[]) => (Array.isArray(m) ? m.some((x) => x.vertexColors) : m.vertexColors);

function bakedColor(it: Item, s: Segment, out: Color): Color {
  const m = it.mesh.material;
  const own = (Array.isArray(m) ? m[it.mesh.geometry.groups.find((g) => g.start === s.start)?.materialIndex ?? 0] : m) as MeshStandardMaterial;
  return out.copy(own.color ?? out.set(0xffffff));
}

function makeNormals(g: BufferGeometry) {
  if (g.index) g.computeVertexNormals();
  else {
    const p = g.getAttribute('position'), flat = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) { flat[i * 3] = p.getX(i); flat[i * 3 + 1] = p.getY(i); flat[i * 3 + 2] = p.getZ(i); }
    g.setAttribute('normal', new BufferAttribute(creaseNormals(flat), 3));
  }
  return g.getAttribute('normal');
}
