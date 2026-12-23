import { existsSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { VoiceCore } from '../src/audio/voice/core';
import { Butterworth } from '../src/audio/voice/condition';
import { NoteSlots } from '../src/audio/voice/slots';
import { OUT, SR, cents, clickiness, controls, db, envelope, f0Of, hz, join, noise, peak, readWav, rms, run, spectrum, vowel, writeWav, type Vowel } from './voice-util';

const VOWELS: Vowel[] = ['a', 'e', 'i', 'o', 'u'];
const median = (x: number[]) => [...x].sort((a, b) => a - b)[x.length >> 1];
const DELAY = 0.014 * SR;

describe('pitch detection', () => {
  test('five vowels from 70 to 1000 Hz, no octave errors', () => {
    for (const v of VOWELS) for (const f of [70, 85, 110, 160, 220, 270, 330, 400, 500, 650, 800, 1000]) {
      const midi = run(vowel(v, f, 0.6)).midi.slice(38, 200), off = [...midi].map(m => Math.abs(cents(hz(m), f)));
      expect(Math.max(...off), `${v} ${f}`).toBeLessThan(18);
      expect(median(off), `${v} ${f}`).toBeLessThan(6);
    }
  }, 30000);
  test('breathy, unsteady voices', () => {
    let good = 0, all = 0;
    for (const v of VOWELS) for (const f of [85, 110, 160, 220, 330, 500, 800]) for (const m of run(vowel(v, f, 0.6, { breath: 0.15, jitter: 0.008 })).midi.slice(38, 200)) { all++; if (Math.abs(cents(hz(m || 1), f)) < 50) good++; }
    expect(good / all).toBeGreaterThan(0.97);
  }, 30000);
  test('follows a two-octave glide and a wide vibrato', () => {
    for (const f of [(t: number) => 100 * 4 ** t, (t: number) => 300 * 2 ** (0.08 * Math.sin(t * 2 * Math.PI * 5.5))]) {
      const midi = run(vowel('a', f, 1)).midi; let worst = 0;
      for (let b = 20; b < 365; b++) worst = Math.max(worst, Math.abs(cents(hz(midi[b]), f((b * 128) / SR - 0.009))));
      expect(worst).toBeLessThan(40);
    }
  });
  test('silence, hiss, rumble and white noise are not pitched; a voice is found within 40 ms', () => {
    for (const x of [new Float32Array(SR / 2), noise(0.8, 0.1, 5000), noise(0.8, 0.1), noise(0.8, 0.0005)]) {
      const m = run(x).midi; expect([...m].filter(Boolean).length / m.length).toBeLessThan(0.05);
    }
    for (const f of [80, 120, 200, 400]) expect((run(join(0.2, vowel('a', f, 0.3))).midi.findIndex(Boolean) * 128) / SR).toBeLessThan(0.24);
  });
});

describe('shifting', () => {
  test('lands on the asked pitch, equally loud', () => {
    for (const f of [90, 140, 233]) {
      const x = vowel('a', f, 1), base = rms(run(x).l, 16000, 44000);
      for (const p of [-24, -12, -7, -3, 1, 4, 7, 12, 19, 24]) {
        const y = run(x, { pitch: p }).l, want = f * 2 ** (p / 12);
        expect(Math.abs(cents(f0Of(y, want, 16000, 24000), want)), `${f} ${p}`).toBeLessThan(4);
        expect(Math.abs(db(rms(y, 16000, 44000) / base)), `${f} ${p}`).toBeLessThan(4.5);
      }
    }
  }, 30000);
  test('formants stay when the pitch moves and move when asked', () => {
    const x = vowel('a', 110, 1.4), at = [400, 730, 1090, 1700, 2440, 3400], env = (y: Float32Array, width: number) => envelope(y, 16000, 64000, at, width);
    for (const p of [-12, -5, 5, 12]) {
      const width = Math.max(200, 130 * 2 ** (p / 12)), a = env(run(x).l, width), b = env(run(x, { pitch: p }).l, width);
      a.forEach((v, i) => expect(Math.abs(v - b[i]), `${p} at ${at[i]} Hz`).toBeLessThan(5));
    }
    const top = (y: Float32Array, from: number) => { const c = Array.from({ length: 80 }, (_, i) => from + i * 10), e = envelope(y, 16000, 64000, c, 160); return c[e.indexOf(Math.max(...e))]; };
    const f3 = top(run(x).l, 2050); expect(f3).toBeGreaterThan(2300); expect(f3).toBeLessThan(2560);
    for (const formant of [-0.5, 0.5]) { const y = run(x, { formant }).l; expect(top(y, 2050 * 2 ** (0.58 * formant)) / f3).toBeCloseTo(2 ** (0.58 * formant), 1); expect(Math.abs(cents(f0Of(y, 110, 16000, 24000), 110))).toBeLessThan(3); }
  });
  test('adds under 25 ms, for every setting', () => {
    const smooth = (x: Float32Array) => { let s = 0; return x.map(v => (s += (Math.abs(v) - s) * 0.02)); };
    const parts: (Float32Array | number)[] = []; for (let i = 0; i < 14; i++) parts.push(vowel(VOWELS[i % 5], [80, 140, 230][i % 3], 0.09 + 0.03 * (i % 4)), 0.05 + 0.021 * (i % 3), noise(0.05, 0.03, 4000, i + 1), 0.03);
    const x = join(...parts), a = smooth(x), ma = rms(a);
    for (const set of [{}, { pitch: 7 }, { pitch: -7 }, { formant: 1 }, { tune: 1 }, { dry: 0, harmonyLevel: 1, h: [4] }, { vocoder: 1, notes: [45, 52, 57] }]) {
      const b = smooth(run(x, set).l), mb = rms(b); let best = -1, at = 0;
      for (let lag = 0; lag < 0.04 * SR; lag += 12) { let s = 0; for (let i = 0; i + 2000 < b.length; i += 8) s += (a[i] / ma) * (b[i + lag] / mb); if (s > best) { best = s; at = lag; } }
      expect((at / SR) * 1000, JSON.stringify(set)).toBeLessThan(25);
    }
  });
  test('untouched when nothing is set, and consonants stay untouched when shifted', () => {
    const like = (x: Float32Array, y: Float32Array, a: number, b: number) => { let s = 0, p = 0, q = 0; for (let i = a; i < b; i++) { const u = x[i], v = y[i + DELAY]; s += u * v; p += u * u; q += v * v; } return s / Math.sqrt(p * q); };
    const v = vowel('a', 140, 0.6), s = noise(0.6, 0.1, 5000);
    const ref = v.slice(); new Butterworth('high', 75, SR).process(ref, ref.length); // the only thing done to it
    expect(like(ref, run(v).l, 20000, 26000)).toBeGreaterThan(0.99); expect(like(ref, run(v, { formant: 0.011 }).l, 20000, 26000)).toBeGreaterThan(0.95);
    // No test dip of the feedback guard on an ordinary held vowel.
    for (const w of ['a', 'o', 'e'] as Vowel[]) { const y = run(vowel(w, 175, 4)).l; for (let t = 1; t < 3.8; t += 0.1) expect(Math.abs(db(rms(y, t * SR, (t + 0.1) * SR) / rms(y, 3.8 * SR, 3.9 * SR)))).toBeLessThan(1.5); }
    const plain = run(s).l; for (const pitch of [-12, 12]) { const y = run(s, { pitch }).l; for (let i = 0; i < y.length; i++) y[i] -= plain[i]; expect(rms(y)).toBeLessThan(1e-3); }
  });
});

test('tune pulls to the scale and glides from note to note', () => {
  const x = vowel('a', t => (t < 0.7 ? 226 : 268), 1.4, { jitter: 0 }), set = { key: 9, scale: 'minorPentatonic' as const };
  const hard = run(x, { ...set, tune: 1 }).l, half = run(x, { ...set, tune: 0.5 }).l;
  expect(Math.abs(cents(f0Of(hard, 220, 14000, 14000), 220))).toBeLessThan(3);
  expect(Math.abs(cents(f0Of(hard, 261.6, 45000, 14000), hz(60)))).toBeLessThan(3);
  expect(cents(f0Of(half, 223, 14000, 14000), 220)).toBeCloseTo(cents(226, 220) / 2, -1);
  expect(clickiness(hard, 6000, 62000)).toBeLessThan(2);
  // The stretched note is what gets tuned: 226 Hz + 3.4 semitones is nearest to C.
  expect(Math.abs(cents(f0Of(run(x, { ...set, tune: 1, pitch: 3.4 }).l, hz(60), 14000, 14000), hz(60)))).toBeLessThan(3);
});

test('harmonies sing their intervals, left and right', () => {
  const x = vowel('a', 147, 1.2), y = run(x, { dry: 0, harmonyLevel: 1, h: [4, 7] }), N = 16384, bin = SR / N;
  const at = (s: Float64Array, f: number) => { const k = Math.round(f / bin); return s.slice(k - 4, k + 5).reduce((a, b) => a + b); };
  const l = spectrum(y.l, 20000, 56000, N), r = spectrum(y.r, 20000, 56000, N), third = 147 * 2 ** (4 / 12), fifth = 147 * 2 ** (7 / 12);
  expect(10 * Math.log10(at(l, third * 4) / at(r, third * 4))).toBeGreaterThan(6);
  expect(10 * Math.log10(at(r, fifth * 3) / at(l, fifth * 3))).toBeGreaterThan(6);
  expect(at(l, third)).toBeGreaterThan(100 * at(l, 147));
  expect(db(rms(y.l, 20000, 56000) / rms(run(x).l, 20000, 56000))).toBeGreaterThan(-8);
});

describe('vocoder', () => {
  test('plays the chord with the shape of the vowel, at the level of the voice', () => {
    const at = [300, 600, 900, 1400, 2300, 3000], shape: number[][] = [];
    for (const v of ['a', 'i', 'u'] as Vowel[]) {
      const x = vowel(v, 118, 1), y = run(x, { vocoder: 1, notes: [45, 52, 57] }), dry = run(x);
      const a = envelope(dry.l, 16000, 44000, at, 260), b = envelope(y.l, 16000, 44000, at, 260), ma = a.reduce((s, q) => s + q) / 6, mb = b.reduce((s, q) => s + q) / 6;
      const c = a.reduce((s, q, i) => s + (q - ma) * (b[i] - mb), 0) / Math.sqrt(a.reduce((s, q) => s + (q - ma) ** 2, 0) * b.reduce((s, q) => s + (q - mb) ** 2, 0));
      expect(c, v).toBeGreaterThan(0.9); shape.push(b);
      expect(Math.abs(db(rms(y.l, 16000, 44000) / rms(dry.l, 16000, 44000)))).toBeLessThan(5);
      const s = spectrum(y.l, 16000, 44000, 16384), bin = SR / 16384, near = (f: number) => Math.max(...s.slice(Math.round(f / bin) - 1, Math.round(f / bin) + 2));
      expect(10 * Math.log10(near(220) / near(195))).toBeGreaterThan(10); // A, not the 118 Hz of the singer
    }
    expect(shape[1][4] - shape[2][4]).toBeGreaterThan(8); // "ee" is brighter than "oo"
  });
  test('keeps an S and changes chords without clicks', () => {
    const s = noise(0.5, 0.05, 5000), y = run(s, { vocoder: 1, notes: [45, 52, 57] }).l, d = run(s).l;
    expect(Math.abs(db(rms(y, 9600, 20000) / rms(d, 9600, 20000)))).toBeLessThan(6);
    const chords = [[45, 52, 57], [43, 50, 55, 59], [48, 52], [41, 48, 53, 57, 60, 64]], x = vowel('a', 130, 2);
    const z = run(x, { vocoder: 1, notes: chords[0] }, (c, t) => { const n = chords[Math.floor(t * 4) % 4]; c.carrier.set(n); c.carrierCount = n.length; });
    const still = run(x, { vocoder: 1, notes: chords[3] });
    expect(clickiness(z.l, 9600, 90000)).toBeLessThan(1.5 * clickiness(still.l, 9600, 90000));
  });
  test('common notes keep their voice', () => {
    const s = new NoteSlots(6); s.set([45, 52, 57], 3); for (let i = 0; i < 200; i++) s.step(0.003, 0.02, 0.02);
    s.set([57, 45, 53], 3); s.step(0.003, 0.02, 0.02);
    expect(s.note[0]).toBe(45); expect(s.note[2]).toBe(57); expect(s.note[1]).toBeGreaterThan(52); expect(s.note[1]).toBeLessThan(52.4);
  });
});

test('freeze holds the vowel for ever, steady and never repeating', () => {
  const x = join(vowel('a', 160, 0.8), 6), y = run(x, {}, (c, t) => { c.freeze = t > 0.6 ? 1 : 0; }); writeWav('freeze-vowel', y.l, y.r);
  expect(y.core.frozen).toBe(true);
  expect(Math.abs(cents(f0Of(y.l, 160, 5.5 * SR, 24000), 160))).toBeLessThan(8);
  const loud: number[] = []; for (let t = 1; t < 6.5; t += 0.1) loud.push(db(rms(y.l, t * SR, (t + 0.1) * SR)));
  expect(Math.max(...loud) - Math.min(...loud)).toBeLessThan(3);
  expect(Math.abs(loud[30] - db(rms(y.l, 0.3 * SR, 0.55 * SR)))).toBeLessThan(3);
  // Loudness of every cycle: a loop would make it correlate with itself at the loop length.
  const p = SR / 160, e: number[] = []; for (let i = 0; i < 800; i++) { let s = 0; const a = Math.round(1.2 * SR + i * p); for (let k = 1; k < p; k++) s += Math.abs(y.l[a + k] - y.l[a + k - 1]); e.push(s); }
  const m = e.reduce((a, b) => a + b) / e.length, v = e.reduce((a, b) => a + (b - m) ** 2, 0) / e.length; let worst = 0;
  for (let lag = 6; lag < 400; lag++) { let s = 0; for (let i = 0; i + lag < e.length; i++) s += (e[i] - m) * (e[i + lag] - m); worst = Math.max(worst, s / (e.length - lag) / v); }
  expect(worst).toBeLessThan(0.5);
  const back = run(x, {}, (c, t) => { c.freeze = t > 0.6 && t < 2 ? 1 : 0; });
  expect(rms(back.l, 2.5 * SR, 3 * SR)).toBeLessThan(1e-4); expect(back.core.frozen).toBe(false);
  // Letting go and grabbing again a moment later takes the new vowel.
  const two = run(join(vowel('a', 160, 0.7), vowel('a', 240, 1), 1), {}, (c, t) => { c.freeze = (t > 0.5 && t < 0.9) || t > 1.15 ? 1 : 0; });
  expect(Math.abs(cents(f0Of(two.l, 240, 2 * SR, 24000), 240))).toBeLessThan(8);
  const high = run(x, {}, (c, t) => { c.freeze = t > 0.6 ? 1 : 0; c.pitch = t > 1 ? 7 : 0; });
  expect(Math.abs(cents(f0Of(high.l, 160 * 2 ** (7 / 12), 3 * SR, 24000), 160 * 2 ** (7 / 12)))).toBeLessThan(8);
});

describe('input', () => {
  test('a quiet microphone comes up, room noise does not', () => {
    const quiet = run(join(0.3, vowel('a', 140, 2.5, { level: 0.006 })));
    expect(db(rms(quiet.l, 2 * SR, 2.7 * SR))).toBeGreaterThan(-29);
    expect(db(rms(run(vowel('a', 140, 1.5, { level: 0.35 })).l, SR, 1.4 * SR))).toBeLessThan(-10);
    const hush = noise(3, 0.0015); expect(db(rms(run(hush).l, 2 * SR, 3 * SR))).toBeLessThan(-70);
    const held = run(vowel('u', 200, 9)).l; expect(db(rms(held, 8 * SR, 8.8 * SR) / rms(held, 2 * SR, 3 * SR))).toBeGreaterThan(-1);
    expect(quiet.level[500]).toBeGreaterThan(0.2); expect(quiet.level[50]).toBeLessThan(0.05);
  });
  test('survives NaN, infinity, DC, clipping and silence with everything on', () => {
    const wild = join(vowel('a', 130, 0.4, { level: 2 }), noise(0.3, 3), 0.2, new Float32Array(SR / 5).fill(1), vowel('i', 900, 0.3, { level: 1 }));
    wild.fill(NaN, 9000, 9200); wild[30000] = Infinity; for (let i = 40000; i < 42000; i++) wild[i] = i & 32 ? 1e30 : -1e30;
    const y = run(wild, { pitch: 24, formant: 1, tune: 1, vocoder: 0.6, freeze: 0.5, h: [-24, 24, 12, 7], harmonyLevel: 1, notes: [30, 45, 52, 57, 90, 110] });
    expect(y.l.every(Number.isFinite) && y.r.every(Number.isFinite)).toBe(true); expect(peak(y.l)).toBeLessThanOrEqual(1);
    const none = new VoiceCore(SR), l = new Float32Array(128).fill(9), r = l.slice(); for (let i = 0; i < 50; i++) none.process(null, l, r, 128, controls({ vocoder: 1 })); expect(peak(l)).toBeLessThan(1e-6);
  });
  test('stairs in every control do not click', () => {
    const x = vowel('o', 150, 3), calm = clickiness(run(x, { harmonyLevel: 0.8, h: [4, 7] }).l, 9600, 140000);
    const y = run(x, { h: [4, 7], notes: [48, 55] }, (c, t) => { const s = Math.floor(t * 60) / 60, w = (k: number) => 0.5 + 0.5 * Math.sin(s * k); c.pitch = 14 * Math.sin(s * 3); c.formant = Math.sin(s * 4); c.harmonyLevel = w(9); c.tune = w(5); c.vocoder = w(7); c.freeze = t % 1 > 0.6 ? w(11) : 0; c.dry = w(13); c.harmonyCount = t % 0.5 > 0.25 ? 1 : 2; });
    expect(clickiness(y.l, 9600, 140000)).toBeLessThan(Math.max(1.6, 1.5 * calm));
  });
});

describe('feedback guard', () => {
  /** Speaker -> room -> microphone: 45 ms late, strongest around one frequency, `gain` at the peak. */
  function loop(voice: Float32Array, gain: number, centre: number, guarded: boolean) {
    const core = new VoiceCore(SR), c = controls(), n = voice.length, out = new Float32Array(n + 128), r = new Float32Array(128), mic = new Float32Array(128), late = 2160;
    const R = Math.exp((-Math.PI * 300) / SR), a1 = 2 * R * Math.cos((2 * Math.PI * centre) / SR), a2 = -R * R, k = (1 - R) * 1.9; let y1 = 0, y2 = 0, x2 = 0, x1 = 0; let ducks = 0;
    for (let i = 0; i + 128 <= n; i += 128) {
      for (let j = 0; j < 128; j++) { const u = (out[i + j - late] ?? 0) + 1e-5 * Math.sin(i + j), y = k * (u - x2) / 2 + a1 * y1 + a2 * y2; x2 = x1; x1 = u; y2 = y1; y1 = y; mic[j] = Math.max(-1, Math.min(1, voice[i + j] + gain * y)); }
      if (!guarded) (core as unknown as { guard: { reset(): void } }).guard.reset();
      core.process(mic, out.subarray(i, i + 128), r, 128, c); if (core.howling) ducks++;
    }
    return { out, ducks };
  }
  test('stops a howl within some seconds and lets the voice come back', () => {
    for (const hzAt of [700, 1800, 3400]) {
      const voice = join(0.2, vowel('a', 150, 0.8), 4, vowel('a', 150, 0.6)), wild = loop(voice, 0.9, hzAt, false).out, safe = loop(voice, 0.9, hzAt, true).out;
      if (hzAt === 1800) { writeWav('howl-unguarded', wild.subarray(0, voice.length)); writeWav('howl-guarded', safe.subarray(0, voice.length)); }
      expect(db(rms(wild, 3 * SR, 4.8 * SR)), `${hzAt} rings`).toBeGreaterThan(-20);
      expect(db(rms(safe, 3 * SR, 4.8 * SR)), `${hzAt} guarded`).toBeLessThan(-26);
      expect(db(rms(safe, 5.1 * SR, 5.5 * SR)), `${hzAt} next phrase`).toBeGreaterThan(-32);
    }
  }, 20000);
  test('leaves singing alone', () => {
    for (const v of VOWELS) for (const f of [110, 220, 440, 700, 950]) expect(run(vowel(v, t => f * 2 ** (0.02 * Math.sin(t * 34)), 1.2, { level: 0.2 })).howl.length, `${v} ${f}`).toBe(0);
    let tunes = 0, x: Float32Array;
    for (let seed = 0; seed < 12; seed++) { // notes of all lengths, so that some end during a test dip
      x = join(...Array.from({ length: 8 }, (_, i) => vowel(VOWELS[(i + seed) % 5], t => (180 + 60 * ((i * 5 + seed) % 7)) * 2 ** (0.01 * Math.sin(t * 34)), 0.35 + 0.04 * ((i * 7 + seed * 3) % 11), { seed: seed + 1 })));
      tunes += run(x).howl.length ? 1 : 0;
    }
    expect(tunes).toBe(0);
  }, 40000);
});

test('works at 44.1 kHz', () => {
  const x = vowel('a', 140, 1, { sr: 44100 }), y = run(x, { pitch: 5 }, undefined, 44100).l, want = 140 * 2 ** (5 / 12);
  expect(Math.abs(cents(f0Of(y, want, 15000, 20000, 44100), want))).toBeLessThan(4);
});

test('everything on takes well under a quarter of a core', () => {
  const x = join(vowel('a', 180, 2), noise(0.5, 0.05, 4000), vowel('i', 300, 2.5)), set = { pitch: 5, formant: 0.4, tune: 1, vocoder: 0.5, freeze: 0.5, h: [4, 7, 12, -12], harmonyLevel: 1, notes: [45, 52, 57, 60, 64, 67] };
  run(x, set); const t = performance.now(), y = run(x, set), load = (performance.now() - t) / 1000 / (x.length / SR);
  console.log(`voice: all features ${(load * 100).toFixed(1)}% of one core`);
  expect(y.core.frozen).toBe(true); expect(load).toBeLessThan(0.25);
});

test('before/after recordings', () => {
  const tune = [57, 60, 62, 64, 62, 60, 57], parts: Float32Array[] = [];
  tune.forEach((m, i) => { const f = hz(m - 5); parts.push(noise(0.07, 0.02, 4500, i + 1), vowel(VOWELS[i % 5], t => f * 2 ** ((0.35 * Math.sin(t * 34) - 0.6 * Math.exp(-t * 14)) / 12), 0.55, { breath: 0.06, jitter: 0.006, seed: i + 1 })); });
  const x = join(...parts), set = { key: 9, scale: 'minorPentatonic' as const }; writeWav('sung-0-before', x);
  for (const [name, s] of Object.entries({ 'up5': { pitch: 5 }, 'down12': { pitch: -12 }, 'formant-small': { formant: 1 }, 'tuned': { tune: 1, ...set }, 'choir': { harmonyLevel: 0.8, h: [3, 7, 12, -12] }, 'vocoder': { vocoder: 1, notes: [45, 52, 57, 60, 64] } })) {
    const y = run(x, s); writeWav(`sung-${name}`, y.l, y.r); expect(db(rms(y.l))).toBeGreaterThan(-32);
    // Real words, if somebody has put speech0.wav (48 kHz) there, e.g. from the Windows speech synthesiser.
    if (existsSync(`${OUT}/speech0.wav`)) { const z = run(readWav(`${OUT}/speech0.wav`).x, s); writeWav(`speech0-${name}`, z.l, z.r); }
  }
});
