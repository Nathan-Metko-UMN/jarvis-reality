/** Small real files, written byte by byte so the tests do not depend on exporters. */
import { deflateSync } from 'node:zlib';
// @ts-ignore no types shipped
import { createDefaultContainer, write } from 'three/addons/libs/ktx-parse.module.js';

export const file = (name: string, data: BlobPart, path?: string): File => {
  const f = new File([data], name);
  if (path) Object.defineProperty(f, 'webkitRelativePath', { value: path });
  return f;
};

/** corner list and 12 triangles of a box */
export function boxMesh(w = 2, h = 1, d = 0.5, ox = 0, oy = 0, oz = 0) {
  const p: number[] = [];
  for (let i = 0; i < 8; i++) p.push(ox + (i & 1 ? w / 2 : -w / 2), oy + (i & 2 ? h / 2 : -h / 2), oz + (i & 4 ? d / 2 : -d / 2));
  return { positions: p, indices: [0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5] };
}

export function binaryStl(boxes = [boxMesh()], color?: number): ArrayBuffer {
  const tris = boxes.reduce((s, b) => s + b.indices.length / 3, 0), buf = new ArrayBuffer(84 + tris * 50), v = new DataView(buf);
  if (color !== undefined) new Uint8Array(buf).set(new TextEncoder().encode('COLOR=\xff').slice(0, 6).fill(0xff, 6), 0);
  if (color !== undefined) { v.setUint32(0, 0x434f4c4f); v.setUint8(4, 0x52); v.setUint8(5, 0x3d); v.setUint32(6, 0x808080ff); }
  v.setUint32(80, tris, true);
  let o = 84;
  for (const b of boxes) for (let t = 0; t < b.indices.length; t += 3) {
    o += 12; // normals left zero, as many exporters do
    for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++, o += 4) v.setFloat32(o, b.positions[b.indices[t + c] * 3 + k], true);
    if (color !== undefined) v.setUint16(o, color, true);
    o += 2;
  }
  return buf;
}
export function asciiStl(b = boxMesh()): string {
  let s = 'solid Bracket\n';
  for (let t = 0; t < b.indices.length; t += 3) {
    s += ' facet normal 0 0 0\n  outer loop\n';
    for (let c = 0; c < 3; c++) s += `   vertex ${b.positions.slice(b.indices[t + c] * 3, b.indices[t + c] * 3 + 3).join(' ')}\n`;
    s += '  endloop\n endfacet\n';
  }
  return `${s}endsolid Bracket\n`;
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (b: Uint8Array) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
/** checkerboard of two colours */
export function png(a: number[], b: number[], n = 16): Uint8Array<ArrayBuffer> {
  const raw = Buffer.alloc(n * (n * 3 + 1));
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) raw.set(((x >> 2) + (y >> 2)) & 1 ? a : b, y * (n * 3 + 1) + 1 + x * 3);
  const chunk = (type: string, data: Uint8Array) => { const o = Buffer.alloc(12 + data.length); o.writeUInt32BE(data.length, 0); o.write(type, 4, 'latin1'); o.set(data, 8); o.writeUInt32BE(crc(o.subarray(4, 8 + data.length)), 8 + data.length); return o; };
  const head = Buffer.alloc(13); head.writeUInt32BE(n, 0); head.writeUInt32BE(n, 4); head[8] = 8; head[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())]));
}

const pad = (b: Uint8Array, fill = 0) => { const o = new Uint8Array(Math.ceil(b.length / 4) * 4).fill(fill); o.set(b); return o; };
const concat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((s, x) => s + x.length, 0)); let n = 0; for (const x of a) { o.set(x, n); n += x.length; } return o; };

/** Textured quad-sided box: glTF json + bin; two nodes, one animated. */
export function gltfParts(texture: string | null, bin: string | null) {
  const b = boxMesh(1, 1, 1), pos: number[] = [], uv: number[] = [];
  for (const i of b.indices) { pos.push(...b.positions.slice(i * 3, i * 3 + 3)); const p = b.positions.slice(i * 3, i * 3 + 3); uv.push(p[0] + 0.5 + p[2] * 0.3, p[1] + 0.5); }
  const n = pos.length / 3, times = new Float32Array([0, 1, 2]), rot = new Float32Array([0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, -1]);
  const data = concat(new Uint8Array(new Float32Array(pos).buffer), new Uint8Array(new Float32Array(uv).buffer), new Uint8Array(times.buffer), new Uint8Array(rot.buffer));
  const json: any = {
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }],
    nodes: [{ name: 'Base', mesh: 0, scale: [3, 0.4, 2] }, { mesh: 1, translation: [0, 1.2, 0] }],
    meshes: [{ name: 'Base', primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 }] }, { name: 'Spinner', primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 1 }] }],
    materials: [{ name: 'Wood', pbrMetallicRoughness: texture ? { baseColorTexture: { index: 0 }, metallicFactor: 0 } : { baseColorFactor: [0.8, 0.2, 0.1, 1] } }, { name: 'Red', pbrMetallicRoughness: { baseColorFactor: [0.9, 0.1, 0.05, 1], metallicFactor: 0.2, roughnessFactor: 0.4 } }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: n, type: 'VEC3', min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] }, { bufferView: 1, componentType: 5126, count: n, type: 'VEC2' },
      { bufferView: 2, componentType: 5126, count: 3, type: 'SCALAR', min: [0], max: [2] }, { bufferView: 3, componentType: 5126, count: 3, type: 'VEC4' }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: n * 12 }, { buffer: 0, byteOffset: n * 12, byteLength: n * 8 }, { buffer: 0, byteOffset: n * 20, byteLength: 12 }, { buffer: 0, byteOffset: n * 20 + 12, byteLength: 48 }],
    buffers: [{ byteLength: data.length, ...(bin ? { uri: bin } : {}) }],
    animations: [{ channels: [{ sampler: 0, target: { node: 1, path: 'rotation' } }], samplers: [{ input: 2, output: 3 }] }],
  };
  if (texture) { json.textures = [{ source: 0 }]; json.images = [{ uri: texture }]; }
  return { json, data };
}
export function glb(json: any, bin: Uint8Array): ArrayBuffer {
  const j = pad(new TextEncoder().encode(JSON.stringify(json)), 32), b = pad(bin), out = new Uint8Array(28 + j.length + b.length), v = new DataView(out.buffer);
  v.setUint32(0, 0x46546c67, true); v.setUint32(4, 2, true); v.setUint32(8, out.length, true);
  v.setUint32(12, j.length, true); v.setUint32(16, 0x4e4f534a, true); out.set(j, 20);
  v.setUint32(20 + j.length, b.length, true); v.setUint32(24 + j.length, 0x004e4942, true); out.set(b, 28 + j.length);
  return out.buffer;
}

/** Hand-made Draco stream: sequential connectivity, raw positions. Exercises the real decoder. */
export function dracoGlb(): ArrayBuffer {
  const b = boxMesh(1.4, 1, 0.6), o: number[] = [];
  const str = (s: string) => { for (const c of s) o.push(c.charCodeAt(0)); };
  str('DRACO'); o.push(2, 2, 1, 0, 0, 0);
  o.push(12, 8, 1); o.push(...b.indices);            // faces, points, uncompressed indices (uint8)
  o.push(1);                                         // one attribute decoder
  o.push(1, 0, 9, 3, 0, 0);                          // one attribute: POSITION, float32, 3 components, not normalised, id 0
  o.push(0);                                         // generic (raw) coding
  o.push(...new Uint8Array(new Float32Array(b.positions).buffer));
  const drc = new Uint8Array(o);
  return glb({
    asset: { version: '2.0' }, extensionsUsed: ['KHR_draco_mesh_compression'], extensionsRequired: ['KHR_draco_mesh_compression'], scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'Draco' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, extensions: { KHR_draco_mesh_compression: { bufferView: 0, attributes: { POSITION: 0 } } } }] }],
    accessors: [{ componentType: 5126, count: 8, type: 'VEC3', min: [-0.7, -0.5, -0.3], max: [0.7, 0.5, 0.3] }, { componentType: 5121, count: 36, type: 'SCALAR' }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: drc.length }], buffers: [{ byteLength: drc.length }],
  }, drc);
}

/** meshopt vertex codec v0 with every group stored raw. */
function meshoptVertices(src: Uint8Array, count: number, stride: number): Uint8Array {
  const out = [0xa0], prev = src.slice(0, stride), groups = Math.ceil(count / 16);
  for (let k = 0; k < stride; k++) {
    const head = new Uint8Array((groups + 3) >> 2);
    for (let g = 0; g < groups; g++) head[g >> 2] |= 3 << ((g & 3) * 2);
    out.push(...head);
    let p = prev[k];
    for (let i = 0; i < groups * 16; i++) { const x = i < count ? src[i * stride + k] : p, d = (x - p) & 255; out.push(((d << 1) & 255) ^ (d & 128 ? 255 : 0)); p = x; }
  }
  const tail = Math.max(32, stride);
  for (let i = 0; i < tail - stride; i++) out.push(0);
  out.push(...src.slice(0, stride));
  return new Uint8Array(out);
}
export function meshoptGlb(): ArrayBuffer {
  const b = boxMesh(1, 1.3, 0.8), soup = new Float32Array(b.indices.flatMap((i) => b.positions.slice(i * 3, i * 3 + 3)));
  const enc = meshoptVertices(new Uint8Array(soup.buffer), 36, 12);
  return glb({
    asset: { version: '2.0' }, extensionsUsed: ['EXT_meshopt_compression'], extensionsRequired: ['EXT_meshopt_compression'], scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: 'Meshopt' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 } }] }],
    accessors: [{ bufferView: 0, componentType: 5126, count: 36, type: 'VEC3', min: [-0.5, -0.65, -0.4], max: [0.5, 0.65, 0.4] }],
    bufferViews: [{ buffer: 1, byteOffset: 0, byteLength: 432, byteStride: 12, extensions: { EXT_meshopt_compression: { buffer: 0, byteOffset: 0, byteLength: enc.length, byteStride: 12, count: 36, mode: 'ATTRIBUTES' } } }],
    buffers: [{ byteLength: enc.length }, { byteLength: 432, extensions: { EXT_meshopt_compression: { fallback: true } } }],
  }, enc);
}

/** Skinned two-bone strip whose animation targets an unnamed node. */
export function skinnedGlb(): ArrayBuffer {
  const pos: number[] = [], joints: number[] = [], weights: number[] = [], idx: number[] = [], rows = 9;
  for (let y = 0; y < rows; y++) for (const [x, z] of [[-0.2, -0.2], [0.2, -0.2], [0.2, 0.2], [-0.2, 0.2]]) { pos.push(x, (y / (rows - 1)) * 2, z); joints.push(0, 1, 0, 0); const w = y / (rows - 1); weights.push(1 - w, w, 0, 0); }
  for (let y = 0; y < rows - 1; y++) for (let k = 0; k < 4; k++) { const a = y * 4 + k, b = y * 4 + ((k + 1) % 4); idx.push(a, a + 4, b, b, a + 4, b + 4); }
  const parts = [new Float32Array(pos), new Uint16Array(joints), new Float32Array(weights), new Uint16Array(idx), new Float32Array([0, 1, 2]), new Float32Array([0, 0, 0, 1, 0, 0, 0.5, 0.866, 0, 0, 0, 1]),
    new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 1])];
  const n = pos.length / 3, views: any[] = [], bytes: Uint8Array[] = []; let o = 0;
  for (const p of parts) { const b = pad(new Uint8Array(p.buffer)); views.push({ buffer: 0, byteOffset: o, byteLength: p.byteLength }); bytes.push(b); o += b.length; }
  const acc = (bufferView: number, componentType: number, count: number, type: string, x = {}) => ({ bufferView, componentType, count, type, ...x });
  return glb({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0, 1] }], nodes: [{ name: 'Body', mesh: 0, skin: 0 }, { children: [2] }, { translation: [0, 1, 0] }],
    skins: [{ joints: [1, 2], inverseBindMatrices: 6 }], meshes: [{ primitives: [{ attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 }, indices: 3, material: 0 }] }], materials: [{ pbrMetallicRoughness: { baseColorFactor: [0.2, 0.7, 0.4, 1], metallicFactor: 0 } }],
    accessors: [acc(0, 5126, n, 'VEC3', { min: [-0.2, 0, -0.2], max: [0.2, 2, 0.2] }), acc(1, 5123, n, 'VEC4'), acc(2, 5126, n, 'VEC4'), acc(3, 5123, idx.length, 'SCALAR'), acc(4, 5126, 3, 'SCALAR', { min: [0], max: [2] }), acc(5, 5126, 3, 'VEC4'), acc(6, 5126, 2, 'MAT4')],
    bufferViews: views, buffers: [{ byteLength: o }],
    animations: [{ channels: [{ sampler: 0, target: { node: 2, path: 'rotation' } }], samplers: [{ input: 4, output: 5 }] }],
  }, concat(...bytes));
}

export function objFiles(tex = 'textures\\Checker Tex.PNG') {
  const b = boxMesh(2, 1, 1);
  let s = 'mtllib My Scene.mtl\no Body\nusemtl Painted\nvt 0 0\nvt 1 0\nvt 1 1\n';
  for (let i = 0; i < 24; i += 3) s += `v ${b.positions.slice(i, i + 3).join(' ')}\n`;
  for (let t = 0; t < 36; t += 3) { if (t === 18) s += 'usemtl Steel\n'; s += `f ${b.indices.slice(t, t + 3).map((i, k) => `${i + 1}/${k + 1}`).join(' ')}\n`; }
  s += 'o Knob\nusemtl Steel\n';
  const k = boxMesh(0.3, 0.3, 0.3, 0, 0.8, 0);
  for (let i = 0; i < 24; i += 3) s += `v ${k.positions.slice(i, i + 3).join(' ')}\n`;
  for (let t = 0; t < 36; t += 3) s += `f ${k.indices.slice(t, t + 3).map((i) => i + 9).join(' ')}\n`;
  const mtl = `newmtl Painted\nKd 1 1 1\nNs 40\nKs 0.2 0.2 0.2\nmap_Kd ${tex}\nnewmtl Steel\nKd 0.55 0.6 0.66\nKs 0.9 0.9 0.9\nNs 200\n`;
  return { obj: s, mtl };
}

/** 4x4-block UASTC image of one colour (mode 8 = solid), so the Basis transcoder really has to run. */
export function uastcKtx2(r: number, g: number, b: number, size = 16): Uint8Array {
  const block = new Uint8Array(16); let at = 0;
  const bits = (v: number, n: number) => { for (let i = 0; i < n; i++, at++) if ((v >> i) & 1) block[at >> 3] |= 1 << (at & 7); };
  bits(0x17, 5); bits(r, 8); bits(g, 8); bits(b, 8); bits(255, 8);
  const blocks = (size / 4) ** 2, data = new Uint8Array(blocks * 16);
  for (let i = 0; i < blocks; i++) data.set(block, i * 16);
  const k = createDefaultContainer();
  k.vkFormat = 0; k.typeSize = 1; k.pixelWidth = size; k.pixelHeight = size; k.pixelDepth = 0; k.layerCount = 0; k.faceCount = 1; k.levelCount = 1; k.supercompressionScheme = 0;
  k.levels = [{ levelData: data, uncompressedByteLength: data.length }];
  k.dataFormatDescriptor = [{ vendorId: 0, descriptorType: 0, versionNumber: 2, descriptorBlockSize: 40, colorModel: 166, colorPrimaries: 1, transferFunction: 2, flags: 0, texelBlockDimension: [3, 3, 0, 0], bytesPlane: [16, 0, 0, 0, 0, 0, 0, 0], samples: [{ bitOffset: 0, bitLength: 127, channelType: 3, channelID: 3, samplePosition: [0, 0, 0, 0], sampleLower: 0, sampleUpper: 0xffffffff }] }];
  return write(k);
}
