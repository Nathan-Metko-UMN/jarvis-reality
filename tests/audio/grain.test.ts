import { describe, expect, it } from 'vitest';
import { GrainPlayer, type GrainControls } from '../../src/audio/engine/dsp/grain';
import { makeGrainBuffer, peaksOf, trimSilence } from '../../src/audio/engine/dsp/grainbuffer';
import { PcmWriter, Ring, wavHeader } from '../../src/audio/engine/dsp/record';
import { SR, allFinite, cents, db, mag, maxAbs, maxJerk, maxStep, peakHz, rmsOf, run } from './util';

const tone = (f: number, s = 2, g = 0.4) => Float32Array.from({ length: s * SR }, (_, i) => g * Math.sin((2 * Math.PI * f * i) / SR));
const G = (o: Partial<GrainControls> = {}): GrainControls => ({ gate: 1, position: 0.3, speed: 1, pitch: 0, size: 0.1, spray: 0, level: 1, ...o });
const chord = () => { const a = tone(220), b = tone(277.18), c = tone(329.63); return a.map((v, i) => (v + b[i] + c[i]) / 3); };
const play = (src: Float32Array, c: GrainControls, s = 3, f?: (t: number) => void) => {
  const p = new GrainPlayer(SR); p.setBuffer(makeGrainBuffer(src, src, SR));
  return run(s, (l, r, _b, t) => { f?.(t); p.process(l, r, 128, c); });
};
/** Depth of amplitude modulation, dB between loudest and quietest 10 ms. */
const ripple = (x: Float32Array, a: number, b: number) => { let lo = 1e9, hi = 0; for (let i = a; i + 960 < b; i += 480) { const v = rmsOf(x, i, i + 960); lo = Math.min(lo, v); hi = Math.max(hi, v); } return db(hi / lo); };

describe('granular time stretch', () => {
  it.each([1, 0.5, 0.25, 0, -0.5, -1, 2])('keeps pitch at speed %f', (speed) => {
    const [L] = play(tone(311), G({ speed }));
    expect(Math.abs(cents(peakHz(L, 311, 60, SR, SR), 311))).toBeLessThan(3);
    expect(ripple(L, SR, 2 * SR)).toBeLessThan(2.5);
  });
  it.each([-12, 7, 12, 24])('transposes by %f semitones independently of time', (pitch) => {
    const f = 311 * 2 ** (pitch / 12), [L] = play(tone(311), G({ pitch, speed: 0.3 }));
    expect(Math.abs(cents(peakHz(L, f, 60, SR, SR), f))).toBeLessThan(4);
  });
  it('really changes duration: an event moves by 1/speed', () => {
    const src = tone(200, 4, 0.02), click = SR * 2; // loud section at 2 s of 4 s
    for (let i = 0; i < 4800; i++) src[click + i] = 0.5 * Math.sin((2 * Math.PI * 900 * i) / SR);
    for (const speed of [1, 0.5, 0.25]) {
      const [L] = play(src, G({ position: 0.25, speed, size: 0.06 }), 7);
      let at = 0, top = 0; for (let i = 0; i + 960 < L.length && i < SR * 6; i += 240) { const m = mag(L, 900, i, 960); if (m > top * 1.05) { top = m; at = i; } }
      expect(Math.abs(at / SR - (1.0 / speed) * 1.0)).toBeLessThan(0.16 / speed);
    }
  });
  it('freezes chords smoothly at every grain size', () => {
    for (const size of [0.03, 0.08, 0.2, 0.4]) { const [L] = play(chord(), G({ speed: 0, size })); expect(ripple(L, SR, 2 * SR), `size ${size}`).toBeLessThan(size < 0.05 ? 14 : 9); }
  });
  it('scrubs, starts and stops without clicks', () => {
    const c = G({ speed: 0.2 }), [L] = play(tone(220), c, 9, (t) => {
      c.gate = t > 0.2 && t < 4 ? 1 : 0; c.position = t < 1 ? 0.1 : t < 2 ? 0.9 : 0.5 + 0.4 * Math.sin(t * 9); c.size = t < 3 ? 0.1 : 0.03; c.pitch = t < 2.5 ? 0 : 5;
    });
    const pure = 0.2 * Math.SQRT2 * (2 * Math.PI * 220 / SR); // slope of the normalised tone
    expect(maxStep(L)).toBeLessThan(pure * 2.8); expect(maxJerk(L)).toBeLessThan(0.02);
    expect(maxAbs(L, L.length - 1000)).toBe(0);
  });
  it('stays finite with wild parameters and buffer swaps', () => {
    const p = new GrainPlayer(SR), bufs = [makeGrainBuffer(chord(), chord(), SR), makeGrainBuffer(tone(90, 0.05), tone(90, 0.05), SR)];
    let s = 1; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    p.setBuffer(bufs[0]);
    const [L, R] = run(10, (l, r, b) => {
      if (b % 97 === 0) p.setBuffer(bufs[(b / 97) & 1]);
      p.process(l, r, 128, { gate: rnd() > 0.02 ? 1 : 0, position: rnd() > 0.02 ? rnd() : NaN, speed: rnd() * 20 - 10, pitch: rnd() * 80 - 40, size: rnd(), spray: rnd() * 1.4, level: rnd() });
    });
    expect(allFinite(L) && allFinite(R)).toBe(true); expect(maxAbs(L)).toBeLessThan(4);
  });
  it('trims silence, rejects empty audio', () => {
    const z = new Float32Array(2 * SR); expect(trimSilence(z, z, SR)).toBeNull();
    z.set(tone(300, 0.5), SR); const t = trimSilence(z, z, SR)!; expect(t[0].length / SR).toBeCloseTo(0.5, 1);
    const p = peaksOf(makeGrainBuffer(t[0], t[1], SR)); expect(p.length).toBe(128); expect(Math.min(...p)).toBeGreaterThan(0.5); expect(Math.max(...p)).toBe(1);
  });
});

describe('recording', () => {
  it('ring returns the newest frames in order', () => {
    const r = new Ring(1000), x = new Float32Array(128); let k = 0;
    for (let b = 0; b < 30; b++) { for (let i = 0; i < 128; i++) x[i] = k++; r.write(x, null, 128); }
    const a = new Float32Array(600), c = new Float32Array(600); expect(r.read(a, c)).toBe(600);
    for (let i = 0; i < 600; i++) expect(a[i]).toBe(k - 600 + i); expect(c).toEqual(a);
  });
  it('writes sample-accurate 16-bit PCM and a correct header', () => {
    const chunks: Int16Array[] = [], w = new PcmWriter(1000, (c) => chunks.push(c)), x = tone(440, 1);
    for (let i = 0; i + 128 <= x.length; i += 128) w.write(x.subarray(i, i + 128), x.subarray(i, i + 128), 128);
    w.flush(); const n = chunks.reduce((s, c) => s + c.length / 2, 0); expect(n).toBe(SR); expect(w.frames).toBe(SR);
    let i = 0; for (const c of chunks) for (let j = 0; j < c.length; j += 2, i++) expect(Math.abs(c[j] - x[i] * 32767)).toBeLessThan(1.6);
    const v = new DataView(wavHeader(n, SR)); expect(v.getUint32(40, true)).toBe(SR * 4); expect(v.getUint32(4, true)).toBe(SR * 4 + 36);
    expect(v.getUint32(24, true)).toBe(SR); expect(v.getUint16(34, true)).toBe(16); expect(v.getUint32(28, true)).toBe(SR * 4);
  });
});
