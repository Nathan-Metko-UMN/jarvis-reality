import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { VoiceCore, defaultControls, type VoiceControls } from '../src/audio/voice/core';
import { Rand } from '../src/audio/engine/dsp/common';

export const SR = 48000;
export const OUT = 'tests/out/voice';
export type Track = (t: number) => number;
const VOWELS = { a: [730, 1090, 2440, 3400], i: [270, 2290, 3010, 3600], u: [300, 870, 2240, 3300], o: [570, 840, 2410, 3300], e: [530, 1840, 2480, 3500] } as const;
export type Vowel = keyof typeof VOWELS;
const BANDWIDTH = [80, 90, 120, 180];

/** `breath` = noise relative to the pulses. Glottal pulses (Rosenberg shape, band-limited by 4x oversampling) through four formant resonators. */
export function vowel(name: Vowel, f0: number | Track, seconds: number, { level = 0.1, breath = 0.01, sr = SR, seed = 1, jitter = 0.003 } = {}): Float32Array {
  const n = Math.round(seconds * sr), over = 4, out = new Float32Array(n), rand = new Rand(seed), f = typeof f0 === 'number' ? () => f0 : f0;
  let ph = 0, prev = 0, wobble = 1; const src = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = 0; k < over; k++) {
      ph += (f((i + k / over) / sr) * wobble) / (sr * over); if (ph >= 1) { ph -= 1; wobble = 1 + jitter * rand.bi(); }
      const g = ph < 0.4 ? 0.5 - 0.5 * Math.cos((Math.PI * ph) / 0.4) : ph < 0.56 ? Math.cos(((ph - 0.4) / 0.16) * Math.PI * 0.5) : 0;
      s += g - prev; prev = g;
    }
    src[i] = s;
  }
  const air = breath * rms(src); for (let i = 0; i < n; i++) src[i] += air * rand.bi() * 1.73;
  let x: Float64Array = src;
  VOWELS[name].forEach((hz, i) => {
    const r = Math.exp((-Math.PI * BANDWIDTH[i]) / sr), a1 = 2 * r * Math.cos((2 * Math.PI * hz) / sr), a2 = -r * r, g = 1 - a1 - a2; let y1 = 0, y2 = 0;
    x = x.map(v => { const y = g * v + a1 * y1 + a2 * y2; y2 = y1; y1 = y; return y; });
  });
  const scale = level / rms(x); for (let i = 0; i < n; i++) out[i] = x[i] * scale;
  return fade(out);
}
export function noise(seconds: number, level: number, highHz = 0, seed = 2): Float32Array {
  const x = new Float32Array(Math.round(seconds * SR)), r = new Rand(seed); let lp = 0; const k = highHz ? 1 - Math.exp((-2 * Math.PI * highHz) / SR) : 0;
  for (let i = 0; i < x.length; i++) { const v = r.bi(); lp += (v - lp) * k; x[i] = highHz ? v - lp : v; }
  const s = level / rms(x); for (let i = 0; i < x.length; i++) x[i] *= s;
  return fade(x);
}
export function fade(x: Float32Array, ms = 10) { const n = Math.min(x.length >> 1, (ms * SR) / 1000); for (let i = 0; i < n; i++) { x[i] *= i / n; x[x.length - 1 - i] *= i / n; } return x; }
export function join(...parts: (Float32Array | number)[]): Float32Array {
  const a = parts.map(p => (typeof p === 'number' ? new Float32Array(Math.round(p * SR)) : p)), out = new Float32Array(a.reduce((s, p) => s + p.length, 0));
  let at = 0; for (const p of a) { out.set(p, at); at += p.length; } return out;
}

export interface Run { l: Float32Array; r: Float32Array; midi: Float32Array; level: Float32Array; howl: number[]; core: VoiceCore }
/** Runs the whole voice chain in 128-sample blocks. */
export function run(x: Float32Array, set: Partial<VoiceControls> & { h?: number[]; notes?: number[] } = {}, each?: (c: VoiceControls, t: number) => void, sr = SR): Run {
  const core = new VoiceCore(sr), c = controls(set), n = Math.floor(x.length / 128), l = new Float32Array(n * 128), r = new Float32Array(n * 128);
  const midi = new Float32Array(n), level = new Float32Array(n), howl: number[] = [];
  for (let b = 0; b < n; b++) {
    const a = b * 128; each?.(c, a / sr);
    core.process(x.subarray(a, a + 128), l.subarray(a, a + 128), r.subarray(a, a + 128), 128, c);
    midi[b] = core.midi; level[b] = core.level; if (core.howling) howl.push(a / sr);
  }
  return { l, r, midi, level, howl, core };
}
export function controls(set: Partial<VoiceControls> & { h?: number[]; notes?: number[] } = {}): VoiceControls {
  const { h, notes, ...rest } = set, c = Object.assign(defaultControls(), rest);
  if (h) { c.harmonies.set(h); c.harmonyCount = h.length; }
  if (notes) { c.carrier.set(notes); c.carrierCount = notes.length; }
  return c;
}

export const rms = (x: ArrayLike<number>, a = 0, b = x.length) => { let s = 0; a = Math.round(a); b = Math.round(b); for (let i = a; i < b; i++) s += x[i] ** 2; return Math.sqrt(s / (b - a)); };
export const peak = (x: ArrayLike<number>, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s = Math.max(s, Math.abs(x[i])); return s; };
export const db = (v: number) => 20 * Math.log10(Math.max(v, 1e-12));
export const cents = (a: number, b: number) => 1200 * Math.log2(a / b);
export const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** Fundamental near `guess`, from the autocorrelation of a long stretch over many periods. Independent of the code under test. */
export function f0Of(x: Float32Array, guess: number, a: number, n: number, sr = SR): number {
  const corr = (lag: number) => { const k = Math.floor(lag), f = lag - k; let s = 0, e = 0, g = 0; for (let i = a; i < a + n; i++) { const y = x[i + k] * (1 - f) + x[i + k + 1] * f; s += x[i] * y; e += x[i] ** 2; g += y * y; } return s / Math.sqrt(e * g + 1e-20); };
  let period = sr / guess, best = -2, at = period;
  for (let p = period * 0.94; p <= period * 1.06; p += Math.max(0.2, period / 400)) { const v = corr(p); if (v > best) { best = v; at = p; } }
  period = at;
  for (const many of [2, 5]) { best = -2; const from = period; for (let d = -12; d <= 12; d++) { const p = from + (d * from) / (many * 220), v = corr(p * many); if (v > best) { best = v; at = p; } } period = at; }
  return sr / period;
}

export function fft(re: Float64Array, im: Float64Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let s = 2; s <= n; s *= 2) for (let i = 0; i < n; i += s) for (let k = 0; k < s / 2; k++) {
    const w = (-2 * Math.PI * k) / s, c = Math.cos(w), d = Math.sin(w), p = i + k, q = p + s / 2, r = re[q] * c - im[q] * d, m = re[q] * d + im[q] * c;
    re[q] = re[p] - r; im[q] = im[p] - m; re[p] += r; im[p] += m;
  }
}
/** Mean power spectrum (Hann, 4096). */
export function spectrum(x: Float32Array, a: number, b: number, size = 4096): Float64Array {
  const out = new Float64Array(size / 2); let frames = 0;
  for (let s = a; s + size <= b; s += size / 2) {
    const re = new Float64Array(size), im = new Float64Array(size);
    for (let i = 0; i < size; i++) re[i] = x[s + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
    fft(re, im); frames++; for (let i = 0; i < size / 2; i++) out[i] += re[i] ** 2 + im[i] ** 2;
  }
  return out.map(v => v / Math.max(1, frames));
}
/** dB per band: energy density in overlapping bands `width` Hz wide, so single harmonics do not show. */
export function envelope(x: Float32Array, a: number, b: number, centres: number[], width: number, sr = SR): number[] {
  const s = spectrum(x, a, b), bin = sr / (2 * s.length);
  return centres.map(c => { let e = 1e-15, w = 0; for (let i = Math.max(1, Math.ceil((c - width) / bin)); i <= (c + width) / bin; i++) { const g = 1 + Math.cos((Math.PI * (i * bin - c)) / width); e += s[i] * g; w += g; } return 10 * Math.log10(e / w); });
}
/** Largest jump of the second difference compared with its usual size: a click stands out, tone and noise do not. */
export function clickiness(x: Float32Array, a: number, b: number): number {
  const d: number[] = []; for (let i = a + 2; i < b; i++) d.push(Math.abs(x[i] - 2 * x[i - 1] + x[i - 2]));
  let worst = 0; const w = 480;
  for (let i = w; i + w < d.length; i += w / 2) { let m = 0; for (let k = i; k < i + w / 2; k++) m = Math.max(m, d[k]); let e = 0; for (let k = i - w; k < i + w * 1.5; k++) e = Math.max(e, k >= i && k < i + w / 2 ? 0 : d[k] ?? 0); worst = Math.max(worst, m / (e + 0.004)); }
  return worst;
}

export function writeWav(name: string, l: Float32Array, r = l, sr = SR) {
  mkdirSync(OUT, { recursive: true });
  const b = Buffer.alloc(44 + l.length * 4);
  b.write('RIFF', 0); b.writeUInt32LE(36 + l.length * 4, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(l.length * 4, 40);
  for (let i = 0; i < l.length; i++) { b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, l[i])) * 32767), 44 + i * 4); b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, r[i])) * 32767), 46 + i * 4); }
  writeFileSync(`${OUT}/${name}.wav`, b);
}
/** 16-bit PCM, first channel. */
export function readWav(file: string): { x: Float32Array; sr: number } {
  const b = readFileSync(file), channels = b.readUInt16LE(22); let at = 12;
  while (b.toString('latin1', at, at + 4) !== 'data') at += 8 + b.readUInt32LE(at + 4);
  const n = b.readUInt32LE(at + 4) / 2 / channels, x = new Float32Array(n); for (let i = 0; i < n; i++) x[i] = b.readInt16LE(at + 8 + i * 2 * channels) / 32768;
  return { x, sr: b.readUInt32LE(24) };
}
