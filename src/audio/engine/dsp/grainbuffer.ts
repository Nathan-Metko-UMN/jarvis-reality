import { clampN } from './common';

/** One band-limited level of a circular recording. Index i lives at [i + 1]; 1 guard before, 3 after. */
export interface GrainMip { l: Float32Array; r: Float32Array }
export interface GrainBuffer {
  /** frames, multiple of 4; the buffer is a seamless loop */
  frames: number;
  /** full, half and quarter rate */
  mips: [GrainMip, GrainMip, GrainMip];
  /** quarter-rate mono, for phase alignment */
  mono: Float32Array;
}

const HB = Array.from({ length: 6 }, (_, k) => {
  const m = 2 * k + 1, x = m / 13;
  return (Math.sin((Math.PI * m) / 2) / (Math.PI * m)) * (0.42 + 0.5 * Math.cos(Math.PI * x) + 0.08 * Math.cos(2 * Math.PI * x));
});
const HB_SUM = 0.5 + 2 * HB.reduce((a, b) => a + b, 0);

function guard(x: Float32Array): Float32Array {
  const n = x.length, out = new Float32Array(n + 4);
  out.set(x, 1); out[0] = x[n - 1]; out[n + 1] = x[0]; out[n + 2] = x[1 % n]; out[n + 3] = x[2 % n];
  return out;
}
/** Circular half-band decimation by 2. */
function halve(x: Float32Array): Float32Array {
  const n = x.length, h = n >> 1, out = new Float32Array(h);
  for (let i = 0; i < h; i++) {
    const c = i * 2; let s = 0.5 * x[c];
    if (c >= 11 && c + 11 < n) for (let k = 0; k < 6; k++) s += HB[k] * (x[c - 2 * k - 1] + x[c + 2 * k + 1]);
    else for (let k = 0; k < 6; k++) s += HB[k] * (x[(c - 2 * k - 1 + n) % n] + x[(c + 2 * k + 1) % n]);
    out[i] = s / HB_SUM;
  }
  return out;
}

export function rms(l: Float32Array, r: Float32Array, a = 0, b = l.length): number {
  let s = 0; for (let i = a; i < b; i++) s += l[i] * l[i] + r[i] * r[i];
  return Math.sqrt(s / Math.max(1, 2 * (b - a)));
}

/** Cuts silence off both ends. Returns null when there is nothing worth stretching. */
export function trimSilence(l: Float32Array, r: Float32Array, sampleRate: number): [Float32Array, Float32Array] | null {
  const w = Math.round(sampleRate * 0.02), blocks = Math.floor(l.length / w);
  let peak = 0; const lv = new Float32Array(blocks);
  for (let b = 0; b < blocks; b++) { lv[b] = rms(l, r, b * w, (b + 1) * w); if (lv[b] > peak) peak = lv[b]; }
  if (!(peak > 0.0025)) return null;
  const th = Math.max(0.0008, peak * 0.03);
  let a = 0, z = blocks - 1, loud = 0;
  while (a < z && lv[a] < th) a++;
  while (z > a && lv[z] < th) z--;
  for (let b = a; b <= z; b++) if (lv[b] >= th) loud++;
  if (loud * w < sampleRate * 0.15) return null;
  return [l.slice(a * w, (z + 1) * w), r.slice(a * w, (z + 1) * w)];
}

/** Normalises, makes the ends loop seamlessly and builds the filtered levels. */
export function makeGrainBuffer(l: Float32Array, r: Float32Array, sampleRate: number): GrainBuffer {
  const total = l.length, fade = Math.min(Math.round(sampleRate * 0.06), total >> 2);
  // Slide the loop point (up to 25 ms) to where the tail best matches the head, so the seam stays in phase.
  const slack = Math.min(Math.round(sampleRate * 0.025), total >> 3);
  const longest = Math.max(8, (total - fade) & ~3);
  let frames = longest, rho = 0;
  for (let f = longest; f >= longest - slack && f > fade; f -= 4) {
    let ab = 0, aa = 1e-9, bb = 1e-9;
    for (let i = 0; i < fade; i += 4) { const x = l[i] + r[i], y = l[f + i] + r[f + i]; ab += x * y; aa += x * x; bb += y * y; }
    const c = ab / Math.sqrt(aa * bb); if (c > rho + 0.002) { rho = c; frames = f; }
  }
  const L = new Float32Array(frames), R = new Float32Array(frames);
  L.set(l.subarray(0, frames)); R.set(r.subarray(0, frames));
  let peak = 1e-6;
  for (let i = 0; i < fade && frames + i < total; i++) {
    const t = ((i + 0.5) / fade) * Math.PI / 2, u = Math.sin(t), v = Math.cos(t), k = 1 / Math.sqrt(1 + 2 * rho * u * v);
    L[i] = (L[i] * u + l[frames + i] * v) * k; R[i] = (R[i] * u + r[frames + i] * v) * k;
  }
  for (let i = 0; i < frames; i++) {
    if (!Number.isFinite(L[i])) L[i] = 0;
    if (!Number.isFinite(R[i])) R[i] = 0;
    peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i]));
  }
  // Even out level: peak-normalise, but let dense material sit near one common RMS.
  const g = Math.min(0.85 / peak, 0.2 / Math.max(1e-6, rms(L, R)), 12);
  for (let i = 0; i < frames; i++) { L[i] *= g; R[i] *= g; }
  const l1 = halve(L), r1 = halve(R), l2 = halve(l1), r2 = halve(r1);
  const mono = new Float32Array(l2.length);
  for (let i = 0; i < mono.length; i++) mono[i] = (l2[i] + r2[i]) * 0.5;
  return { frames, mips: [{ l: guard(L), r: guard(R) }, { l: guard(l1), r: guard(r1) }, { l: guard(l2), r: guard(r2) }], mono };
}

export const grainTransfers = (b: GrainBuffer): ArrayBuffer[] =>
  [...b.mips.flatMap((m) => [m.l.buffer, m.r.buffer]), b.mono.buffer] as ArrayBuffer[];

/** Peak overview, scaled so the loudest bar is 1. */
export function peaksOf(b: GrainBuffer, count = 128): Float32Array {
  const out = new Float32Array(count), { l, r } = b.mips[0]; let top = 1e-6;
  for (let i = 0; i < count; i++) {
    const a = Math.floor((i / count) * b.frames), z = Math.max(a + 1, Math.floor(((i + 1) / count) * b.frames));
    let p = 0; for (let j = a; j < z; j++) p = Math.max(p, Math.abs(l[j + 1]), Math.abs(r[j + 1]));
    out[i] = p; if (p > top) top = p;
  }
  for (let i = 0; i < count; i++) out[i] = clampN(out[i] / top, 0, 1);
  return out;
}
