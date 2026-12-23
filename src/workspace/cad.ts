import { BufferAttribute, BufferGeometry, Color, DoubleSide, Group, Mesh, MeshStandardMaterial, Object3D } from 'three';
import { LoadError } from './files';
import embindShim from './embind-shim.js?raw';

let shimUrl: string | undefined;

export interface CadNode { name: string; meshes: number[]; children: CadNode[] }
export interface CadMesh {
  name: string; color: number[] | null;
  /** first,last triangle of every B-rep face */
  faces: Uint32Array;
  /** rgb per face, NaN = inherits */
  faceColor: Float32Array | null;
  position: Float32Array; normal: Float32Array | null; index: Uint32Array;
}
export interface CadResult { root: CadNode; meshes: CadMesh[]; unit: string }

const IDLE_MS = 25_000;
/** linear colour of parts that carry none */
const STEEL: readonly number[] = [0.34, 0.46, 0.56];

/** Finer tessellation for small files; big assemblies trade smoothness for finishing at all. */
export function deflection(bytes: number): { linear: number; angular: number } {
  const mb = bytes / 1e6;
  if (mb < 1.5) return { linear: 0.0007, angular: 0.3 };
  if (mb < 8) return { linear: 0.0015, angular: 0.45 };
  if (mb < 30) return { linear: 0.003, angular: 0.6 };
  return { linear: 0.007, angular: 0.85 };
}

/** OpenCascade in its own worker: started on demand, stopped when idle or cancelled (it cannot be interrupted otherwise). */
export class CadImporter {
  private worker: Worker | null = null;
  private idle: ReturnType<typeof setTimeout> | null = null;
  private seq = 0;
  private abort: ((e: Error) => void) | null = null;

  async read(name: string, format: 'step' | 'iges', data: ArrayBuffer, onProgress: (p: number) => void, signal: AbortSignal): Promise<CadResult> {
    const d = deflection(data.byteLength);
    try {
      return await this.attempt(format, data.slice(0), d, onProgress, signal);
    } catch (e) {
      signal.throwIfAborted();
      if ((e as Error).message === 'invalid') throw new LoadError(`"${name}" is not a valid ${format.toUpperCase()} file, or it is damaged.`);
      // Out of memory or a tessellation crash: once more, coarse, with a fresh heap.
      this.stop();
      try {
        return await this.attempt(format, data, { linear: Math.max(0.012, d.linear * 4), angular: 1 }, onProgress, signal);
      } catch (e2) {
        signal.throwIfAborted();
        if ((e2 as Error).message === 'offline') throw new LoadError('The CAD engine could not be started.');
        throw new LoadError(`"${name}" is too complex or uses CAD features that cannot be read. Try exporting it as STL or GLB.`);
      }
    }
  }

  private attempt(format: string, data: ArrayBuffer, d: { linear: number; angular: number }, onProgress: (p: number) => void, signal: AbortSignal): Promise<CadResult> {
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    const id = ++this.seq, w = (this.worker ??= new Worker(new URL('./cad.worker.ts', import.meta.url)));
    const expected = 1.2 + (data.byteLength / 1e6) * 1.6, t0 = performance.now();
    let tick: ReturnType<typeof setInterval>;
    const cancel = () => { this.stop(); };
    const done = new Promise<CadResult>((ok, fail) => {
      this.abort = fail;
      // OpenCascade reports nothing while it works, so progress is an estimate that never quite arrives.
      tick = setInterval(() => onProgress(1 - Math.exp(-(performance.now() - t0) / 1000 / expected)), 120);
      w.onmessage = (ev) => {
        const m = ev.data;
        if (m.id !== id) return;
        if (m.result) ok(m.result);
        else if (m.error) {
          if (m.detail) console.warn('[workspace] CAD import:', m.detail);
          fail(new Error(/importScripts|NetworkError|occtimportjs/.test(m.detail ?? '') ? 'offline' : m.error));
        }
      };
      w.onerror = (ev) => { ev.preventDefault?.(); fail(new Error('crash')); };
      signal.addEventListener('abort', cancel, { once: true });
      w.postMessage({ id, shim: (shimUrl ??= URL.createObjectURL(new Blob([embindShim], { type: 'text/javascript' }))), base: new URL('vendor/occt/', document.baseURI).href, format, data, ...d }, [data]);
    });
    return done.finally(() => {
      clearInterval(tick);
      signal.removeEventListener('abort', cancel);
      this.abort = null;
      if (this.worker) this.idle = setTimeout(() => this.stop(), IDLE_MS);
    });
  }

  stop(): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    this.worker?.terminate(); this.worker = null;
    this.abort?.(new Error('stopped'));
    this.abort = null;
  }
}

/** Rebuild the assembly tree as three objects. OpenCascade colours are already linear. */
export function cadToObject(cad: CadResult): Object3D {
  const all = cad.meshes.flatMap((m) => (m.color ? [m.color] : []));
  // Exporters that know no colours write pure black, which would be invisible here.
  const black = all.length > 0 && all.every((c) => c[0] + c[1] + c[2] < 0.003);
  const materials = new Map<string, MeshStandardMaterial>();
  const paint = (c: readonly number[]) => {
    const key = c.map((v) => v.toFixed(3)).join();
    let m = materials.get(key);
    if (!m) materials.set(key, (m = new MeshStandardMaterial({ color: new Color().setRGB(c[0], c[1], c[2]), metalness: 0.45, roughness: 0.42, side: DoubleSide })));
    return m;
  };
  const painted = new MeshStandardMaterial({ metalness: 0.45, roughness: 0.42, side: DoubleSide, vertexColors: true });

  const toMesh = (m: CadMesh, fallbackName: string): Mesh => {
    const g = new BufferGeometry(), base = black || !m.color ? STEEL : m.color;
    g.setAttribute('position', new BufferAttribute(m.position, 3));
    if (m.normal && m.normal.length === m.position.length) g.setAttribute('normal', new BufferAttribute(m.normal, 3));
    g.setIndex(new BufferAttribute(m.index, 1));
    let material = paint(base);
    if (m.faceColor && !black) {
      const color = new Float32Array(m.position.length);
      for (let i = 0; i < color.length; i += 3) color.set(base as number[], i);
      for (let f = 0; f < m.faces.length / 2; f++) {
        const r = m.faceColor[f * 3];
        if (Number.isNaN(r)) continue;
        for (let k = m.faces[f * 2] * 3; k < (m.faces[f * 2 + 1] + 1) * 3; k++) {
          const v = m.index[k] * 3;
          color[v] = r; color[v + 1] = m.faceColor[f * 3 + 1]; color[v + 2] = m.faceColor[f * 3 + 2];
        }
      }
      g.setAttribute('color', new BufferAttribute(color, 3));
      material = painted;
    }
    const mesh = new Mesh(g, material);
    mesh.name = m.name || fallbackName;
    mesh.userData.faces = m.faces;
    return mesh;
  };
  const visit = (n: CadNode): Object3D => {
    const o = new Group();
    o.name = n.name;
    for (const i of n.meshes) if (cad.meshes[i]?.index.length) o.add(toMesh(cad.meshes[i], n.name));
    for (const c of n.children) o.add(visit(c));
    return o;
  };
  return visit(cad.root);
}
