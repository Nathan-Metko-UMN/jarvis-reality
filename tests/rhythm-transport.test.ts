/// <reference types="node" />
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOOKAHEAD, createTransport } from '../src/audio/rhythm/transport';
import { fillPattern, STYLE_NAMES } from '../src/audio/rhythm/patterns';
import { renderVoice, VARIATIONS } from '../src/audio/rhythm/voices';
import { DRUM_LANES } from '../src/core/types';
import { tone } from './rhythm-util';
import { mkdirSync, writeFileSync } from 'node:fs';

const make = () => { const ctx = { currentTime: 1.234 }; return { ctx, t: createTransport(ctx as unknown as BaseAudioContext) }; };

describe('transport', () => {
  beforeEach(() => { vi.useFakeTimers(); }); afterEach(() => { vi.useRealTimers(); });
  it('announces every step once, ahead of time, on the grid', () => {
    const { ctx, t } = make(); const got: [number, number][] = [];
    t.bpm = 125; t.onStep((s, w) => { got.push([s, w]); expect(w).toBeGreaterThanOrEqual(ctx.currentTime); });
    t.start(); const t0 = got[0][1];
    for (let i = 0; i < 4000; i++) { ctx.currentTime += 0.01 + 0.015 * (i % 2); t.tick(); }
    got.forEach(([s, w], i) => { expect(s).toBe(i); expect(w).toBeCloseTo(t0 + i * 0.12, 9); });
    expect(got.length).toBeGreaterThan(550); t.dispose();
  });
  it('keeps the phase continuous and all scheduled steps valid while the tempo is swept', () => {
    const { ctx, t } = make(); const got: number[] = []; t.onStep((_, w) => got.push(w)); t.start();
    let last = 0;
    for (let i = 0; i < 3000; i++) {
      ctx.currentTime += 0.016; t.bpm = 110 + 50 * Math.sin(i / 40); t.tick();
      const p = t.positionBars(); expect(p).toBeGreaterThanOrEqual(last); expect(p - last).toBeLessThan(0.016 * 161 / 240 + 1e-9); last = p;
      // times announced earlier still sit on their step
      const k = got.length - 1; expect(t.map.beatAt(got[k]) * 4).toBeCloseTo(k, 6);
    }
    for (let i = 1; i < got.length; i++) { const d = got[i] - got[i - 1]; expect(d).toBeGreaterThan(15 / 161); expect(d).toBeLessThan(15 / 59); }
    expect(t.map.n).toBeLessThan(64); t.dispose();
  });
  it('gives boundaries strictly in the future and on the grid', () => {
    const { ctx, t } = make(); t.bpm = 133; t.start(); const t0 = t.nextBar(); expect(t0).toBeGreaterThan(ctx.currentTime);
    for (let i = 0; i < 2000; i++) {
      ctx.currentTime = i % 7 === 0 ? t.nextSixteenth() : ctx.currentTime + 0.013;
      for (const [f, len] of [[t.nextSixteenth, 0.25], [t.nextBeat, 1], [t.nextBar, 4]] as const) {
        const n = f.call(t), beats = (n - t0) * 133 / 60 / len;
        expect(n).toBeGreaterThan(ctx.currentTime); expect(n - ctx.currentTime).toBeLessThanOrEqual(len * 60 / 133 + 1e-6);
        expect(Math.abs(beats - Math.round(beats))).toBeLessThan(1e-6);
      }
    }
    t.dispose();
  });
  it('skips what was missed during a long stall instead of bursting', () => {
    const { ctx, t } = make(); const got: [number, number][] = []; t.onStep((s, w) => got.push([s, w])); t.start(); got.length = 0;
    ctx.currentTime += 30; t.tick();
    expect(got.length).toBeLessThan(3); for (const [, w] of got) expect(w).toBeGreaterThan(ctx.currentTime - 0.05);
    expect(got[0][0]).toBeGreaterThan(190); t.dispose();
  });
  it('restarts from zero, stops cleanly and unsubscribes', () => {
    const { ctx, t } = make(); let n = 0; const off = t.onStep(() => { n++; if (n === 2) t.stop(); }); t.start();
    ctx.currentTime += 5; t.tick(); t.tick(); expect(n).toBe(2); expect(t.running).toBe(false); expect(t.positionBars()).toBe(0);
    t.start(); expect(t.positionBars()).toBe(0); expect(t.positionBars(ctx.currentTime + LOOKAHEAD)).toBeGreaterThan(0); off(); n = 0; ctx.currentTime += 0.1; t.tick(); expect(n).toBe(0); t.dispose();
  });
});

describe('patterns', () => {
  const make8 = () => Array.from({ length: 8 }, () => new Float32Array(16));
  it('are valid, deterministic, grow smoothly and never fight themselves', () => {
    expect(STYLE_NAMES.length).toBeGreaterThanOrEqual(5);
    const finals = new Set<string>();
    STYLE_NAMES.forEach((name, style) => {
      const a = make8(), b = make8(); let prev = make8().map(l => Array.from(l)), count = 0;
      fillPattern(a, 0, style); expect(a.every(l => l.every(v => v === 0))).toBe(true);
      for (let d = 2; d <= 200; d++) {
        fillPattern(a, d / 200, style); fillPattern(b, d / 200, style);
        let n = 0;
        a.forEach((l, i) => l.forEach((v, s) => {
          expect(v).toBeGreaterThanOrEqual(prev[i][s] - 1e-6); expect(v).toBeLessThanOrEqual(1); expect(b[i][s]).toBe(v);
          if (v > 0) { n++; expect(v, `${name} ${i} ${s}`).toBeGreaterThan(0.08); }
        }));
        for (let s = 0; s < 16; s++) expect(a[2][s] > 0 && a[3][s] > 0, `${name}: closed and open hat together at ${s}`).toBe(false);
        expect(n - count).toBeLessThanOrEqual(d === 2 ? 6 : 3); count = n; prev = a.map(l => Array.from(l));
        expect(a[0][0]).toBeGreaterThan(0.8);
      }
      expect(count, name).toBeGreaterThan(18);
      const v = prev.flat().filter(x => x > 0); expect(Math.min(...v) / Math.max(...v), 'dynamics').toBeLessThan(0.6);
      finals.add(JSON.stringify(prev));
    });
    expect(finals.size).toBe(STYLE_NAMES.length);
    for (const [d, s] of [[NaN, 0], [0.5, NaN], [9, -3], [0.5, 1e6], [0.4, 2.5]]) { const p = make8(); fillPattern(p, d, s); expect(p.flatMap(l => Array.from(l)).every(Number.isFinite)).toBe(true); }
  });
});

describe('drum voices', () => {
  it('are clean, distinct and sit in the right part of the spectrum', () => {
    mkdirSync('tests/out/rhythm', { recursive: true });
    const SR = 48000, table: string[] = [];
    // [spectral centroid lo..hi, seconds until 40 dB below the peak lo..hi]
    const want: Record<string, number[]> = { kick: [40, 700, 0.2, 0.6], snare: [1000, 7000, 0.08, 0.35], hat: [8000, 14000, 0.02, 0.13], openHat: [8000, 14000, 0.2, 0.6], clap: [900, 5000, 0.06, 0.38], tom: [80, 700, 0.15, 0.55], rim: [800, 4000, 0.015, 0.1], crash: [5000, 13000, 0.7, 2] };
    const all: Float32Array[] = [];
    for (const name of DRUM_LANES) for (let v = 0; v < VARIATIONS; v++) {
      const ch = renderVoice(name, v, SR), x = ch[0]; let peak = 0;
      for (const c of ch) for (const s of c) { expect(Number.isFinite(s)).toBe(true); peak = Math.max(peak, Math.abs(s)); }
      expect(peak).toBeGreaterThan(0.75); expect(peak).toBeLessThanOrEqual(1);
      expect(Math.abs(x[0])).toBeLessThan(0.5); expect(Math.abs(x[x.length - 1])).toBeLessThan(1e-6);
      expect(Math.abs(x.reduce((a, b) => a + b, 0) / x.length)).toBeLessThan(0.01);
      let num = 0, den = 0; const n = Math.min(x.length, 14000);
      const bands: number[] = [];
      for (let f = 40; f < 22000; f *= 1.1) { const p = tone(x, 0, n, f, SR) ** 2 * f; num += p * f; den += p; bands.push(p); }
      let end = 0; for (let i = 0; i < x.length; i++) if (Math.abs(x[i]) > 0.01 * peak) end = i;
      const c = num / den, w = want[name];
      if (v === 0) { table.push(`${name.padEnd(8)} centroid ${c.toFixed(0).padStart(6)} Hz  decay ${(end / SR).toFixed(3)} s  peak ${peak.toFixed(2)}`); all.push(x); }
      expect(c, `${name} centroid`).toBeGreaterThan(w[0]); expect(c, `${name} centroid`).toBeLessThan(w[1]);
      expect(end / SR, `${name} decay`).toBeGreaterThan(w[2]); expect(end / SR, `${name} decay`).toBeLessThan(w[3]);
      if (v) { const y = renderVoice(name, 0, SR)[0]; let d = 0, e = 0; for (let i = 0; i < n; i++) { d += (x[i] - y[i]) ** 2; e += y[i] ** 2; } expect(d / e, `${name} variation`).toBeGreaterThan(0.001); }
      const pcm = Buffer.alloc(44 + x.length * 2 * ch.length);
      pcm.write('RIFF', 0); pcm.writeUInt32LE(pcm.length - 8, 4); pcm.write('WAVEfmt ', 8); pcm.writeUInt32LE(16, 16); pcm.writeUInt16LE(1, 20); pcm.writeUInt16LE(ch.length, 22);
      pcm.writeUInt32LE(SR, 24); pcm.writeUInt32LE(SR * 2 * ch.length, 28); pcm.writeUInt16LE(2 * ch.length, 32); pcm.writeUInt16LE(16, 34); pcm.write('data', 36); pcm.writeUInt32LE(x.length * 2 * ch.length, 40);
      for (let i = 0; i < x.length; i++) for (let k = 0; k < ch.length; k++) pcm.writeInt16LE(Math.round(ch[k]![i] * 32767), 44 + 2 * (i * ch.length + k));
      writeFileSync(`tests/out/rhythm/${name}-${v}.wav`, pcm);
    }
    // the kick lands on its fundamental
    expect(tone(all[0], 4000, 14000, 48, SR)).toBeGreaterThan(5 * tone(all[0], 4000, 14000, 400, SR));
    writeFileSync('tests/out/rhythm/voices.txt', table.join('\n'));
  }, 60000);
});
