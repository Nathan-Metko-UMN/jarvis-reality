import { describe, expect, it } from 'vitest';
import { PLUCK_VOICES, PluckBank } from '../../src/audio/engine/dsp/pluck';
import { ChordBank, type ChordControls } from '../../src/audio/engine/dsp/chord';
import { Rand } from '../../src/audio/engine/dsp/common';
import { CLASSIC, StringTables } from '../../src/audio/engine/dsp/wavetable';
import { midiToHz } from '../../src/core/scales';
import { SR, allFinite, cents, db, mag, maxAbs, maxJerk, peakHz, rmsOf, run } from './util';

interface Pluck { freq?: number; velocity?: number; position?: number; tone?: number; pan?: number; decay?: number }
const pluck = (b: PluckBank, id: number, o: Pluck = {}) =>
  b.pluck(id, o.freq ?? 220, o.velocity ?? 0.8, o.position ?? 0.6, o.tone ?? 0.3, o.pan ?? 0, o.decay ?? 5);
/** One string alone, mono. */
const one = (o: Pluck, seconds: number, each?: (b: PluckBank, t: number) => void) => {
  const b = new PluckBank(SR); pluck(b, 1, o);
  const [L, R] = run(seconds, (l, r, _b, t) => { each?.(b, t); b.process(l, r, 128); });
  return L.map((v, i) => (v + R[i]) / 2);
};
const level = (x: Float32Array, t: number, len = 0.05) => db(rmsOf(x, Math.round(t * SR), Math.round((t + len) * SR)));
/** Brightness of the first 0.2 s in dB: energy of the slope over energy of the wave. */
const bright = (x: Float32Array) => { let d = 0, e = 0; for (let i = 1; i < 9600; i++) { d += (x[i] - x[i - 1]) ** 2; e += x[i] ** 2; } return 10 * Math.log10(d / e); };

describe('plucked string', () => {
  it.each([40, 61.7, 82.41, 146.83, 220, 329.63, 523.25, 880, 1174.66, 1500])('is in tune at %f Hz', (freq) => {
    for (const tone of [0, 0.5, 1]) for (const velocity of [0.2, 1]) {
      const x = one({ freq, tone, velocity }, 2.5);
      expect(Math.abs(cents(peakHz(x, freq, 30, SR / 4, 2 * SR), freq)), `tone ${tone} velocity ${velocity}`).toBeLessThan(3);
    }
  });
  it('sounds within the first render quantum and peaks at once', () => {
    for (const freq of [82, 440]) {
      const x = one({ freq }, 0.5);
      expect(maxAbs(x, 0, 128)).toBeGreaterThan(0.02);
      expect(maxAbs(x, 0, SR * 0.013)).toBeGreaterThan(0.8 * maxAbs(x));
    }
  });
  it.each([[55, 2], [220, 0.5], [220, 6], [880, 3]])('at %f Hz falls by 60 dB in about %f s', (freq, decay) => {
    for (const tone of [0, 1]) {
      const x = one({ freq, decay, tone }, decay * 1.1), at = (k: number) => level(x, k * decay, Math.min(0.05, decay / 12)) - level(x, 0, Math.min(0.05, decay / 12));
      expect(at(1)).toBeLessThan(-52); expect(at(1)).toBeGreaterThan(-70);
      // Two stages: the first quarter falls faster than the third.
      expect(at(0) - at(0.2)).toBeGreaterThan(1.2 * (at(0.6) - at(0.8)));
      expect(at(0.1)).toBeLessThan(-3);
    }
  });
  it('gets brighter with velocity, steel and plucks near the end', () => {
    const b = (o: Pluck) => bright(one({ freq: 110, ...o }, 0.4));
    expect(b({ velocity: 1 })).toBeGreaterThan(b({ velocity: 0.2 }) + 2);
    expect(b({ tone: 1 })).toBeGreaterThan(b({ tone: 0 }) + 2);
    expect(b({ position: 1 })).toBeGreaterThan(b({ position: 0 }) + 3);
  });
  it('plucked in the middle is hollow: weak even partials', () => {
    const f = 196, x = one({ freq: f, position: 0 }, 0.5), y = one({ freq: f, position: 0.9 }, 0.5);
    const even = (s: Float32Array) => db(mag(s, 2 * f, 0, 9600) / mag(s, f, 0, 9600));
    expect(even(x)).toBeLessThan(-14); expect(even(y)).toBeGreaterThan(-6);
  });
  it('is slightly inharmonic, more so in steel', () => {
    const sharp = (tone: number) => { const x = one({ freq: 110, tone, position: 0.9 }, 1); return cents(peakHz(x, 990, 40, 4800, SR / 2), 990); };
    expect(sharp(0)).toBeGreaterThan(0.3); expect(sharp(1)).toBeGreaterThan(sharp(0) + 2); expect(sharp(1)).toBeLessThan(12);
  });
  it('bends to the exact pitch without clicks, up and down', () => {
    for (const to of [146.83, 440, 82.41]) {
      // 60 Hz control steps, as the hands send them.
      const x = one({ freq: 220, decay: 10, tone: 0.6 }, 4, (b, t) => { if (t > 0.5) b.bend(1, 220 * (to / 220) ** Math.min(1, Math.floor((t - 0.5) * 60) / 40)); });
      expect(Math.abs(cents(peakHz(x, to, 40, 2 * SR, 1.8 * SR), to)), `to ${to}`).toBeLessThan(3);
      const before = maxJerk(x, 0.3 * SR, 0.5 * SR);
      expect(maxJerk(x, 0.5 * SR, 2 * SR)).toBeLessThan(before * (to > 220 ? 4 : 1.3));
      expect(level(x, 1.6)).toBeGreaterThan(level(x, 0.4) - 18);
    }
  });
  it('mutes quickly and softly; unknown ids are ignored', () => {
    const x = one({ decay: 10 }, 1, (b, t) => { b.bend(99, 50); b.mute(99); if (t > 0.4 && t < 0.41) b.mute(1); });
    expect(maxAbs(x, 0.52 * SR)).toBeLessThan(maxAbs(x, 0.3 * SR, 0.4 * SR) * 0.03);
    expect(maxJerk(x, 0.4 * SR)).toBeLessThan(maxJerk(x, 0.3 * SR, 0.4 * SR) * 1.2);
  });
  it('steals the oldest string without a click and falls silent in the end', () => {
    const b = new PluckBank(SR); for (let i = 0; i < PLUCK_VOICES; i++) pluck(b, i + 1, { freq: 100 + 20 * i, decay: 4, velocity: 0.7 });
    let stolenAt = 0; const newcomer = new PluckBank(SR, 9); pluck(newcomer, 1, { freq: 660, velocity: 0.02, decay: 1 });
    const [alone] = run(0.03, (l, r) => { newcomer.process(l, r, 128); });
    const [L] = run(7, (l, r, _k, t) => { if (t > 1 && !stolenAt) { stolenAt = t; pluck(b, 50, { freq: 660, velocity: 0.02, decay: 1 }); } expect(b.sounding).toBeLessThanOrEqual(PLUCK_VOICES); b.process(l, r, 128); });
    expect(maxJerk(L, stolenAt * SR, (stolenAt + 0.03) * SR)).toBeLessThan((maxJerk(L, 0.9 * SR, stolenAt * SR) + maxJerk(alone)) * 1.1);
    expect(b.sounding).toBe(0); expect(maxAbs(L, L.length - 128)).toBe(0);
  });
  it('keeps evenly loud across the range', () => {
    const all = [55, 110, 220, 440, 880].map((freq) => level(one({ freq }, 0.4), 0, 0.3));
    expect(Math.max(...all) - Math.min(...all)).toBeLessThan(8);
  });
  it('survives abuse', () => {
    const b = new PluckBank(SR), rnd = new Rand(3), wild = (lo: number, hi: number) => { const q = rnd.next(); return q < 0.05 ? NaN : q < 0.08 ? 1e9 : q < 0.1 ? -5 : lo + (hi - lo) * rnd.next(); };
    let peak = 0; const l = new Float32Array(128), r = new Float32Array(128);
    for (let k = 0; k < 4000; k++) {
      if (k % 3 === 0) b.pluck(k, wild(20, 4000), wild(0, 1), wild(0, 1), wild(0, 1), wild(-1, 1), wild(0.1, 12));
      for (let j = 0; j < 4; j++) b.bend(k - j * 7, wild(20, 4000));
      if (k % 11 === 0) b.mute(k - 6);
      b.process(l, r, 128); if (!allFinite(l) || !allFinite(r)) throw new Error('not finite at ' + k); peak = Math.max(peak, maxAbs(l), maxAbs(r));
    }
    expect(peak).toBeLessThan(10);
  });
});

const tables = new StringTables(SR, CLASSIC);
const C = (o: Partial<ChordControls> = {}): ChordControls => ({ level: 0.8, brightness: 0.5, attack: 0, motion: 0, pan: 0, ...o });
const bank = (seed = 31) => new ChordBank(SR, seed, tables);

describe('chord', () => {
  it('plays every note in tune', () => {
    const c = bank(), notes = [45, 52, 57, 61, 64, 71]; c.setNotes(notes);
    const [L, R] = run(5, (l, r) => c.process(l, r, 128, C()));
    const M = L.map((v, i) => v + R[i]);
    for (const m of [45, 52, 61]) expect(Math.abs(cents(peakHz(M, midiToHz(m), 20, SR, 4 * SR), midiToHz(m))), `note ${m}`).toBeLessThan(4);
  });
  it('holds common notes and hands the others over in 40-80 ms', () => {
    const c = bank(); c.setNotes([57, 60, 64]);
    const [L, R] = run(3, (l, r, _b, t) => { if (Math.abs(t - 1.5) < 0.0014) c.setNotes([57, 62, 65]); c.process(l, r, 128, C({ brightness: 0.2 })); });
    // Mid channel shows the steady centre oscillator; 0.1 s windows separate notes two semitones apart only roughly.
    const M = L.map((v, i) => v + R[i]), at = (m: number, t: number) => mag(M, midiToHz(m), t * SR | 0, 0.1 * SR);
    const alone = bank(); alone.setNotes([57]);
    const [a, z] = run(3, (l, r) => alone.process(l, r, 128, C({ brightness: 0.2 }))), A = a.map((v, i) => v + z[i]);
    // The held note keeps the course it would have taken anyway: no dip and no new attack.
    const share = db(at(57, 1.3) / mag(A, 220, 1.3 * SR | 0, 0.1 * SR));
    for (const t of [1.45, 1.5, 1.6, 2]) expect(Math.abs(db(at(57, t) / mag(A, 220, t * SR | 0, 0.1 * SR)) - share), `t ${t}`).toBeLessThan(2);
    expect(db(at(60, 1.62) / at(60, 1.35))).toBeLessThan(-14);
    expect(at(62, 1.6)).toBeGreaterThan(at(62, 1.3) * 3);
    expect(maxJerk(L, 1.48 * SR, 1.6 * SR)).toBeLessThan(maxJerk(L, SR, 1.45 * SR) * 1.5);
  });
  it('does not grow much louder with more notes', () => {
    const loud = (notes: number[]) => { const c = bank(); c.setNotes(notes); const [L] = run(3, (l, r) => c.process(l, r, 128, C({ level: 1 }))); return db(rmsOf(L, SR)); };
    const a = loud([57]), b = loud([57, 60, 64]), d = loud([45, 52, 57, 60, 64, 67]);
    expect(Math.abs(b - a)).toBeLessThan(3); expect(Math.abs(d - a)).toBeLessThan(4); expect(d).toBeLessThan(-10);
  });
  it('attack turns the pad into keys', () => {
    const shape = (attack: number) => { const c = bank(); c.setNotes([57, 64]); const [L] = run(1.2, (l, r) => c.process(l, r, 128, C({ attack }))); return [level(L, 0, 0.02), level(L, 1, 0.1)]; };
    const [padOn, padHold] = shape(0), [keyOn, keyHold] = shape(1);
    expect(padOn).toBeLessThan(padHold - 3); expect(keyOn).toBeGreaterThan(keyHold);
  });
  it('rings out, goes idle and picks a note up again while it rings', () => {
    const c = bank(); c.setNotes([57]);
    const [L] = run(5, (l, r, b) => { if (b === 375) c.setNotes(null); if (b === 385) c.setNotes([57]); if (b === 750) c.setNotes([]); c.process(l, r, 128, C()); });
    expect(maxJerk(L, SR, 1.1 * SR)).toBeLessThan(maxJerk(L, 0.6 * SR, SR) * 1.4);
    expect(level(L, 2.2)).toBeLessThan(level(L, 1.9)); expect(level(L, 2.2)).toBeGreaterThan(level(L, 1.9) - 14);
    expect(c.active).toBe(false); expect(maxAbs(L, L.length - 128)).toBe(0);
  });
  it('survives a new chord every frame and nonsense', () => {
    const c = bank(), rnd = new Rand(8), l = new Float32Array(128), r = new Float32Array(128); let peak = 0;
    for (let k = 0; k < 6000; k++) {
      if (k % 6 === 0) c.setNotes(rnd.next() < 0.1 ? null : Array.from({ length: 8 }, () => (rnd.next() < 0.1 ? NaN : 30 + Math.floor(rnd.next() * 60))));
      const w = () => (rnd.next() < 0.05 ? NaN : rnd.next() * 1.2 - 0.1);
      c.process(l, r, 128, { level: w(), brightness: w(), attack: w(), motion: w(), pan: w() });
      if (!allFinite(l) || !allFinite(r)) throw new Error('not finite at ' + k); peak = Math.max(peak, maxAbs(l));
    }
    expect(peak).toBeLessThan(2.5);
  });
});
