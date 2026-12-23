import type { DrumName } from '../../core/types';

/** Offline synthesis of the drum kit. Pure functions of (sample rate, variation), so results are deterministic. */
export type Sound = [Float32Array] | [Float32Array, Float32Array];
export const VARIATIONS = 3;
const TAU = Math.PI * 2;

function noise(seed: number): () => number {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 2147483648 - 1; };
}
/** Trapezoidal state-variable filter; returns [low, band, high] through the fields. */
class Svf {
  private a = 0; private b = 0; private g: number; private k: number; private h: number;
  lp = 0; bp = 0; hp = 0;
  constructor(sr: number, hz: number, q = 0.707) {
    this.g = Math.tan(Math.PI * Math.min(hz / sr, 0.49)); this.k = 1 / q; this.h = 1 / (1 + this.g * (this.g + this.k));
  }
  run(x: number): this {
    const v3 = x - this.b, v1 = this.h * (this.a + this.g * v3), v2 = this.b + this.g * v1;
    this.a = 2 * v1 - this.a; this.b = 2 * v2 - this.b;
    this.lp = v2; this.bp = v1 * this.k; this.hp = x - this.k * v1 - v2;
    return this;
  }
}
const decay = (t: number, tau: number) => Math.exp(-t / tau);

/** Removes DC, fades the end to exactly zero and scales the peak. */
function finish(ch: Float32Array[], sr: number, peak: number): Sound {
  const n = ch[0].length, tail = Math.min(n, Math.round(sr * 0.02));
  let max = 0;
  for (const c of ch) {
    let x1 = 0, y1 = 0;
    for (let i = 0; i < n; i++) { const x = c[i], y = x - x1 + (1 - 50 / sr) * y1; x1 = x; y1 = y; c[i] = i >= n - tail ? y * (n - 1 - i) / tail : y; }
    for (let i = 0; i < n; i++) max = Math.max(max, Math.abs(c[i]));
  }
  for (const c of ch) for (let i = 0; i < n; i++) c[i] *= peak / max;
  return ch as Sound;
}

function kick(sr: number, v: number): Sound {
  const n = Math.round(sr * 0.52), o = new Float32Array(n), rnd = noise(11 + v), hp = new Svf(sr, 2200);
  const base = 47 + v * 0.6;
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    // Two-stage sweep: the fast one is the knock, the slow one the "boom" settling on the fundamental.
    ph += (base + 95 * decay(t, 0.024) + 330 * decay(t, 0.0045)) / sr;
    const env = decay(Math.max(0, t - 0.03), 0.125), body = Math.tanh(1.7 * Math.sin(TAU * ph) * env);
    const click = hp.run(rnd()).hp * 0.55 * decay(t, 0.0022) + Math.sin(TAU * 3100 * t) * 0.16 * decay(t, 0.0016);
    o[i] = body + click;
  }
  return finish([o], sr, 0.98);
}
function snare(sr: number, v: number): Sound {
  const n = Math.round(sr * 0.32), l = new Float32Array(n), r = new Float32Array(n), a = noise(21 + v), b = noise(31 + v);
  const hl = new Svf(sr, 1500), hr = new Svf(sr, 1500), bl = new Svf(sr, 5200 + v * 180, 1.1), br = new Svf(sr, 5000 + v * 180, 1.1), snap = new Svf(sr, 2600, 0.9);
  let p1 = 0, p2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr, bend = 1 + 0.55 * decay(t, 0.011);
    p1 += (183 + v) * bend / sr; p2 += (331 + v * 2) * bend / sr;
    const body = Math.sin(TAU * p1) * decay(t, 0.055) * 0.8 + Math.sin(TAU * p2) * decay(t, 0.034) * 0.45;
    const x = a(), y = b(), m = (x + y) * 0.5, crack = snap.run(m).bp * 1.5 * decay(t, 0.006);
    const wire = 0.75 * decay(t, 0.07) + 0.3 * decay(t, 0.13);
    const nl = hl.run(x * 0.6 + m * 0.5), wl = nl.hp * 0.45 + bl.run(nl.hp).bp * 0.6;
    const nr = hr.run(y * 0.6 + m * 0.5), wr = nr.hp * 0.45 + br.run(nr.hp).bp * 0.6;
    l[i] = Math.tanh(1.5 * (body + crack + wl * wire)); r[i] = Math.tanh(1.5 * (body + crack + wr * wire));
  }
  return finish([l, r], sr, 0.9);
}
/** Six detuned square oscillators, the classic drum-machine cymbal source. */
const METAL = [205.3, 304.4, 369.6, 522.7, 540, 800];
function metal(sr: number, scale: number, offset: number): () => number {
  const ph = METAL.map((_, i) => (i * 0.37 + offset * 0.13) % 1);
  return () => {
    let s = 0;
    for (let i = 0; i < 6; i++) {
      const d = METAL[i] * scale / sr;
      let p = ph[i] + d; if (p >= 1) p -= 1;
      ph[i] = p;
      // PolyBLEP keeps the edges from aliasing into a harsh whistle.
      let q = p < 0.5 ? 1 : -1;
      const blep = (u: number) => (u < d ? (u /= d, u + u - u * u - 1) : u > 1 - d ? (u = (u - 1) / d, u * u + u + u + 1) : 0);
      q += blep(p) - blep((p + 0.5) % 1);
      s += q;
    }
    return s / 6;
  };
}
function hat(sr: number, v: number, open: boolean): Sound {
  const n = Math.round(sr * (open ? 0.55 : 0.12)), l = new Float32Array(n), r = new Float32Array(n);
  const ml = metal(sr, 4.05 + v * 0.05, v), mr = metal(sr, 4.13 + v * 0.05, v + 3), a = noise(41 + v), b = noise(47 + v);
  const hl = new Svf(sr, 7000, 1), hr = new Svf(sr, 7000, 1), gl = new Svf(sr, 9500), gr = new Svf(sr, 9500);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const env = open ? 0.35 * decay(t, 0.03) + 0.75 * decay(t, 0.16) : 0.4 * decay(t, 0.006) + 0.8 * decay(t, 0.024 + v * 0.002);
    l[i] = gl.run(hl.run(ml() * 0.95 + a() * 0.4).hp).lp * env;
    r[i] = gr.run(hr.run(mr() * 0.95 + b() * 0.4).hp).lp * env;
  }
  return finish([l, r], sr, 0.8);
}
function clap(sr: number, v: number): Sound {
  const n = Math.round(sr * 0.38), l = new Float32Array(n), r = new Float32Array(n), a = noise(51 + v), b = noise(57 + v);
  const fl = new Svf(sr, 1150, 1.5), fr = new Svf(sr, 1230, 1.5), hl = new Svf(sr, 550), hr = new Svf(sr, 550), al = new Svf(sr, 2900, 0.8), ar = new Svf(sr, 2900, 0.8);
  // Several hands that do not quite land together, then the room.
  const hits = [0, 0.0105 + v * 0.0007, 0.0205 - v * 0.0006, 0.0315 + v * 0.0005];
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let env = 0;
    for (let h = 0; h < 4; h++) { const u = t - hits[h]; if (u >= 0) env = Math.max(env, (h === 3 ? 1 : 0.8) * Math.min(1, u * 4000) * decay(u, h === 3 ? 0.028 : 0.0038)); }
    env += t > hits[3] ? 0.22 * decay(t - hits[3], 0.085) : 0;
    const x = a(), y = b(), m = (x + y) * 0.4;
    const xl = x * 0.7 + m, xr = y * 0.7 + m;
    l[i] = Math.tanh(1.8 * hl.run(fl.run(xl).bp * 1.5 + al.run(xl).bp * 0.4).hp * env);
    r[i] = Math.tanh(1.8 * hr.run(fr.run(xr).bp * 1.5 + ar.run(xr).bp * 0.4).hp * env);
  }
  return finish([l, r], sr, 0.85);
}
function tom(sr: number, v: number): Sound {
  const n = Math.round(sr * 0.5), o = new Float32Array(n), rnd = noise(61 + v), lp = new Svf(sr, 3500);
  let p1 = 0, p2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr, f = 98 + v * 1.5 + 85 * decay(t, 0.03);
    p1 += f / sr; p2 += f * 1.52 / sr;
    o[i] = Math.tanh(1.5 * (Math.sin(TAU * p1) * decay(t, 0.13) + 0.32 * Math.sin(TAU * p2) * decay(t, 0.05))) + lp.run(rnd()).lp * 0.5 * decay(t, 0.007);
  }
  return finish([o], sr, 0.92);
}
function rim(sr: number, v: number): Sound {
  const n = Math.round(sr * 0.1), o = new Float32Array(n), rnd = noise(71 + v), hp = new Svf(sr, 3000);
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    o[i] = Math.tanh(2 * (Math.sin(TAU * (1690 + v * 12) * t) * 0.75 * decay(t, 0.0095) + Math.sin(TAU * (815 + v * 6) * t) * 0.6 * decay(t, 0.013) + hp.run(rnd()).hp * 0.5 * decay(t, 0.0018)));
  }
  return finish([o], sr, 0.85);
}
function crash(sr: number, v: number): Sound {
  const n = Math.round(sr * 1.9), l = new Float32Array(n), r = new Float32Array(n), a = noise(81 + v), b = noise(87 + v);
  const ml = metal(sr, 2.35 + v * 0.03, v), mr = metal(sr, 2.51 + v * 0.03, v + 5), nl = metal(sr, 5.3, v + 1), nr = metal(sr, 5.47, v + 7);
  const hl = new Svf(sr, 3200, 0.8), hr = new Svf(sr, 3200, 0.8), tl = new Svf(sr, 7500, 0.7), tr = new Svf(sr, 7500, 0.7), gl = new Svf(sr, 8500), gr = new Svf(sr, 8500);
  for (let i = 0; i < n; i++) {
    const t = i / sr, env = 0.55 * decay(t, 0.05) + 0.7 * decay(t, 0.42), air = 0.55 * decay(t, 0.22) + 0.35 * decay(t, 0.03);
    const x = a(), y = b();
    l[i] = gl.run(Math.tanh(hl.run(ml() * 0.8 + nl() * 0.4 + x * 0.45).hp * env + tl.run(x).hp * air * 0.5)).lp;
    r[i] = gr.run(Math.tanh(hr.run(mr() * 0.8 + nr() * 0.4 + y * 0.45).hp * env + tr.run(y).hp * air * 0.5)).lp;
  }
  return finish([l, r], sr, 0.8);
}

export function renderVoice(name: DrumName, variation: number, sr: number): Sound {
  switch (name) {
    case 'kick': return kick(sr, variation);
    case 'snare': return snare(sr, variation);
    case 'hat': return hat(sr, variation, false);
    case 'openHat': return hat(sr, variation, true);
    case 'clap': return clap(sr, variation);
    case 'tom': return tom(sr, variation);
    case 'rim': return rim(sr, variation);
    case 'crash': return crash(sr, variation);
  }
}
