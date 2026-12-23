// Classic worker (occt-import-js is an emscripten script, not a module). No imports allowed: types are inlined.
{
  interface OcctNode { name: string; meshes: number[]; children: OcctNode[] }
  interface OcctMesh {
    name: string; color?: number[];
    brep_faces: { first: number; last: number; color: number[] | null }[];
    attributes: { position: { array: number[] }; normal?: { array: number[] } };
    index: { array: number[] };
  }
  interface Occt { ReadFile(format: string, data: Uint8Array, params: object | null): { success: boolean; root: OcctNode; meshes: OcctMesh[] } }

  const scope = self as any;
  let occt: Promise<Occt> | null = null;

  const boot = (base: string, shim: string): Promise<Occt> => {
    scope.importScripts(shim, base + 'occt-import-js.js');
    return scope.occtimportjs({ locateFile: (f: string) => base + f, print: () => {}, printErr: () => {} });
  };

  /** Length unit declared by the file, so sizes can be shown the way the author thinks of them. */
  const unitOf = (format: string, data: Uint8Array): { linearUnit: string; label: string } => {
    const text = new TextDecoder('latin1').decode(data.byteLength > 64e6 ? data.subarray(0, 64e6) : data);
    if (format === 'iges') {
      const g = text.split('\n', 40).filter((l) => l[72] === 'G').map((l) => l.slice(0, 72)).join('');
      if (/\b(2HIN|4HINCH)\b/i.test(g)) return { linearUnit: 'inch', label: 'in' };
      return { linearUnit: 'millimeter', label: 'mm' };
    }
    if (/CONVERSION_BASED_UNIT\s*\(\s*'INCH/i.test(text)) return { linearUnit: 'inch', label: 'in' };
    if (/CONVERSION_BASED_UNIT\s*\(\s*'FOOT/i.test(text)) return { linearUnit: 'foot', label: 'ft' };
    if (/SI_UNIT\s*\(\s*\$\s*,\s*\.METRE\.\s*\)/i.test(text) && !/SI_UNIT\s*\(\s*\.(MILLI|CENTI)\.\s*,\s*\.METRE\./i.test(text)) return { linearUnit: 'meter', label: 'm' };
    return { linearUnit: 'millimeter', label: 'mm' };
  };

  scope.onmessage = async (ev: MessageEvent<{ id: number; base: string; shim: string; format: string; data: ArrayBuffer; linear: number; angular: number }>) => {
    const { id, base, shim, format, linear, angular } = ev.data;
    try {
      const lib = await (occt ??= boot(base, shim));
      scope.postMessage({ id, stage: 'read' });
      const data = new Uint8Array(ev.data.data), unit = unitOf(format, data);
      const r = lib.ReadFile(format, data, { linearUnit: unit.linearUnit, linearDeflectionType: 'bounding_box_ratio', linearDeflection: linear, angularDeflection: angular });
      if (!r.success) { scope.postMessage({ id, error: 'invalid' }); return; }
      const transfer: ArrayBuffer[] = [];
      const own = <T extends Float32Array | Uint32Array>(a: T): T => { transfer.push(a.buffer as ArrayBuffer); return a; };
      const meshes = r.meshes.map((m, i) => {
        const faces = own(new Uint32Array(m.brep_faces.length * 2)), painted = m.brep_faces.some((f) => f.color);
        const faceColor = painted ? own(new Float32Array(m.brep_faces.length * 3)) : null;
        m.brep_faces.forEach((f, k) => {
          faces[k * 2] = f.first; faces[k * 2 + 1] = f.last;
          faceColor?.set(f.color ?? [NaN, NaN, NaN], k * 3);
        });
        const out = {
          name: m.name, color: m.color ?? null, faces, faceColor,
          position: own(new Float32Array(m.attributes.position.array)),
          normal: m.attributes.normal ? own(new Float32Array(m.attributes.normal.array)) : null,
          index: own(new Uint32Array(m.index.array)),
        };
        (r.meshes as unknown[])[i] = null; // let the big JS arrays go while the rest is converted
        return out;
      });
      scope.postMessage({ id, result: { root: r.root, meshes, unit: unit.label } }, transfer);
    } catch (e) {
      scope.postMessage({ id, error: 'crash', detail: String((e as Error)?.message ?? e) });
    }
  };
}
