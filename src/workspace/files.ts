/** An error whose message is written for the user. */
export class LoadError extends Error { override name = 'LoadError'; }

export type ModelFormat = 'gltf' | 'obj' | 'stl' | 'step' | 'iges';
const FORMATS: Record<string, ModelFormat> = { glb: 'gltf', gltf: 'gltf', obj: 'obj', stl: 'stl', step: 'step', stp: 'step', p21: 'step', iges: 'iges', igs: 'iges' };
const COMPANIONS = new Set(['bin', 'mtl', 'png', 'jpg', 'jpeg', 'webp', 'avif', 'bmp', 'gif', 'tga', 'ktx2', 'dds', 'tif', 'tiff', 'svg']);
/** 3D formats people will try; worth an explanation even inside a mixed folder. */
const FOREIGN: Record<string, string> = {
  fbx: 'Export it as GLB instead.', blend: 'In Blender use File > Export > glTF 2.0.', '3mf': 'Export it as STL or GLB instead.',
  dae: 'Export it as GLB instead.', ply: 'Export it as STL or GLB instead.', usdz: 'Export it as GLB instead.', usd: 'Export it as GLB instead.',
  max: 'Export it as GLB instead.', ma: 'Export it as GLB instead.', mb: 'Export it as GLB instead.', c4d: 'Export it as GLB instead.', skp: 'Export it as GLB or STL instead.',
  sldprt: 'In SolidWorks use Save As > STEP.', sldasm: 'In SolidWorks use Save As > STEP.', ipt: 'In Inventor use Export > STEP.', iam: 'In Inventor use Export > STEP.',
  f3d: 'In Fusion use Export > STEP.', catpart: 'Export it as STEP instead.', catproduct: 'Export it as STEP instead.', prt: 'Export it as STEP instead.',
  asm: 'Export it as STEP instead.', x_t: 'Export it as STEP instead.', x_b: 'Export it as STEP instead.', sat: 'Export it as STEP instead.', dwg: 'Export it as STEP instead.',
  dxf: 'Export it as STEP instead.', fcstd: 'In FreeCAD use File > Export > STEP.', brep: 'Export it as STEP instead.',
  zip: 'Unpack it first, then drop the folder.', rar: 'Unpack it first, then drop the folder.', '7z': 'Unpack it first, then drop the folder.',
};
export const SUPPORTED_TEXT = 'Supported: GLB, GLTF, OBJ, STL, STEP, IGES';

export const extensionOf = (name: string) => /\.([^.\\/]+)$/.exec(name)?.[1].toLowerCase() ?? '';
export const formatOf = (name: string): ModelFormat | null => FORMATS[extensionOf(name)] ?? null;
export const baseName = (path: string) => path.replace(/\\/g, '/').split('/').pop() ?? path;

/** Normalised, lower-case, slash-separated; `.` and `..` resolved. */
function clean(path: string): string {
  const out: string[] = [];
  for (const s of path.replace(/\\/g, '/').toLowerCase().split('/')) {
    if (!s || s === '.') continue;
    if (s === '..') out.pop(); else out.push(s);
  }
  return out.join('/');
}

export const pathOf = (f: File): string => (f as { relativePath?: string }).relativePath || f.webkitRelativePath || f.name;

/** Everything from one pick or drop, searchable the way model files refer to each other. */
export class FileSet {
  readonly models: File[] = [];
  readonly problems: { name: string; message: string }[] = [];
  private readonly byName = new Map<string, { path: string; file: File }[]>();

  constructor(files: readonly File[]) {
    const strays: string[] = [];
    let companions = 0;
    for (const file of files) {
      const path = clean(pathOf(file)), name = baseName(path), ext = extensionOf(name);
      const list = this.byName.get(name);
      if (list) list.push({ path, file }); else this.byName.set(name, [{ path, file }]);
      if (FORMATS[ext]) this.models.push(file);
      else if (COMPANIONS.has(ext)) companions++;
      else if (FOREIGN[ext]) this.problems.push({ name: file.name, message: `${file.name}: .${ext} files are not supported. ${FOREIGN[ext]}` });
      else strays.push(file.name);
    }
    if (this.models.length || this.problems.length) return;
    if (companions) this.problems.push({ name: files[0].name, message: 'Those are only textures or material files. Drop them together with their .gltf or .obj model.' });
    else if (strays.length) this.problems.push({ name: strays[0], message: `${strays[0]} is not a 3D model. ${SUPPORTED_TEXT}.` });
  }

  /** Find the file a model refers to: exact relative path first, then the closest file with that name. */
  find(reference: string, from: File): File | null {
    let ref = reference.replace(/[?#].*$/, '');
    try { ref = decodeURIComponent(ref); } catch { /* a literal % in the name */ }
    const dir = clean(pathOf(from)).split('/').slice(0, -1).join('/');
    const want = clean(`${dir}/${ref}`), tail = clean(ref), list = this.byName.get(baseName(tail));
    if (!list) return null;
    const exact = list.find((e) => e.path === want);
    if (exact) return exact.file;
    const common = (p: string) => {
      const a = p.split('/').reverse(), b = tail.split('/').reverse(), d = dir.split('/'), e = p.split('/');
      let n = 0, m = 0;
      while (n < a.length && a[n] === b[n]) n++;
      while (m < d.length && d[m] && d[m] === e[m]) m++;
      return n * 100 + m;
    };
    return list.reduce((best, e) => (common(e.path) > common(best.path) ? e : best)).file;
  }
}
