/** Mesh algorithms on plain typed arrays, so they run in the worker as well as on the main thread. */

export interface EdgeInput {
  position: Float32Array;
  index: Uint32Array | null;
  /** per-vertex explode offset, 4 components (w unused); parts with different offsets are never joined */
  explode: Int16Array | null;
}
export interface EdgeOutput { position: Float32Array; explode: Int16Array | null }

const EXPLODE_STRIDE = 4;

/** Give identical positions (and tags) the same id. */
export function weld(pos: ArrayLike<number>, tag: ArrayLike<number> | null = null): { ids: Uint32Array; count: number } {
  const n = (pos.length / 3) | 0;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
    if (z < z0) z0 = z; if (z > z1) z1 = z;
  }
  const k = 1 / Math.max(1e-30, Math.max(x1 - x0, y1 - y0, z1 - z0) * 4e-6);
  const q = new Int32Array(n * 3);
  for (let i = 0; i < n; i++) {
    q[i * 3] = Math.round((pos[i * 3] - x0) * k); q[i * 3 + 1] = Math.round((pos[i * 3 + 1] - y0) * k); q[i * 3 + 2] = Math.round((pos[i * 3 + 2] - z0) * k);
  }
  let cap = 16; while (cap < n * 2) cap *= 2;
  const mask = cap - 1, slot = new Int32Array(cap).fill(-1), ids = new Uint32Array(n);
  let count = 0;
  for (let i = 0; i < n; i++) {
    const a = q[i * 3], b = q[i * 3 + 1], c = q[i * 3 + 2];
    const t = i * EXPLODE_STRIDE, ta = tag ? tag[t] : 0, tb = tag ? tag[t + 1] : 0, tc = tag ? tag[t + 2] : 0;
    let h = Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791) ^ Math.imul(ta + tb * 3 + tc * 7, 2654435);
    h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = (h ^ (h >>> 13)) & mask;
    for (;;) {
      const j = slot[h];
      if (j < 0) { slot[h] = i; ids[i] = count++; break; }
      const u = j * EXPLODE_STRIDE;
      if (q[j * 3] === a && q[j * 3 + 1] === b && q[j * 3 + 2] === c && (!tag || (tag[u] === ta && tag[u + 1] === tb && tag[u + 2] === tc))) { ids[i] = ids[j]; break; }
      h = (h + 1) & mask;
    }
  }
  return { ids, count };
}

export interface Corners { arrays: Float32Array[]; sizes: number[]; /** which array holds the normals */ normal: number }
/**
 * STL and OBJ list all three corners of every triangle, so the graphics chip works each point out about six times. This keeps one
 * of each and an index in the old triangle order. Normals may differ by a tenth of a degree, everything else must be equal.
 */
export function shareCorners({ arrays, sizes, normal }: Corners): { index: Uint32Array; arrays: Float32Array[] } {
  const n = (arrays[0].length / sizes[0]) | 0, width = sizes.reduce((a, b) => a + b, 0), key = new Int32Array(n * width);
  let at = 0;
  arrays.forEach((a, k) => {
    const s = sizes[k], bits = new Int32Array(a.buffer, a.byteOffset, a.length);
    for (let i = 0; i < n; i++) for (let c = 0; c < s; c++) key[i * width + at + c] = k === normal ? Math.round(a[i * s + c] * 500) : a[i * s + c] === 0 ? 0 : bits[i * s + c];
    at += s;
  });
  let cap = 16; while (cap < n * 2) cap *= 2;
  const mask = cap - 1, slot = new Int32Array(cap).fill(-1), index = new Uint32Array(n), first = new Uint32Array(n);
  let count = 0;
  for (let i = 0; i < n; i++) {
    let h = 0;
    for (let c = 0; c < width; c++) { h = Math.imul(h ^ key[i * width + c], 0x9e3779b1); h ^= h >>> 15; }
    for (h &= mask; ; h = (h + 1) & mask) {
      const j = slot[h];
      if (j < 0) { slot[h] = count; first[count] = i; index[i] = count++; break; }
      let same = true;
      for (let c = 0, a = first[j] * width, b = i * width; same && c < width; c++) same = key[a + c] === key[b + c];
      if (same) { index[i] = j; break; }
    }
  }
  return { index, arrays: arrays.map((a, k) => { const s = sizes[k], out = new Float32Array(count * s); for (let i = 0; i < count; i++) for (let c = 0; c < s; c++) out[i * s + c] = a[first[i] * s + c]; return out; }) };
}

/** Unnormalised (area-weighted) face normals. */
function faceNormals(pos: ArrayLike<number>, index: ArrayLike<number> | null, tris: number): Float32Array {
  const out = new Float32Array(tris * 3);
  for (let t = 0; t < tris; t++) {
    const a = (index ? index[t * 3] : t * 3) * 3, b = (index ? index[t * 3 + 1] : t * 3 + 1) * 3, c = (index ? index[t * 3 + 2] : t * 3 + 2) * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    out[t * 3] = uy * vz - uz * vy; out[t * 3 + 1] = uz * vx - ux * vz; out[t * 3 + 2] = ux * vy - uy * vx;
  }
  return out;
}

/** Smooth normals for a triangle soup, keeping edges sharper than `degrees` crisp. */
export function creaseNormals(pos: ArrayLike<number>, degrees = 32): Float32Array {
  const n = (pos.length / 3) | 0, tris = (n / 3) | 0;
  const { ids, count } = weld(pos), fn = faceNormals(pos, null, tris), out = new Float32Array(n * 3);
  const len = new Float32Array(tris);
  for (let t = 0; t < tris; t++) len[t] = Math.hypot(fn[t * 3], fn[t * 3 + 1], fn[t * 3 + 2]) || 1e-30;
  const start = new Uint32Array(count + 1);
  for (let i = 0; i < tris * 3; i++) start[ids[i] + 1]++;
  for (let i = 0; i < count; i++) start[i + 1] += start[i];
  const fill = start.slice(0, count), corner = new Uint32Array(tris * 3);
  for (let i = 0; i < tris * 3; i++) corner[fill[ids[i]]++] = (i / 3) | 0;
  const cos = Math.cos((degrees * Math.PI) / 180);
  for (let i = 0; i < tris * 3; i++) {
    const t = (i / 3) | 0, ax = fn[t * 3], ay = fn[t * 3 + 1], az = fn[t * 3 + 2], al = len[t];
    let x = 0, y = 0, z = 0;
    const s = start[ids[i]], e = start[ids[i] + 1];
    // cone tips with thousands of facets would be quadratic; their facet normal is just as good
    if (e - s > 512) { x = ax; y = ay; z = az; }
    else for (let j = s; j < e; j++) {
      const f = corner[j], bx = fn[f * 3], by = fn[f * 3 + 1], bz = fn[f * 3 + 2];
      if (f === t || ax * bx + ay * by + az * bz >= cos * al * len[f]) { x += bx; y += by; z += bz; }
    }
    const l = Math.hypot(x, y, z) || 1;
    out[i * 3] = x / l; out[i * 3 + 1] = y / l; out[i * 3 + 2] = z / l;
  }
  return out;
}

/** Connected shells. Returns the shell of every triangle, largest shell first. */
export function shells(pos: ArrayLike<number>, index: ArrayLike<number> | null): { ofTriangle: Uint32Array; count: number } {
  const { ids, count: nv } = weld(pos), tris = ((index ? index.length : pos.length / 3) / 3) | 0;
  const parent = new Uint32Array(nv);
  for (let i = 0; i < nv; i++) parent[i] = i;
  const find = (a: number) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  const v = (t: number, c: number) => ids[index ? index[t * 3 + c] : t * 3 + c];
  for (let t = 0; t < tris; t++) {
    const a = find(v(t, 0)), b = find(v(t, 1)); if (a !== b) parent[a] = b;
    const c = find(v(t, 2)), d = find(b); if (c !== d) parent[c] = d;
  }
  const size = new Map<number, number>();
  for (let t = 0; t < tris; t++) { const r = find(v(t, 0)); size.set(r, (size.get(r) ?? 0) + 1); }
  const order = new Map([...size].sort((a, b) => b[1] - a[1]).map(([r], i) => [r, i]));
  const ofTriangle = new Uint32Array(tris);
  for (let t = 0; t < tris; t++) ofTriangle[t] = order.get(find(v(t, 0)))!;
  return { ofTriangle, count: order.size };
}

/**
 * Feature edges: borders plus creases. The crease angle adapts, so that a machined part shows only its real edges while a
 * smooth organic mesh still gets enough lines to read as a shape.
 */
export function featureEdges({ position: pos, index, explode }: EdgeInput, maxLines = 600_000): EdgeOutput {
  const tris = ((index ? index.length : pos.length / 3) / 3) | 0;
  const { ids } = weld(pos, explode), fn = faceNormals(pos, index, tris);
  let cap = 64; while (cap < tris * 4) cap *= 2;
  const mask = cap - 1;
  const slot = new Int32Array(cap).fill(-1);
  let room = Math.max(16, Math.ceil(tris * 1.6)), n = 0;
  // per edge: corner vertices, first face, and the crease angle in degrees (255 = border)
  let ea = new Uint32Array(room), eb = new Uint32Array(room), ef = new Uint32Array(room), deg = new Uint8Array(room);
  for (let t = 0; t < tris; t++) {
    const nx = fn[t * 3], ny = fn[t * 3 + 1], nz = fn[t * 3 + 2], nl = Math.hypot(nx, ny, nz);
    if (nl < 1e-30) continue;
    for (let c = 0; c < 3; c++) {
      const va = index ? index[t * 3 + c] : t * 3 + c, vb = index ? index[t * 3 + ((c + 1) % 3)] : t * 3 + ((c + 1) % 3);
      const p = ids[va], q = ids[vb];
      if (p === q) continue;
      const lo = p < q ? p : q, hi = p < q ? q : p;
      let h = Math.imul(lo, 0x9e3779b1) ^ Math.imul(hi, 0x85ebca77); h = (h ^ (h >>> 15)) & mask;
      for (;;) {
        const e = slot[h];
        if (e < 0) {
          if (n === room) {
            room *= 2;
            const g = (o: Uint32Array) => { const r = new Uint32Array(room); r.set(o); return r; };
            ea = g(ea); eb = g(eb); ef = g(ef);
            const d = new Uint8Array(room); d.set(deg); deg = d;
          }
          slot[h] = n; ea[n] = va; eb[n] = vb; ef[n] = t; deg[n++] = 255;
          break;
        }
        const a = ids[ea[e]], b = ids[eb[e]];
        if ((a === lo && b === hi) || (a === hi && b === lo)) {
          const f = ef[e], l = Math.hypot(fn[f * 3], fn[f * 3 + 1], fn[f * 3 + 2]);
          const cos = (nx * fn[f * 3] + ny * fn[f * 3 + 1] + nz * fn[f * 3 + 2]) / (nl * l);
          const d = Math.round((Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI);
          deg[e] = deg[e] === 255 ? d : Math.max(deg[e], d);
          break;
        }
        h = (h + 1) & mask;
      }
    }
  }
  const histogram = new Uint32Array(256);
  for (let e = 0; e < n; e++) histogram[deg[e]]++;
  const above = (a: number) => { let s = 0; for (let i = a; i < 256; i++) s += histogram[i]; return s; };
  let limit = 28;
  const enough = Math.min(2500, Math.max(12, tris * 0.12));
  while (limit > 2 && above(limit) < enough) limit--;
  // too many: first drop the gentler creases, then the shortest edges
  while (limit < 60 && above(limit) > maxLines && above(limit + 1) > maxLines / 3) limit++;
  const lines = above(limit), total = Math.min(lines, maxLines);
  let longEnough = -1;
  // the jitter thins out thousands of equal edges evenly instead of leaving whole regions empty
  const weight = (e: number) => {
    const a = ea[e] * 3, b = eb[e] * 3, r = (Math.imul(e, 0x9e3779b1) >>> 0) / 2 ** 32;
    return Math.hypot(pos[a] - pos[b], pos[a + 1] - pos[b + 1], pos[a + 2] - pos[b + 2]) * (1 + 0.3 * r);
  };
  if (lines > total) {
    const all = new Float64Array(lines);
    for (let e = 0, i = 0; e < n; e++) if (deg[e] >= limit) all[i++] = weight(e);
    longEnough = all.sort()[lines - total];
  }
  const outP = new Float32Array(total * 6), outE = explode ? new Int16Array(total * 2 * EXPLODE_STRIDE) : null;
  let w = 0;
  for (let e = 0; e < n && w < total * 2; e++) {
    if (deg[e] < limit || (longEnough > 0 && weight(e) < longEnough)) continue;
    for (const v of [ea[e], eb[e]]) {
      outP[w * 3] = pos[v * 3]; outP[w * 3 + 1] = pos[v * 3 + 1]; outP[w * 3 + 2] = pos[v * 3 + 2];
      if (outE) for (let i = 0; i < 3; i++) outE[w * EXPLODE_STRIDE + i] = explode![v * EXPLODE_STRIDE + i];
      w++;
    }
  }
  return { position: outP, explode: outE };
}
