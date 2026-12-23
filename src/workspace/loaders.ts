import {
  type AnimationClip, BufferAttribute, BufferGeometry, Color, DoubleSide, Group, type Material, LoadingManager, Mesh, MeshStandardMaterial,
  type Object3D, type WebGLRenderer,
} from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { MTLLoader } from 'three/addons/loaders/MTLLoader.js';
import { TGALoader } from 'three/addons/loaders/TGALoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import dracoJs from 'three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js?url';
import dracoWasm from 'three/examples/jsm/libs/draco/gltf/draco_decoder.wasm?url';
import basisJs from 'three/examples/jsm/libs/basis/basis_transcoder.js?url';
import basisWasm from 'three/examples/jsm/libs/basis/basis_transcoder.wasm?url';
import embindShim from './embind-shim.js?raw';
import { CadImporter, cadToObject } from './cad';
import { type FileSet, LoadError, baseName, formatOf } from './files';
import type { GeometryClient } from './geometry-client';

export interface LoadedModel {
  root: Object3D;
  clips: AnimationClip[];
  /** unit the coordinates are in, '' = the format does not say */
  unit: string;
  /** source axes had z up; the root is already turned */
  zUp: boolean;
  /** things that were missing but not fatal */
  warnings: string[];
}
export type ProgressFn = (stage: string, fraction: number) => void;

/** Sentinel base path: everything that starts with it is looked up among the picked files. */
const HERE = 'jv-local://model/';
const DEFAULT_COLOR = new Color(0x9db9c9);
const defaultMaterial = () => new MeshStandardMaterial({ color: DEFAULT_COLOR, metalness: 0.45, roughness: 0.4, side: DoubleSide });

const GLTF_EXTENSIONS = new Set([
  'KHR_lights_punctual', 'KHR_materials_clearcoat', 'KHR_materials_dispersion', 'KHR_materials_ior', 'KHR_materials_sheen', 'KHR_materials_specular',
  'KHR_materials_transmission', 'KHR_materials_iridescence', 'KHR_materials_anisotropy', 'KHR_materials_unlit', 'KHR_materials_volume',
  'KHR_materials_emissive_strength', 'KHR_texture_basisu', 'KHR_texture_transform', 'KHR_mesh_quantization', 'KHR_draco_mesh_compression',
  'KHR_materials_variants', 'KHR_materials_pbrSpecularGlossiness', 'KHR_animation_pointer', 'KHR_xmp_json_ld', 'KHR_meshopt_compression',
  'EXT_materials_bump', 'EXT_texture_webp', 'EXT_texture_avif', 'EXT_meshopt_compression', 'EXT_mesh_gpu_instancing',
]);

export class ModelLoader {
  private readonly cad = new CadImporter();
  private draco: DRACOLoader | null = null;
  private ktx2: KTX2Loader | null = null;
  private basisUrl: string | null = null;
  /** resolver of the load in progress, for the shared decoders (loads run one after another) */
  private resolve: (url: string) => string = (u) => u;

  constructor(private readonly renderer: WebGLRenderer | null, private readonly geometry: GeometryClient) {}

  async load(file: File, set: FileSet, progress: ProgressFn, signal: AbortSignal): Promise<LoadedModel> {
    if (!file.size) throw new LoadError(`"${file.name}" is empty.`);
    progress('Reading', 0);
    let data: ArrayBuffer;
    try { data = await file.arrayBuffer(); } catch { throw new LoadError(`"${file.name}" could not be read from disk.`); }
    signal.throwIfAborted();
    progress('Parsing', 0.1);
    await new Promise((r) => setTimeout(r)); // let the progress paint before a long parse
    switch (formatOf(file.name)) {
      case 'gltf': return this.gltf(file, data, set, signal);
      case 'obj': return this.obj(file, data, set, signal);
      case 'stl': return this.stl(file, data);
      case 'step': return this.cadFile(file, 'step', data, progress, signal);
      case 'iges': return this.cadFile(file, 'iges', data, progress, signal);
      default: throw new LoadError(`"${file.name}" is not a supported format.`);
    }
  }

  private async cadFile(file: File, format: 'step' | 'iges', data: ArrayBuffer, progress: ProgressFn, signal: AbortSignal): Promise<LoadedModel> {
    if (format === 'step' && !new TextDecoder('latin1').decode(data.slice(0, 4096)).includes('ISO-10303-21')) throw new LoadError(`"${file.name}" is not a STEP file.`);
    const cad = await this.cad.read(file.name, format, data, (p) => progress('Tessellating CAD', 0.1 + 0.75 * p), signal);
    if (!cad.meshes.some((m) => m.index.length)) throw new LoadError(`"${file.name}" contains no solids or surfaces, only curves or points.`);
    return { root: zUp(cadToObject(cad)), clips: [], unit: cad.unit, zUp: true, warnings: [] };
  }

  private async stl(file: File, data: ArrayBuffer): Promise<LoadedModel> {
    let r;
    try { r = await this.geometry.run('stl', { data }, [data]); } catch { throw new LoadError(`"${file.name}" is not a valid STL file.`); }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(r.position, 3));
    g.setAttribute('normal', new BufferAttribute(r.normal, 3));
    if (r.color) g.setAttribute('color', new BufferAttribute(r.color, 3));
    const m = defaultMaterial();
    if (r.color) { m.vertexColors = true; m.color.set(0xffffff); }
    const mesh = new Mesh(g, m);
    mesh.name = file.name.replace(/\.stl$/i, '');
    return { root: zUp(new Group().add(mesh)), clips: [], unit: '', zUp: true, warnings: [] };
  }

  /** A LoadingManager that serves the picked files through blob URLs and nothing else: no network at runtime. */
  private manager(file: File, set: FileSet) {
    const urls = new Map<File, string>(), missing = new Set<string>();
    const manager = new LoadingManager();
    let pending = 0, idle: (() => void) | null = null;
    const start = manager.itemStart, end = manager.itemEnd;
    manager.itemStart = (u) => { pending++; start(u); };
    manager.itemEnd = (u) => { end(u); if (!--pending) idle?.(); };
    const resolve = (url: string): string => {
      if (/^(data|blob):/i.test(url)) return url;
      const ref = url.startsWith(HERE) ? url.slice(HERE.length) : url;
      const f = set.find(ref, file);
      if (!f) { missing.add(baseName(ref)); return 'data:application/x-missing,'; }
      let u = urls.get(f);
      if (!u) urls.set(f, (u = URL.createObjectURL(f)));
      return u;
    };
    manager.setURLModifier(resolve);
    manager.addHandler(/\.tga(\?.*)?$/i, new TGALoader(manager));
    return {
      manager, missing, resolve,
      settled: () => (pending ? new Promise<void>((r) => { idle = r; }) : Promise.resolve()),
      release: () => { for (const u of urls.values()) URL.revokeObjectURL(u); },
    };
  }

  private async gltf(file: File, data: ArrayBuffer, set: FileSet, signal: AbortSignal): Promise<LoadedModel> {
    const json = gltfJson(file.name, data);
    const need = (json.extensionsRequired as string[] | undefined)?.filter((e) => !GLTF_EXTENSIONS.has(e)) ?? [];
    if (need.length) throw new LoadError(`"${file.name}" needs the glTF extension ${need.join(', ')}, which is not supported.`);
    const lost = [...new Set(((json.buffers ?? []) as { uri?: string; extensions?: Record<string, { fallback?: boolean }> }[])
      .filter((b) => b.uri && !/^data:/i.test(b.uri) && !b.extensions?.EXT_meshopt_compression?.fallback && !set.find(b.uri, file)).map((b) => safeDecode(baseName(b.uri!))))];
    if (lost.length) throw new LoadError(`"${file.name}" also needs ${lost.map((n) => `"${n}"`).join(', ')}. Select or drop the files together, or drop the whole folder.`);

    const io = this.manager(file, set);
    this.resolve = io.resolve;
    try {
      const loader = new GLTFLoader(io.manager).setMeshoptDecoder(MeshoptDecoder), used = new Set(json.extensionsUsed as string[] | undefined);
      if (used.has('KHR_draco_mesh_compression')) loader.setDRACOLoader(this.dracoLoader());
      if (used.has('KHR_texture_basisu') && this.renderer) loader.setKTX2Loader(await this.ktx2Loader(this.renderer));
      let gltf: GLTF;
      try { gltf = await loader.parseAsync(data, HERE); }
      catch (e) {
        console.warn('[workspace] glTF:', e);
        throw new LoadError(`"${file.name}" could not be read: the file is damaged or uses an unsupported variant of glTF.`);
      }
      signal.throwIfAborted();
      // One node with several primitives becomes several meshes, but it is one part to the user.
      for (const [o, ref] of gltf.parser.associations) {
        const obj = o as Object3D;
        if ((ref as { meshes?: number })?.meshes !== undefined && obj.isObject3D && (obj as Group).isGroup) obj.userData.part = true;
      }
      const root = gltf.scene ?? gltf.scenes[0];
      if (!root) throw new LoadError(`"${file.name}" contains no scene.`);
      return { root, clips: gltf.animations, unit: 'm', zUp: false, warnings: missingText(io.missing) };
    } finally { this.resolve = (u) => u; io.release(); }
  }

  private async obj(file: File, data: ArrayBuffer, set: FileSet, signal: AbortSignal): Promise<LoadedModel> {
    const text = new TextDecoder().decode(data);
    if (!/^\s*v\s+[-+\d.]/m.test(text)) throw new LoadError(`"${file.name}" is not a valid OBJ file.`);
    const io = this.manager(file, set);
    try {
      const loader = new OBJLoader(io.manager);
      const libs = [...text.matchAll(/^\s*mtllib\s+(.+?)\s*$/gm)].map((m) => m[1]);
      const own = file.name.replace(/\.obj$/i, '.mtl');
      let mtl = '';
      const found = new Set<File>();
      for (const name of libs.length ? libs : [own]) {
        const f = set.find(name, file) ?? set.find(own, file);
        if (f) { if (!found.has(f)) { found.add(f); mtl += `${await f.text()}\n`; } } else if (libs.length) io.missing.add(baseName(name));
      }
      if (mtl) {
        const lib = new MTLLoader(io.manager).parse(mtl, HERE);
        lib.preload();
        loader.setMaterials(lib);
      }
      let root: Group;
      try { root = loader.parse(text); } catch (e) {
        console.warn('[workspace] OBJ:', e);
        throw new LoadError(`"${file.name}" could not be read: the file is damaged.`);
      }
      await io.settled();
      signal.throwIfAborted();
      const plain = defaultMaterial(), painted = defaultMaterial();
      painted.vertexColors = true; painted.color.set(0xffffff);
      const known = new Set(mtl ? [...mtl.matchAll(/^\s*newmtl\s+(.+?)\s*$/gm)].map((m) => m[1]) : []);
      root.traverse((o) => {
        const m = o as Mesh;
        if (!m.isMesh) return;
        const swap = (x: Material) => (known.has(x.name) ? x : (x as MeshStandardMaterial).vertexColors ? painted : plain);
        m.material = Array.isArray(m.material) ? m.material.map(swap) : swap(m.material);
      });
      return { root, clips: [], unit: '', zUp: false, warnings: missingText(io.missing) };
    } finally { io.release(); }
  }

  private decoderManager(assets: Record<string, string>): LoadingManager {
    const m = new LoadingManager();
    m.setURLModifier((u) => assets[baseName(u)] ?? (Object.values(assets).includes(u) ? u : this.resolve(u)));
    return m;
  }

  private dracoLoader(): DRACOLoader {
    return (this.draco ??= new DRACOLoader(this.decoderManager({ 'draco_wasm_wrapper.js': dracoJs, 'draco_decoder.wasm': dracoWasm }))
      .setDecoderPath({ js: absolute(dracoJs), wasm: absolute(dracoWasm) } as never).setWorkerLimit(2));
  }

  private async ktx2Loader(renderer: WebGLRenderer): Promise<KTX2Loader> {
    this.basisUrl ??= URL.createObjectURL(new Blob([embindShim, await (await fetch(basisJs)).text()], { type: 'text/javascript' }));
    return (this.ktx2 ??= new KTX2Loader(this.decoderManager({ 'basis_transcoder.js': this.basisUrl, 'basis_transcoder.wasm': basisWasm }))
      .setTranscoderPath('./').setWorkerLimit(2).detectSupport(renderer));
  }

  cancel(): void { this.cad.stop(); }

  dispose(): void {
    this.cad.stop();
    this.draco?.dispose(); this.draco = null;
    this.ktx2?.dispose(); this.ktx2 = null;
    if (this.basisUrl) URL.revokeObjectURL(this.basisUrl);
    this.basisUrl = null;
  }
}

const absolute = (url: string) => new URL(url, document.baseURI).href;
const safeDecode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };

function missingText(missing: Set<string>): string[] {
  if (!missing.size) return [];
  const names = [...missing].map(safeDecode), shown = names.slice(0, 3).join(', ');
  return [`Not found: ${shown}${names.length > 3 ? ` and ${names.length - 3} more` : ''}. Drop them together with the model to see its materials.`];
}

/** STEP, IGES and STL come from tools where z points up. */
function zUp(o: Object3D): Object3D {
  const g = new Group();
  g.rotation.x = -Math.PI / 2;
  g.add(o);
  return new Group().add(g);
}

function gltfJson(name: string, data: ArrayBuffer): Record<string, any> {
  const bad = () => new LoadError(`"${name}" is not a valid glTF file.`);
  const head = new DataView(data);
  let text: string;
  if (data.byteLength >= 20 && head.getUint32(0, true) === 0x46546c67) {
    if (head.getUint32(4, true) < 2) throw new LoadError(`"${name}" is glTF 1.0, which is no longer supported. Convert it to glTF 2.0.`);
    if (head.getUint32(8, true) > data.byteLength) throw new LoadError(`"${name}" is incomplete. Copy or download it again.`);
    text = new TextDecoder().decode(new Uint8Array(data, 20, Math.min(head.getUint32(12, true), data.byteLength - 20)));
  } else text = new TextDecoder().decode(data);
  let json: any;
  try { json = JSON.parse(text); } catch { throw bad(); }
  if (!json || typeof json !== 'object' || !json.asset) throw bad();
  if (parseFloat(json.asset.version) < 2) throw new LoadError(`"${name}" is glTF 1.0, which is no longer supported. Convert it to glTF 2.0.`);
  return json;
}
