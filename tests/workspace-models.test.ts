import { type AnimationClip, BoxGeometry, type BufferAttribute, Group, Mesh, MeshStandardMaterial, Scene, Vector3 } from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { World } from '../src/core/types';
import { createWorkspace, type ErrorDetail } from '../src/workspace';
import { buildAsset, chooseClips, EXPLODE_RANGE, FIT } from '../src/workspace/build';
import { FileSet } from '../src/workspace/files';
import { creaseNormals, featureEdges, shells, weld } from '../src/workspace/geometry';
import { GeometryClient } from '../src/workspace/geometry-client';
import { buildSample } from '../src/workspace/samples';
import { asciiStl, binaryStl, boxMesh, file, glb, gltfParts, meshoptGlb, objFiles, skinnedGlb } from './workspace-fixtures';
import { FakeUser } from './workspace-hands';

// three's FileLoader reports progress with a browser event class that Node lacks
(globalThis as any).ProgressEvent ??= class extends Event { constructor(t: string, o: object) { super(t); Object.assign(this, o); } };
const client = new GeometryClient();
const soup = (b = boxMesh()) => new Float32Array(b.indices.flatMap((i) => b.positions.slice(i * 3, i * 3 + 3)));
const fakeWorld = () => ({ scene: new Scene(), renderer: null, pulse: vi.fn() }) as unknown as World;
const until = async (f: () => boolean) => { for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 5)); expect(f()).toBe(true); };

describe('geometry', () => {
  it('welds, finds shells and keeps creases', () => {
    const p = soup(); expect(weld(p).count).toBe(8);
    const two = new Float32Array([...soup(), ...soup(boxMesh(1, 1, 1, 5))]); expect(shells(two, null).count).toBe(2);
    const n = creaseNormals(p); for (let i = 0; i < n.length; i += 3) expect(Math.max(Math.abs(n[i]), Math.abs(n[i + 1]), Math.abs(n[i + 2]))).toBeCloseTo(1, 5);
  });
  it('box has 12 feature edges, a smooth sphere still gets lines', async () => {
    expect(featureEdges({ position: soup(), index: null, explode: null }).position.length / 6).toBe(12);
    const { SphereGeometry } = await import('three'); const g = new SphereGeometry(1, 64, 32);
    const e = featureEdges({ position: g.getAttribute('position').array as Float32Array, index: Uint32Array.from(g.index!.array), explode: null });
    expect(e.position.length / 6).toBeGreaterThan(300);
  });
});

describe('file set', () => {
  it('resolves case, folders, backslashes and escapes', () => {
    const model = file('a.gltf', 'x', 'Pack/One/a.gltf'), t1 = file('Tex 1.PNG', '1', 'Pack/One/Textures/Tex 1.PNG'), t2 = file('Tex 1.PNG', '2', 'Pack/Two/Textures/Tex 1.PNG');
    const s = new FileSet([t2, model, t1]);
    expect(s.find('textures/tex%201.png', model)).toBe(t1); expect(s.find('C:\\work\\Textures\\tex 1.png', model)).toBe(t1); expect(s.find('../Two/textures/Tex 1.png', model)).toBe(t2);
    expect(s.find('nope.png', model)).toBe(null); expect(s.models).toEqual([model]);
  });
  it('explains what cannot be opened', () => {
    expect(new FileSet([file('x.fbx', 'x'), file('b.stl', 'x')]).problems[0].message).toMatch(/GLB/);
    expect(new FileSet([file('x.sldprt', 'x')]).problems[0].message).toMatch(/STEP/);
    expect(new FileSet([file('x.png', 'x')]).problems[0].message).toMatch(/together/);
    expect(new FileSet([file('readme.txt', 'x'), file('b.stl', 'x')]).problems).toEqual([]);
  });
});

describe('build', () => {
  it('merges hundreds of coloured parts into one draw call and keeps them separable', async () => {
    const root = new Group();
    for (let i = 0; i < 300; i++) { const m = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial({ color: i * 1000, roughness: 0.5, metalness: 0 })); m.position.set((i % 20) * 2, Math.floor(i / 20) * 2, 0); m.name = `p${i}`; root.add(m); }
    const a = await buildAsset({ root }, client);
    expect(a.chunks).toHaveLength(1); expect(a.parts).toHaveLength(300); expect(a.triangles).toBe(3600); expect(a.explodable).toBe(true);
    expect(a.half.x * 2).toBeCloseTo(FIT, 5); expect(a.size.x).toBeCloseTo(39); expect(a.halfExploded.x).toBeGreaterThan(a.half.x * 1.5);
    const p = a.chunks[0].geometry.getAttribute('position'); let max = 0; for (let i = 0; i < p.count; i++) max = Math.max(max, Math.abs(p.getX(i))); expect(max).toBeCloseTo(FIT / 2, 4);
  });
  it('flips the winding of mirrored parts', async () => {
    const root = new Group(), m = new Mesh(new BoxGeometry(1, 2, 3), new MeshStandardMaterial()); m.scale.x = -1; root.add(m);
    const g = (await buildAsset({ root }, client)).chunks[0].geometry, p = g.getAttribute('position'), n = g.getAttribute('normal'), ix = g.index!;
    const [a, b, c, k] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
    for (let t = 0; t < ix.count; t += 3) {
      a.fromBufferAttribute(p, ix.getX(t)); b.fromBufferAttribute(p, ix.getX(t + 1)); c.fromBufferAttribute(p, ix.getX(t + 2)); k.fromBufferAttribute(n as BufferAttribute, ix.getX(t));
      expect(b.sub(a).cross(c.sub(a)).dot(k)).toBeGreaterThan(0);
    }
  });
  it('keeps far-away CAD coordinates precise', async () => {
    const root = new Group(), m = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()); m.position.set(1e6, -2e6, 5e5); root.add(m);
    const a = await buildAsset({ root }, client); expect(a.half.x).toBeCloseTo(FIT / 2, 3);
  });
  it('rotates explode offsets into the space of a spinning node', async () => {
    const root = new Group(), spinner = new Group(), arm = new Group(), other = new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial());
    spinner.userData.spin = { axis: 'z', speed: 1 }; spinner.rotation.z = Math.PI / 2; spinner.scale.setScalar(4);
    arm.userData.part = true; arm.userData.explode = new Vector3(1, 0, 0); arm.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial())); spinner.add(arm); root.add(spinner, other);
    const a = await buildAsset({ root }, client), g = a.chunks.map((c) => c.geometry.getAttribute('aExplode')).find((e) => Math.abs(e.getY(0)) > 0.01)!;
    expect(g.getX(0) * EXPLODE_RANGE).toBeCloseTo(0, 3); expect(g.getY(0) * EXPLODE_RANGE).toBeCloseTo(-1, 3);
  });
  it.each(['reactor', 'gear', 'drone', 'cube'] as const)('sample %s has many parts and few draw calls', async (kind) => {
    const a = await buildAsset({ root: buildSample(kind) }, client);
    expect(a.parts.length).toBeGreaterThan(6); expect(a.chunks.length).toBeLessThan(28); expect(a.triangles).toBeLessThan(260_000); expect(Math.max(...a.half.toArray())).toBeCloseTo(1.1, 3);
    for (const c of a.chunks) for (const v of c.geometry.getAttribute('position').array) if (!Number.isFinite(v)) throw new Error('NaN');
  });
  it('plays one clip per moving thing', () => {
    const c = (...t: string[]) => ({ tracks: t.map((name) => ({ name })) }) as unknown as AnimationClip, a = c('a.position'), b = c('b.position'), a2 = c('a.position', 'c.position');
    expect(chooseClips([a, a2, b])).toEqual([a, b]);
  });
});

describe('workspace', () => {
  let ws: ReturnType<typeof createWorkspace>;
  const errors: ErrorDetail[] = [];
  const open = () => { errors.length = 0; ws = createWorkspace(fakeWorld()); ws.on('error', (e) => errors.push(e)); return ws; };
  afterEach(() => ws.dispose());
  const run = (u: FakeUser, n: number, each?: () => void) => { for (let k = 0; k < n; k++) { each?.(); u.step(); ws.update(u.context(1 / 60)); } };

  it('loads several formats in one drop and survives the bad ones', async () => {
    open(); const g = gltfParts(null, 'Parts.BIN');
    await ws.loadFiles([
      file('one.stl', binaryStl()), file('two.STL', asciiStl()), file('three.glb', glb(gltfParts(null, null).json, g.data)), file('four.gltf', JSON.stringify(g.json), 'x/four.gltf'), file('parts.bin', g.data, 'x/parts.bin'),
      file('five.obj', objFiles().obj.replace(/^mtllib.*$/m, '')), file('six.glb', meshoptGlb()), file('seven.glb', skinnedGlb()),
      file('broken.glb', 'glTFnope'), file('broken.stl', 'hello'), file('empty.obj', ''), file('text.obj', 'just text'), file('late.fbx', 'x'),
    ]);
    expect(ws.items().map((i) => i.name)).toEqual(['one', 'two', 'three', 'four', 'five', 'six', 'seven']);
    expect(ws.items().map((i) => i.triangles)).toEqual([12, 12, 24, 24, 24, 12, 64]);
    expect(errors.filter((e) => e.fatal).map((e) => e.name)).toEqual(['late.fbx', 'broken.glb', 'broken.stl', 'empty.obj', 'text.obj']);
    for (const e of errors) expect(e.message).not.toMatch(/undefined|TypeError|\bat \w/);
  });
  it('names the missing .bin', async () => {
    open(); await ws.loadFiles([file('a.gltf', JSON.stringify(gltfParts(null, 'geometry%20data.bin').json))]);
    expect(errors[0].message).toContain('"geometry data.bin"'); expect(ws.items()).toHaveLength(0);
  });
  it('places the reactor on first enter only', async () => {
    open(); ws.enter(); await until(() => ws.items().length === 1); expect(ws.items()[0]).toMatchObject({ name: 'Arc Reactor', selected: true });
    ws.removeSelected(); ws.exit(); ws.enter(); await new Promise((r) => setTimeout(r, 50)); expect(ws.items()).toHaveLength(0);
  });
  it('the held model has a shadow however many there are, and none jumps', async () => {
    open(); const casts: { x: number; z: number; dark: number }[][] = []; (ws as any).world.setShadows = (l: any[]) => casts.push(l.map((s) => ({ ...s })));
    ws.enter(); await until(() => ws.items().length === 1); for (let i = 0; i < 5; i++) ws.duplicateSelected();
    const u = new FakeUser(), all = (ws as any).bodies, first = all[0], has = (m: any) => casts.at(-1)!.some((s) => s.dark > 0.1 && Math.hypot(s.x - m.position.x, s.z - m.position.z) < 1e-6);
    ws.select(all[5].id); run(u, 90); expect(all).toHaveLength(6); expect(has(all[5])).toBe(true); expect(has(first)).toBe(false);
    casts.length = 0; first.held = 1; const hold = () => { first.held = 1; };
    for (let i = 0; i < 90; i++) { hold(); const s = (ws as any).shadows(1 / 60); casts.push(s.map((c: any) => ({ ...c }))); }
    expect(has(first)).toBe(true); expect(has(all[5])).toBe(true);
    for (let i = 1; i < casts.length; i++) casts[i].forEach((s, k) => expect(Math.abs(s.dark - casts[i - 1][k].dark)).toBeLessThan(0.15));
  });
  it('undoes moves, style, explode, reset, duplicate and delete, in order', async () => {
    open(); ws.enter(); await until(() => ws.items().length === 1);
    const u = new FakeUser(), m = (ws as any).bodies[0], home = m.position.clone();
    run(u, 80);
    u.right.show().at(0, 0, -3.4); run(u, 5); u.right.pinch(); run(u, 3); run(u, 30, () => u.right.move(0.02, 0)); run(u, 15); u.right.pinch(false); run(u, 5); u.right.show(false); run(u, 3);
    const there = m.position.clone(); expect(there.x - home.x).toBeGreaterThan(0.5);
    ws.cycleStyle(); expect(m.style).toBe('hologram'); ws.setExplode(0.3); run(u, 2); ws.setExplode(0.8); expect(m.explode).toBe(0.8);
    ws.resetSelected(); run(u, 40); expect(m.position.distanceTo(home)).toBeLessThan(1e-9); expect(m.explode).toBe(0);
    ws.duplicateSelected(); expect(ws.items()).toHaveLength(2); ws.select(m.id); ws.removeSelected(); expect(ws.items()).toHaveLength(1); run(u, 60);
    ws.undo(); expect(ws.items()).toHaveLength(2); ws.undo(); expect(ws.items()).toHaveLength(1); expect(ws.items()[0].id).toBe(m.id);
    ws.undo(); run(u, 40); expect(m.position.distanceTo(there)).toBeLessThan(1e-9); expect(m.explode).toBe(0.8);
    ws.undo(); expect(m.explode).toBe(0); ws.undo(); expect(m.style).toBe('original'); ws.undo(); run(u, 40); expect(m.position.distanceTo(home)).toBeLessThan(1e-9);
    ws.undo(); ws.undo(); expect(ws.items()).toHaveLength(1);
  });
  it('undo in the middle of a grab takes that grab back', async () => {
    open(); ws.enter(); await until(() => ws.items().length === 1);
    const u = new FakeUser(), m = (ws as any).bodies[0], home = m.position.clone(); run(u, 60);
    u.right.show().at(0, 0, -3.4); run(u, 5); u.right.pinch(); run(u, 20, () => u.right.move(0.03, 0)); ws.undo(); run(u, 40);
    expect(m.held).toBe(0); expect(m.position.distanceTo(home)).toBeLessThan(1e-9);
  });
  it('history is bounded and everything is released', async () => {
    open(); ws.enter(); await until(() => ws.items().length === 1);
    for (let i = 0; i < 200; i++) ws.cycleStyle(); expect((ws as any).history.length).toBeLessThanOrEqual(60);
    const asset = (ws as any).bodies[0].asset; ws.duplicateSelected(); ws.removeSelected(); ws.dispose(); expect(asset.refs).toBe(0); expect(ws.root.parent).toBe(null);
  });
  it('gives several models their own space', async () => {
    open(); for (const k of ['a', 'b', 'c'] as const) await ws.loadFiles([file(`${k}.stl`, binaryStl())]);
    const p = (ws as any).bodies.map((b: any) => b.position) as Vector3[]; for (let i = 0; i < 3; i++) for (let j = 0; j < i; j++) expect(p[i].distanceTo(p[j])).toBeGreaterThan(0.6);
  });
  it('cancels', async () => {
    open(); const done = ws.loadFiles([file('a.stl', binaryStl()), file('b.stl', binaryStl())]); ws.on('progress', (p) => { if (!p.done) p.cancel(); }); await done;
    expect(ws.items()).toHaveLength(0); expect(ws.loading).toBe(false); await ws.loadFiles([file('c.stl', binaryStl())]); expect(errors).toEqual([]);
  });
});
