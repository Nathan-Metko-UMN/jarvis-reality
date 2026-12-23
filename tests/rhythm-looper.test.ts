import { describe, expect, it } from 'vitest';
import { Rig, maxStep, rms, tone } from './rhythm-util';

const SR = 48000;
// deterministic noise-like signal, unique per frame
const noise = (f: number) => { let h = Math.imul(f ^ 0x9e3779b9, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16; return (h / 2147483648) * 0.5; };
const sine = (hz: number, a = 0.5) => (f: number) => a * Math.sin(2 * Math.PI * hz * f / SR);
const barOf = (bpm: number) => 240 / bpm * SR;
/** short decaying click at every multiple of `every` frames */
const clicks = (every: number, from = 0) => (f: number) => { const k = (f - from) % every; return f >= from && k < 400 ? Math.exp(-k / 60) * Math.cos(k * 0.6) * 0.9 : 0; };
const onsets = (x: number[], from: number, gap = 2000, thr = 0.4) => { const o: number[] = []; for (let i = from; i < x.length; i++) if (Math.abs(x[i]) > thr) { o.push(i); i += Math.floor(gap); } return o; };
const finite = (x: number[]) => { for (const v of x) if (!Number.isFinite(v)) return false; return true; };

function recorded(bpm: number, bars: number, input: (f: number) => number, extra = 0) {
  const r = new Rig(); r.input = input;
  r.start(bpm); r.block(); r.toggle(0, bars);
  r.toBeat(4 + bars * 4 + extra);
  return r;
}

describe('recording and playback', () => {
  it('starts at the next bar, records exactly N bars and repeats them sample-exactly, for awkward tempos too', () => {
    for (const [bpm, bars] of [[120, 1], [93, 2], [137.3, 1], [100, 4], [171.7, 2]]) {
      const r = recorded(bpm, bars, noise, 0.1);
      expect(r.states[0]).toEqual(['empty', 'armed', 'recording', 'playing']);
      const bar = barOf(bpm), start = Math.round(bar), fade = r.core.sizes.fade;
      r.toBeat(4 + bars * 4 * 4);
      for (let k = 1; k < 4; k++) {
        const s = Math.round(bar * (1 + k * bars)), e = Math.round(bar * (1 + (k + 1) * bars));
        let bad = 0;
        for (let i = 0; i < e - s - fade; i++) if (Math.abs(r.out[s + i] - Math.fround(noise(start + i))) > 1e-6) bad++;
        expect(bad, `bpm ${bpm} cycle ${k}`).toBe(0);
      }
      expect(rms(r.out, 0, Math.round(bar * (1 + bars)) - fade)).toBe(0);
    }
  });
  it('never drifts from the grid over hundreds of cycles with a fractional loop length', () => {
    const r = recorded(97.3, 1, noise), bar = barOf(97.3);
    r.record = false; r.toBeat(4 * 300); r.record = true; r.out = [];
    const f0 = r.frame; r.toBeat(4 * 302);
    const s = Math.round(bar * 301) - f0;
    for (let i = 0; i < 5000; i++) expect(r.out[s + i]).toBeCloseTo(noise(Math.round(bar) + i), 6);
  });
  it('is stereo', () => {
    const r = new Rig(); r.input = f => [noise(f), -0.5 * noise(f + 7)];
    r.start(120); r.block(); r.toggle(); r.toBeat(10);
    const s = 96000 * 2;
    expect(r.out[s + 100]).toBeCloseTo(noise(96000 + 100), 6);
    expect(r.outR[s + 100]).toBeCloseTo(-0.5 * noise(96000 + 107), 6);
  });
  it('has no click at the seam of a sound that does not fit the loop', () => {
    for (const hz of [55, 221.7, 1003]) {
      const r = recorded(113, 1, sine(hz), 0);
      r.toBeat(4 * 8);
      const max = 0.5 * 2 * Math.PI * hz / SR;
      expect(maxStep(r.out, 0, r.out.length), `${hz}`).toBeLessThan(max * 1.25 + 0.5 * 1.6 / r.core.sizes.fade);
    }
  });
  it('keeps the attack of a hit exactly on the downbeat', () => {
    const r = recorded(120, 1, clicks(96000)); r.toBeat(16);
    const s = 96000 * 2;
    expect(r.out[s]).toBeCloseTo(0.9, 5); expect(r.out[s + 96000]).toBeCloseTo(0.9, 5);
  });
  it('moves audio earlier by the latency compensation', () => {
    const lat = 4800, r = new Rig(); r.send({ t: 'latency', frames: lat });
    r.input = noise; r.start(120); r.block(); r.toggle(); r.toBeat(16);
    for (const k of [2, 3]) for (let i = 0; i < 90000; i += 97) expect(r.out[96000 * k + i]).toBeCloseTo(noise(96000 + lat + i), 6);
  });
  it('keeps the pre-roll when armed just before the bar', () => {
    const r = new Rig(); r.input = sine(200); r.start(120);
    r.to(96000 - 128); r.toggle(); r.toBeat(20);
    expect(r.states[0].slice(0, 4)).toEqual(['empty', 'armed', 'recording', 'playing']);
    expect(maxStep(r.out, 0, r.out.length)).toBeLessThan(0.5 * 2 * Math.PI * 200 / SR * 1.25 + 0.003);
  });
  it('is not disturbed when the host repeats a frame number, but follows a real jump', () => {
    const run = (glitch: boolean) => {
      const r = new Rig(); r.input = noise; r.start(120); r.block(); r.toggle();
      const p = r.core.process.bind(r.core); let k = 0;
      if (glitch) r.core.process = (a, b, c, d, n, f) => p(a, b, c, d, n, ++k % 5 === 0 ? f - 128 : f);
      r.toBeat(16); return r;
    };
    expect(run(true).out).toEqual(run(false).out);
    const r = run(false); r.input = () => 0; r.frame += 128 * 1000; r.out = []; const f0 = r.frame; r.to(f0 + 200000);
    for (let f = Math.ceil(f0 / 96000) * 96000 + 5, i = 0; i < 90000; i += 101) expect(r.out[f - f0 + i]).toBeCloseTo(noise(96000 + 5 + i), 6);
  });
  it('restarts with loops aligned and keeps their relative position', () => {
    const r = new Rig(); r.input = f => noise(f); r.start(120); r.block();
    r.toggle(0, 1); r.toBeat(5); r.toggle(1, 2); r.toBeat(18);
    r.send({ t: 'stop' }); r.to(r.frame + 3000);
    const quiet = r.out.length; r.to(r.frame + 9600);
    expect(rms(r.out, quiet, r.out.length)).toBe(0);
    r.input = () => 0; r.start(120, 2880);
    const f0 = r.frame + 2880; r.toBeat(12);
    // track 0 recorded from bar 1, track 1 from bar 2: after the restart track 1 lags by one bar
    for (let i = 10; i < 80000; i += 331) expect(r.out[f0 + 96000 + i]).toBeCloseTo(noise(96000 + i) + noise(96000 * 2 + i), 5);
  });
});

describe('state machine', () => {
  const rig = () => { const r = new Rig(); r.input = noise; r.start(120); r.block(); return r; };
  it('armed -> cancel, and every rapid double toggle', () => {
    const r = rig();
    r.toggle(); r.toggle(); r.block(); expect(r.state()).toBe('empty');
    r.toggle(); r.block(); expect(r.state()).toBe('armed'); r.toggle(); r.toBeat(9); expect(r.state()).toBe('empty');
    r.toggle(); r.toBeat(12.1); expect(r.state()).toBe('recording');
    r.toBeat(16.3); expect(r.state()).toBe('playing');
    r.toggle(); r.toggle(); r.toBeat(17); expect(r.state()).toBe('playing');
    r.toggle(); r.block(); expect(r.state()).toBe('playing'); r.toBeat(17.27); expect(r.state()).toBe('muted');
    r.toggle(); r.toggle(); r.toggle(); r.toBeat(17.6); expect(r.state()).toBe('playing');
    r.toggle(); r.toBeat(18); r.toggle(); r.toBeat(18.3); expect(r.state()).toBe('playing');
    expect(rms(r.out, 0, r.out.length)).toBeGreaterThan(0.01);
    r.to(r.frame + 9600);
    expect(r.allocated - r.freed).toBe(1);
  });
  it('mutes and unmutes exactly on the 16th without clicks and stays in phase', () => {
    const r = new Rig(); r.input = sine(150); r.start(120); r.block(); r.toggle(); r.toBeat(8.1);
    r.toggle(); const m = 8.25 * 24000; r.toBeat(9.05); r.toggle(); const u = 9.25 * 24000; r.toBeat(12);
    expect(Math.abs(r.out[m - 400])).toBeGreaterThan(0); expect(rms(r.out, m, u - r.core.sizes.fade)).toBe(0);
    expect(r.out[u]).toBeCloseTo(sine(150)(u - 96000), 3);
    expect(maxStep(r.out, 0, r.out.length)).toBeLessThan(0.5 * 2 * Math.PI * 150 / SR * 1.2 + 0.003);
  });
  it('finishes early at the next bar and rounds the length to 1/2/4/8', () => {
    for (const [played, bars] of [[1, 1], [2, 2], [3, 4], [5, 8], [6, 8], [7, 8]]) {
      const r = new Rig(); r.input = noise; r.start(200); r.block(); r.toggle(0, 8);
      r.toBeat(4 + played * 4 - 2); r.toggle(); r.toggle(); r.block();
      expect(r.state()).toBe('recording');
      r.toBeat(4 + played * 4 + 0.1); expect(r.state()).toBe('playing'); expect(r.status[2]).toBe(bars);
      r.toBeat(4 + bars * 8 + 1);
      const bar = barOf(200), src = (b: number) => (b < played ? b : b - bars / 2), fade = r.core.sizes.fade;
      for (let b = played; b < bars * 2; b++) {
        const s = Math.round(bar * (1 + b));
        for (let i = 5; i < bar - 2 * fade; i += 991) expect(r.out[s + i], `${played} bar ${b} +${i}`).toBeCloseTo(noise(Math.round(bar * (1 + src(b % bars))) + i), 6);
      }
    }
  });
  it('clears with undo, in any state', () => {
    const r = rig(); r.toggle(); r.toBeat(9);
    r.send({ t: 'clear', i: 0 }); r.block(); expect(r.state()).toBe('empty');
    const s = r.frame + 1200; r.to(s + 5000); expect(rms(r.out, s, s + 5000)).toBe(0);
    r.send({ t: 'undo', i: 0 }); r.toBeat(13); expect(r.state()).toBe('playing');
    for (let i = 0; i < 9000; i += 77) expect(r.out[96000 * 3 + i]).toBeCloseTo(noise(96000 + i), 6);
    r.send({ t: 'undo', i: 0 }); r.block(); expect(r.state()).toBe('playing');
    // a new take replaces what could be undone
    r.send({ t: 'clear', i: 0 }); r.toggle(); r.block(); expect(r.state()).toBe('armed');
    r.send({ t: 'clear', i: 0 }); r.block(); expect(r.state()).toBe('empty');
    r.send({ t: 'undo', i: 0 }); r.block(); expect(r.state()).toBe('playing');
    r.send({ t: 'clear', i: 0 }); r.toggle(); r.toBeat(18); expect(r.state()).toBe('recording');
    r.send({ t: 'clear', i: 0 }); r.block(); expect(r.state()).toBe('empty');
    r.send({ t: 'undo', i: 0 }); r.block(); expect(r.state()).toBe('empty');
    r.to(r.frame + 20000); expect(r.allocated - r.freed).toBe(0);
  });
  it('stopping the clock cancels takes', () => {
    const r = rig(); r.toggle(0); r.toBeat(5); r.toggle(1); r.send({ t: 'stop' }); r.to(r.frame + 9600);
    expect(r.state(0)).toBe('empty'); expect(r.state(1)).toBe('empty');
    expect(r.allocated - r.freed).toBe(0);
    const n = r.messages; r.to(r.frame + 48000); expect(r.messages - n).toBeLessThan(3);
  });
  it('survives random commands', () => {
    let seed = 7; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let run = 0; run < 6; run++) {
      const r = new Rig(); r.input = f => 0.3 * noise(f); r.start(160); let running = true, peak = 0;
      for (let k = 0; k < 500; k++) {
        const i = Math.floor(rnd() * 6), x = rnd();
        if (x < 0.35) r.toggle(i, [1, 2, 4][Math.floor(rnd() * 3)]);
        else if (x < 0.55) r.overdub(i, 4); else if (x < 0.63) r.send({ t: 'clear', i }); else if (x < 0.75) r.send({ t: 'undo', i });
        else if (x < 0.9) { if (running) r.tempo(60 + rnd() * 140); } else if (x < 0.92) r.send({ t: 'latency', frames: rnd() * 9600 });
        else if (x < 0.93) { if (running) r.send({ t: 'stop' }); else r.start(160, 2000); running = !running; }
        r.record = k % 10 === 0; r.out = [];
        r.to(r.frame + rnd() * 30000);
        expect(finite(r.out)).toBe(true);
        for (const v of r.out) peak = Math.max(peak, Math.abs(v));
      }
      expect(peak).toBeLessThan(40);
      if (!running) r.start(120);
      for (let i = 0; i < 6; i++) for (let k = 0; k < 6; k++) r.send({ t: 'clear', i });
      r.to(r.frame + SR);
      // what is left is at most what undo can bring back
      expect(r.allocated - r.freed).toBeLessThanOrEqual(6 * 3);
      for (let i = 0; i < 6; i++) expect(r.state(i)).toBe('empty');
    }
  }, 60000);
});

describe('overdub', () => {
  it('adds a layer sample-exactly over several passes, and undo removes the whole overdub', () => {
    const r = new Rig(), A = (f: number) => noise(f), layer = (f: number) => 0.3 * noise(f + 5e6);
    r.input = f => (f < 200000 ? A(f) : layer(f));
    r.start(120); r.block(); r.toggle(); r.toBeat(9.1); r.overdub();
    r.toBeat(9.24); expect(r.state()).toBe('playing'); r.toBeat(9.3); expect(r.state()).toBe('overdub');
    r.toBeat(9.25 + 9); r.overdub(); r.toBeat(9.25 + 9.4); expect(r.state()).toBe('playing');
    const on = 9.25 * 24000, off = 18.5 * 24000, L = 96000;
    r.toBeat(9.25 + 12 + 8.1);
    // one full pass later: base + layer from passes 1, 2 and the part of pass 3 before the gate closed
    const base = (f: number) => A(L + ((f - L) % L));
    for (let f = on + 3 * L + 50; f < on + 4 * L - 400; f += 211) {
      const p = f - on - 3 * L; // position inside a pass
      let want = base(f) + layer(on + p) + layer(on + L + p);
      if (on + 2 * L + p < off) want += layer(on + 2 * L + p);
      if (Math.abs(on + 2 * L + p - off) < 400 || f % L > L - 400) continue;
      expect(r.out[f], `+${p}`).toBeCloseTo(want, 5);
    }
    r.send({ t: 'undo', i: 0 }); r.to(r.frame + 1500); const s = r.frame; r.to(s + 2 * L);
    for (let f = s; f < s + L; f += 211) if ((f % L) < L - 400) expect(r.out[f]).toBeCloseTo(base(f), 6);
    r.to(r.frame + 9600);
    expect(r.allocated - r.freed).toBe(1);
  });
  it('can be undone and cleared while it runs, and reopened while the last pass is completing', () => {
    const r = new Rig(); r.input = f => (f < 200000 ? noise(f) : 0.25 * noise(f));
    r.start(120); r.block(); r.toggle(); r.toBeat(9); r.overdub(); r.toBeat(11); r.send({ t: 'undo', i: 0 }); r.block();
    expect(r.state()).toBe('playing');
    r.toBeat(20); for (let i = 0; i < 90000; i += 501) expect(r.out[96000 * 4 + i]).toBeCloseTo(noise(96000 + i), 6);
    r.overdub(); r.toBeat(21); r.overdub(); r.toBeat(22); expect(r.state()).toBe('playing'); r.overdub(); r.toBeat(22.6); expect(r.state()).toBe('overdub');
    r.toBeat(30); r.send({ t: 'undo', i: 0 }); r.toBeat(32); expect(r.state()).toBe('playing');
    r.toBeat(36.1); for (let i = 0; i < 90000; i += 501) expect(r.out[96000 * 8 + i]).toBeCloseTo(noise(96000 + i), 6);
    r.overdub(); r.toBeat(38); r.send({ t: 'clear', i: 0 }); r.to(r.frame + 9600); expect(r.state()).toBe('empty');
    r.send({ t: 'undo', i: 0 }); r.block(); expect(r.state()).toBe('playing');
    r.to(r.frame + 9600); expect(r.allocated - r.freed).toBe(1);
  });
  it('follows straight on from a recording, and unmutes a muted track', () => {
    const r = new Rig(); r.input = noise; r.start(120); r.block(); r.toggle(); r.toBeat(6); r.overdub(); r.toBeat(12.5);
    expect(r.states[0]).toEqual(['empty', 'armed', 'recording', 'playing', 'overdub'].filter(s => s !== 'playing'));
    r.toggle(); r.toBeat(12.9); expect(r.state()).toBe('playing');
    r.toBeat(20); r.toggle(); r.toBeat(20.5); expect(r.state()).toBe('muted'); r.overdub(); r.toBeat(21); expect(r.state()).toBe('overdub');
    for (let i = 1; i < 90000; i += 501) expect(r.out[96000 * 3 + i]).toBeCloseTo(noise(96000 + i) + noise(96000 * 2 + i), 5);
  });
  it('is seamless with a sustained sound, with latency compensation, and at another tempo', () => {
    for (const [lat, bpm] of [[0, 120], [4000, 120], [0, 96], [3000, 150]]) {
      const r = new Rig(); r.send({ t: 'latency', frames: lat }); let hz = 240;
      r.input = f => 0.25 * Math.sin(2 * Math.PI * hz * f / SR); r.start(120); r.block(); r.toggle(); r.toBeat(9);
      if (bpm !== 120) { r.tempo(bpm); r.toBeat(12); }
      hz = 180; r.overdub(); const b = Math.floor(r.beatAt()); r.toBeat(b + 6); r.overdub(); r.toBeat(b + 24);
      expect(maxStep(r.out, 0, r.out.length), `${lat} ${bpm}`).toBeLessThan(3 * 0.25 * 2 * Math.PI * 240 / SR * 1.4);
      const n = r.out.length, bar = barOf(bpm); // the second half of the pass got only one layer
      expect(tone(r.out, n - bar, n, 240, SR)).toBeGreaterThan(0.15); expect(tone(r.out, n - bar, n, 180, SR)).toBeGreaterThan(0.2);
    }
  });
});

describe('tempo changes', () => {
  it('keeps every hit on the grid for many bars after the tempo moves', () => {
    for (const bpm of [60, 88, 112, 132, 180]) {
      const r = recorded(120, 2, clicks(12000));
      r.tempo(bpm); const from = r.frame + 24000; r.toBeat(12 + 40);
      const step = SR * 60 / bpm / 2, hits = onsets(r.out, from, Math.min(9000, step * 0.6));
      const span = r.out.length - from;
      expect(Math.abs(hits.length - span / step), `count at ${bpm}`).toBeLessThan(2.5);
      let worst = 0;
      // Beat position of each hit must be a multiple of half a beat.
      for (const h of hits) { const b = r.beatAt(h) * 2; worst = Math.max(worst, Math.abs(b - Math.round(b)) * step); }
      expect(worst, `error in samples at ${bpm}`).toBeLessThan(60);
      expect(finite(r.out)).toBe(true);
    }
  });
  it('keeps pitch and level, without clicks', () => {
    for (const bpm of [75, 110, 140]) for (const hz of [82.4, 330]) {
      const r = recorded(120, 1, sine(hz)); r.tempo(bpm); const s = r.frame + 6000; r.toBeat(40);
      const n = 48000 * 2, on = tone(r.out, s, s + n, hz, SR);
      const lvl = rms(r.out, s, s + n);
      expect(lvl, `${bpm} ${hz} level`).toBeGreaterThan(0.3); expect(lvl).toBeLessThan(0.4);
      const shifted = Math.max(tone(r.out, s, s + n, hz * bpm / 120, SR), 0);
      expect(on, `${bpm} ${hz}`).toBeGreaterThan(shifted * 3);
      expect(maxStep(r.out, s, r.out.length), `${bpm} ${hz}`).toBeLessThan(0.5 * 2 * Math.PI * hz / SR * 1.5 + 0.004);
    }
  });
  it('is bit-exact and in phase again when the original tempo returns', () => {
    const r = recorded(120, 1, noise); r.tempo(140); r.toBeat(20); r.tempo(120); r.toBeat(22); const b0 = Math.ceil(r.beatAt() / 4) * 4;
    const f0 = r.frame + Math.round((b0 - r.beatAt()) * 24000); r.toBeat(b0 + 4);
    for (let i = 5; i < 90000; i += 101) expect(r.out[f0 + i]).toBeCloseTo(noise(96000 + i), 6);
  });
  it('stays in sync when the tempo is swept continuously, also while recording', () => {
    const r = new Rig(); let bpm = 100;
    // input clicks on every beat of the moving grid
    let next = 0, at = -1e9;
    r.input = f => { if (r.beatAt(f) >= next) { next = Math.floor(r.beatAt(f)) + 1; at = f; } const k = f - at; return f < stopAt && k < 400 ? Math.exp(-k / 60) * Math.cos(k * 0.6) * 0.9 : 0; };
    let stopAt = Infinity;
    r.start(bpm); r.block(); r.toggle(0, 2);
    for (let i = 0; i < 700; i++) { r.to(r.frame + 800); bpm = 100 + 30 * Math.sin(i / 60); r.tempo(bpm, 128); if (r.state() === 'playing' && stopAt === Infinity) stopAt = r.frame; }
    expect(r.state()).toBe('playing');
    const from = r.frame; r.tempo(bpm = 118); r.toBeat(Math.ceil(r.beatAt()) + 24);
    const hits = onsets(r.out, from + 3000);
    expect(hits.length).toBeGreaterThan(20);
    for (const h of hits) { const b = r.beatAt(h); expect(Math.abs(b - Math.round(b)) * SR * 60 / bpm).toBeLessThan(150); }
  });
});

describe('reporting', () => {
  it('delivers states, peaks and levels', () => {
    const r = new Rig(); r.input = f => (r.beatAt(f) % 4 < 2 ? 0.8 * Math.sin(f * 0.05) : 0); r.start(120); r.block(); r.toggle(); r.toBeat(9);
    expect(r.status[1]).toBe(3); expect(r.status[2]).toBe(1); expect(r.status[3]).toBe(4); expect(r.status[4]).toBeGreaterThan(0.7);
    const p = r.peaks[0];
    for (let i = 0; i < 31; i++) expect(p[i]).toBeGreaterThan(0.7);
    for (let i = 33; i < 64; i++) expect(p[i]).toBeLessThan(0.01);
    r.input = () => 0; r.overdub(); r.toBeat(20); for (let i = 0; i < 31; i++) expect(r.peaks[0][i]).toBeGreaterThan(0.7);
    r.send({ t: 'volume', i: 0, v: 0 }); r.to(r.frame + 48000); expect(r.status[4]).toBeLessThan(0.05);
  });
});

describe('cost', () => {
  it('six stretched stereo loops use a small part of real time, and memory does not grow', () => {
    const r = new Rig(); r.start(120); r.block();
    r.input = f => 0.3 * noise(f) + 0.3 * Math.sin(f * 0.013) + clicks(6000)(f) * 0.4;
    for (let i = 0; i < 6; i++) r.toggle(i, 1);
    r.toBeat(9); r.record = false; r.input = () => 0; r.tempo(97); r.toBeat(12);
    const blocks = 48000 * 20 / 128, m0 = r.messages, a0 = r.allocated - r.freed; let worst = 0;
    const t0 = performance.now();
    for (let i = 0; i < blocks; i++) { const t = performance.now(); r.block(); worst = Math.max(worst, performance.now() - t); }
    const share = (performance.now() - t0) / 20000;
    console.info(`rhythm: 6 stretched loops = ${(share * 100).toFixed(2)} % of real time, worst block ${worst.toFixed(2)} ms of 2.67`);
    expect(share).toBeLessThan(0.3);
    expect(r.allocated - r.freed).toBe(a0);
    // one status and at most one waveform per 1024 frames
    expect(r.messages - m0).toBeLessThan(48000 * 20 / 1024 * 2 + 10);
  }, 60000);
});
