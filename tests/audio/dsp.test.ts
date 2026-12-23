import { describe, expect, it } from 'vitest';
import { StretchVoice, type StretchControls } from '../../src/audio/engine/dsp/stretch';
import { StringTables } from '../../src/audio/engine/dsp/wavetable';
import { HarmonicBank, type HarmonicControls } from '../../src/audio/engine/dsp/harmonics';
import { Crusher, FrequencyShifter, Riser, Strip } from '../../src/audio/engine/dsp/effects';
import { CEILING, Limiter } from '../../src/audio/engine/dsp/limiter';
import { Rand } from '../../src/audio/engine/dsp/common';
import { SR, allFinite, cents, db, mag, maxAbs, maxJerk, maxStep, peakHz, rmsOf, run } from './util';

const tables = new StringTables(SR);
const S = (o: Partial<StretchControls> = {}): StretchControls =>
  ({ gate: 1, freq: 220, level: 0.8, tension: 0.4, brightness: 0.5, fm: 0, vibrato: 0, unison: 0.3, pan: 0, ...o });
const H = (o: Partial<HarmonicControls> = {}): HarmonicControls =>
  ({ gate: 1, root: 110, stretch: 1, level: 0.8, shimmer: 0, pan: 0, partials: new Float32Array(10).fill(1), ...o });

describe('stretch voice', () => {
  it.each([55, 110, 220, 440, 987.77])('is in tune at %f Hz', (f) => {
    for (const p of [{ tension: 0, brightness: 0.2 }, { tension: 1, brightness: 1 }, { fm: 1, tension: 0.5 }]) {
      const v = new StretchVoice(SR, 3, tables), c = S({ freq: f, unison: 0, ...p });
      const [L] = run(3, (l, r) => v.process(l, r, 128, c));
      const e = cents(peakHz(L, f, 60, SR, 2 * SR), f);
      expect(Math.abs(e), JSON.stringify(p)).toBeLessThan(5);
    }
  });
  it('keeps ringing in tune after release, then goes idle', () => {
    const v = new StretchVoice(SR, 3, tables), c = S({ freq: 220, tension: 0.8 });
    const [L] = run(14, (l, r, _b, t) => { c.gate = t < 1.5 ? 1 : 0; v.process(l, r, 128, c); });
    const held = rmsOf(L, SR, 1.4 * SR | 0), tail = rmsOf(L, 2.4 * SR | 0, 2.8 * SR | 0);
    expect(db(tail / held)).toBeGreaterThan(-32); expect(db(tail / held)).toBeLessThan(-4);
    expect(Math.abs(cents(peakHz(L, 220, 60, 3 * SR, SR), 220))).toBeLessThan(4);
    expect(v.active).toBe(false); expect(maxAbs(L, L.length - 1000)).toBe(0);
  });
  it('has no alias tones above the noise', () => {
    // At 3 kHz the harmonics lie on multiples of 3 kHz; anything between them is aliasing.
    const v = new StretchVoice(SR, 3, tables), c = S({ freq: 3000, tension: 0, brightness: 1, unison: 0 });
    const [L] = run(2, (l, r) => v.process(l, r, 128, c));
    const f0 = mag(L, 3000, SR, SR / 2);
    for (const f of [1200, 2100, 4400, 7600, 10700]) expect(db(mag(L, f, SR, SR / 2) / f0)).toBeLessThan(-48);
  });
  it('bite grows with tension', () => {
    const hf = (tension: number) => {
      const v = new StretchVoice(SR, 3, tables), [L] = run(2, (l, r) => v.process(l, r, 128, S({ tension, freq: 110 })));
      let e = 0; for (let h = 12; h < 40; h++) e += mag(L, 110 * h, SR, SR / 2) ** 2; return Math.sqrt(e) / rmsOf(L, SR);
    };
    const a = hf(0), b = hf(0.5), c = hf(1);
    expect(b).toBeGreaterThan(a * 1.5); expect(c).toBeGreaterThan(b);
  });
  it('starts, stops, jumps and glides without clicks', () => {
    const v = new StretchVoice(SR, 3, tables), c = S({ tension: 0.2, brightness: 0.2, freq: 110, unison: 0 });
    const [L] = run(4, (l, r, _b, t) => {
      c.gate = (t > 0.1 && t < 1) || (t > 1.2 && t < 3) ? 1 : 0;
      c.freq = t < 0.5 ? 110 : t < 2 ? 165 : 98; c.pan = t < 1.5 ? -1 : 1; c.level = t < 2.5 ? 1 : 0.2;
      v.process(l, r, 128, c);
    });
    const steady = maxJerk(L, 0.3 * SR, 0.45 * SR);
    expect(maxJerk(L)).toBeLessThan(steady * 2.6);
    expect(maxStep(L)).toBeLessThan(0.12);
  });
});

describe('harmonics', () => {
  it.each([0.6, 1, 1.35])('spaces partials at root*n^%f', (stretch) => {
    const h = new HarmonicBank(SR), [L, R] = run(4, (l, r) => h.process(l, r, 128, H({ stretch })));
    const M = L.map((v, i) => v + R[i]);
    for (let n = 1; n <= 10; n++) {
      const f = 110 * n ** stretch;
      expect(Math.abs(cents(peakHz(M, f, 40, SR, 2.5 * SR), f)), `partial ${n}`).toBeLessThan(4);
    }
  });
  it('fades partials before Nyquist instead of folding them', () => {
    const h = new HarmonicBank(SR), [L] = run(2, (l, r) => h.process(l, r, 128, H({ root: 2000, stretch: 1.6 })));
    for (let n = 6; n <= 10; n++) { // 2000*n^1.6 is above 24 kHz from n = 5
      const f = 2000 * n ** 1.6, folded = Math.abs(((f + SR / 2) % SR) - SR / 2);
      expect(db(mag(L, folded, SR, SR / 2))).toBeLessThan(-85);
    }
  });
  it('keeps loudness bounded and has no clicks', () => {
    const one = new Float32Array(10); one[2] = 1; const p = new Float32Array(10).fill(1);
    const a = rmsOf(run(1, ((h) => (l, r) => { h.process(l, r, 128, H({ partials: one })); })(new HarmonicBank(SR)))[0], SR / 2);
    const b = rmsOf(run(1, ((h) => (l, r) => { h.process(l, r, 128, H({ partials: p })); })(new HarmonicBank(SR)))[0], SR / 2);
    expect(db(b / a)).toBeLessThan(9); expect(db(b / a)).toBeGreaterThan(0);
    const h = new HarmonicBank(SR), q = new Float32Array([1, 0.5, 0, 0, 0, 0, 0, 0, 0, 0]), c = H({ partials: q });
    const [L] = run(7, (l, r, _b, t) => { c.gate = t > 0.1 && t < 1.5 ? 1 : 0; q[1] = t < 0.7 ? 0 : 1; h.process(l, r, 128, c); });
    expect(maxStep(L)).toBeLessThan(0.02); expect(h.active).toBe(false);
  });
});

describe('frequency shifter', () => {
  const tone = (f: number) => { let i = 0; return () => 0.5 * Math.sin((2 * Math.PI * f * i++) / SR); };
  it.each([[440, 100], [60, 35], [1000, -300], [6000, 900], [300, 3.5], [12000, -4000]])('moves %f Hz by %f Hz', (f, hz) => {
    const s = new FrequencyShifter(SR), g = tone(f), x = new Float32Array(128);
    const [L] = run(5, (l, r) => { for (let i = 0; i < 128; i++) x[i] = g(); s.process(x, x, l, r, 128, hz); });
    const a = 2 * SR, up = mag(L, f + hz, a);
    expect(Math.abs(db(up / 0.5))).toBeLessThan(0.2);
    expect(db(mag(L, Math.abs(f - hz), a) / up), 'sideband').toBeLessThan(-55);
    expect(db(mag(L, f, a) / up), 'carrier leak').toBeLessThan(-55);
  });
  it('is a bit-exact bypass at 0 and switches without clicks', () => {
    const s = new FrequencyShifter(SR), g = tone(200), x = new Float32Array(128), all: number[] = [];
    const [L] = run(3, (l, r, _b, t) => { for (let i = 0; i < 128; i++) { x[i] = g(); all.push(x[i]); } s.process(x, x, l, r, 128, t > 0.5 && t < 1.5 ? 50 : 0); });
    for (let i = 0; i < SR / 2 - 200; i++) expect(L[i]).toBe(Math.fround(all[i]));
    for (let i = 2.5 * SR; i < L.length; i++) if (L[i] !== Math.fround(all[i])) throw new Error('not bypassed at ' + i);
    expect(maxStep(L)).toBeLessThan(0.5 * 2 * Math.PI * 250 / SR * 2);
  });
});

describe('fx strip and crusher', () => {
  const noise = () => { const r = new Rand(9); return () => r.bi() * 0.4; };
  it('strip is transparent at filter 0.5 for mono', () => {
    const s = new Strip(SR), g = noise(), x = new Float32Array(128), all: number[] = [];
    const [L] = run(1, (l, r) => { for (let i = 0; i < 128; i++) all.push(x[i] = g()); s.process(x, x, l, r, 128, 0.5, 0, 0.36); });
    let e = 0; for (let i = 0; i < L.length; i++) e = Math.max(e, Math.abs(L[i] - all[i])); expect(e).toBeLessThan(1e-6);
  });
  it('closes as low-pass and rises as high-pass; bass stays mono', () => {
    const level = (f: number, filter: number) => { const s = new Strip(SR), x = new Float32Array(128); let k = 0;
      const [L] = run(1.5, (l, r) => { for (let i = 0; i < 128; i++) x[i] = Math.sin(2 * Math.PI * f * k++ / SR); s.process(x, x, l, r, 128, filter, 0, 0.36); }); return db(mag(L, f, SR / 2)); };
    expect(level(4000, 0.15)).toBeLessThan(-40); expect(level(60, 0.15)).toBeGreaterThan(-3);
    expect(level(60, 0.85)).toBeLessThan(-40); expect(level(12000, 0.85)).toBeGreaterThan(-3);
    const s = new Strip(SR), x = new Float32Array(128), y = new Float32Array(128); let k = 0;
    const [L, R] = run(1, (l, r) => { for (let i = 0; i < 128; i++) { x[i] = Math.sin(2 * Math.PI * 40 * k++ / SR); y[i] = -x[i]; } s.process(x, y, l, r, 128, 0.5, 0, 1); });
    let d = 0; for (let i = SR / 2; i < SR - 200; i++) d = Math.max(d, Math.abs(L[i] - R[i])); expect(d).toBeLessThan(1.1); // 2.0 in, x1.7 width without mono bass = 3.4
  });
  it('crusher passes through at 0 and never blows up', () => {
    const s = new Crusher(SR), g = noise(), x = new Float32Array(128);
    run(0.2, (l, r) => { for (let i = 0; i < 128; i++) x[i] = g(); s.process(x, x, l, r, 128, 0); expect(l).toEqual(x); });
    const [L] = run(1, (l, r, _b, t) => { for (let i = 0; i < 128; i++) x[i] = g(); s.process(x, x, l, r, 128, t); });
    expect(maxAbs(L)).toBeLessThan(0.6);
  });
});

describe('limiter', () => {
  it('never exceeds its ceiling, whatever comes in', () => {
    const m = new Limiter(SR), rnd = new Rand(4), x = new Float32Array(128), y = new Float32Array(128); let k = 0;
    const [L, R] = run(4, (l, r, b) => {
      const g = [0.1, 1, 8, 0.5, 30][(b / 40 | 0) % 5];
      for (let i = 0; i < 128; i++) { x[i] = g * (Math.sin(2 * Math.PI * 50 * k++ / SR) + rnd.bi() * 0.5 + (rnd.next() > 0.999 ? 5 : 0)); y[i] = g * rnd.bi(); }
      m.process(x, y, l, r, 128);
    });
    expect(Math.max(maxAbs(L), maxAbs(R))).toBeLessThanOrEqual(CEILING + 0.002);
  });
  it('leaves quiet material alone apart from the delay', () => {
    const m = new Limiter(SR), x = new Float32Array(128); let k = 0; const f = (i: number) => 0.4 * Math.sin(2 * Math.PI * 1000 * i / SR);
    const [L] = run(2, (l, r) => { for (let i = 0; i < 128; i++) x[i] = f(k++); m.process(x, x, l, r, 128); });
    for (let i = SR; i < SR + 500; i++) expect(Math.abs(L[i] - f(i - m.latency + 1))).toBeLessThan(0.004);
  });
});

describe('robustness', () => {
  it('survives extreme, random and non-finite parameters', () => {
    const rnd = new Rand(77), v = new StretchVoice(SR, 1, tables), h = new HarmonicBank(SR), ri = new Riser(SR);
    const sh = new FrequencyShifter(SR), cr = new Crusher(SR), st = new Strip(SR), li = new Limiter(SR);
    const wild = (a: number, b: number) => { const q = rnd.next(); return q < 0.03 ? NaN : q < 0.05 ? Infinity : q < 0.07 ? -1e9 : a + (b - a) * rnd.next(); };
    const l = new Float32Array(128), r = new Float32Array(128), a = new Float32Array(128), b = new Float32Array(128), parts = new Float32Array(10);
    let peak = 0;
    for (let k = 0; k < 6000; k++) {
      if (k % 3 === 0) parts.forEach((_, i) => (parts[i] = wild(0, 1)));
      const big = k > 5000 ? 1e30 : 1;
      v.process(a, b, 128, { gate: rnd.next() > 0.1 ? 1 : 0, freq: wild(5, 20000), level: wild(-1, 2), tension: wild(-1, 2), brightness: wild(-1, 2), fm: wild(0, 1), vibrato: wild(0, 1), unison: wild(0, 1), pan: wild(-2, 2) });
      if (!allFinite(a) || !allFinite(b)) throw new Error('stretch ' + k);
      peak = Math.max(peak, maxAbs(a));
      h.process(l, r, 128, { gate: rnd.next() > 0.1 ? 1 : 0, root: wild(1, 20000), stretch: wild(0, 4), level: wild(0, 1), shimmer: wild(0, 1), pan: wild(-1, 1), partials: parts });
      if (!allFinite(l) || !allFinite(r)) throw new Error('harm ' + k);
      for (let i = 0; i < 128; i++) { a[i] = (a[i] + l[i]) * big; b[i] += r[i]; }
      if (k % 50 === 0) a[5] = NaN;
      sh.process(a, b, l, r, 128, wild(-3000, 3000)); cr.process(l, r, a, b, 128, wild(0, 1)); st.process(a, b, l, r, 128, wild(0, 1), wild(0, 1), wild(0, 1));
      ri.process(a, b, 128, wild(0, 1), wild(0, 4), wild(0, 4)); if (!allFinite(a)) throw new Error('riser ' + k);
      li.process(l, r, a, b, 128);
      if (!allFinite(a) || !allFinite(b) || maxAbs(a) > 0.98) throw new Error('chain ' + k);
    }
    expect(peak).toBeLessThan(3);
  });
});
