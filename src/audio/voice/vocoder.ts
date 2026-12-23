import { clampN, Rand, smoothK } from '../engine/dsp/common';
import { midiToHz } from '../../core/scales';
import { Butterworth } from './condition';
import { NoteSlots } from './slots';

export const BANDS = 26;
const LOW = 110, HIGH = 9500, SAWS = 2, NOTES = 6;
/** Brings the vocoded voice to the loudness of the plain one. */
const MAKEUP = 2.2;
/** Slightly out of tune with each other, for width and movement. */
const DETUNE = [-0.045, 0.045];

/** Channel vocoder with its own carrier: a chord of saws that turns to noise in consonants. */
export class Vocoder {
  readonly notes = new NoteSlots(NOTES);
  // Per band: coefficients of a constant-peak band-pass used twice in a row on the voice (m) and on the carrier (c).
  private readonly b0 = new Float64Array(BANDS); private readonly a1 = new Float64Array(BANDS); private readonly a2 = new Float64Array(BANDS);
  private readonly z = new Float64Array(BANDS * 8);
  private readonly up = new Float64Array(BANDS); private readonly down = new Float64Array(BANDS);
  private readonly env = new Float64Array(BANDS * 2); private readonly car = new Float64Array(BANDS).fill(1);
  private readonly floor = new Float64Array(BANDS); private readonly panL = new Float32Array(BANDS); private readonly panR = new Float32Array(BANDS);
  private readonly phase = new Float64Array(NOTES * SAWS).map((_, i) => (i * 0.618) % 1);
  private readonly carrier = new Float32Array(128); private readonly rand = new Rand(3);
  private readonly carUp: number; private readonly carDown: number;
  private readonly air: Butterworth; private readonly hiss = new Float32Array(128);
  private noise = 1;

  constructor(private readonly sr: number) {
    const spread = (HIGH / LOW) ** (1 / (BANDS - 1)), q = 0.8 / (Math.sqrt(spread) - 1 / Math.sqrt(spread));
    for (let b = 0; b < BANDS; b++) {
      const hz = LOW * spread ** b, w = (2 * Math.PI * hz) / sr, alpha = Math.sin(w) / (2 * q);
      this.b0[b] = alpha / (1 + alpha); this.a1[b] = (-2 * Math.cos(w)) / (1 + alpha); this.a2[b] = (1 - alpha) / (1 + alpha);
      const tau = clampN(1.4 / hz, 0.0025, 0.008);
      this.up[b] = smoothK(tau, sr); this.down[b] = smoothK(tau * 2.5, sr);
      this.floor[b] = 0.012 * Math.sqrt(1000 / hz);
      const pan = b < 5 ? 0 : (b & 1 ? 0.3 : -0.3);
      this.panL[b] = Math.sqrt(1 - pan); this.panR[b] = Math.sqrt(1 + pan);
    }
    this.air = new Butterworth('high', 9500, sr, 1);
    this.carUp = smoothK(0.003, sr); this.carDown = smoothK(0.06, sr);
  }

  reset() { this.z.fill(0); this.env.fill(0); this.car.fill(1); this.air.reset(); }

  /** Adds the vocoded `voice` to l/r with a gain going from g0 to g1. `unvoiced` 0..1 makes the carrier noisy. */
  process(voice: Float32Array, l: Float32Array, r: Float32Array, n: number, unvoiced: number, g0: number, g1: number) {
    this.makeCarrier(n, unvoiced);
    // Above the bands the voice itself passes: the sharpness of S and T, which carries no pitch.
    const { hiss } = this; for (let i = 0; i < n; i++) hiss[i] = voice[i];
    this.air.process(hiss, n);
    for (let i = 0; i < n; i++) { const s = hiss[i] * (g0 + ((g1 - g0) * i) / n); l[i] += s; r[i] += s; }
    const { z, env, car, carrier } = this, { carUp, carDown } = this;
    for (let b = 0; b < BANDS; b++) {
      const b0 = this.b0[b], a1 = this.a1[b], a2 = this.a2[b], up = this.up[b], down = this.down[b], floor = this.floor[b];
      const pl = this.panL[b], pr = this.panR[b], o = b * 8;
      let m1 = z[o], m2 = z[o + 1], m3 = z[o + 2], m4 = z[o + 3], c1 = z[o + 4], c2 = z[o + 5], c3 = z[o + 6], c4 = z[o + 7];
      let e1 = env[2 * b], e2 = env[2 * b + 1], ce = car[b];
      for (let i = 0; i < n; i++) {
        let x = b0 * voice[i]; let y = x + m1; m1 = m2 - a1 * y; m2 = -x - a2 * y;
        x = b0 * y; y = x + m3; m3 = m4 - a1 * y; m4 = -x - a2 * y;
        const a = y < 0 ? -y : y; e1 += (a - e1) * (a > e1 ? up : down); e2 += (e1 - e2) * up;
        x = b0 * carrier[i]; let c = x + c1; c1 = c2 - a1 * c; c2 = -x - a2 * c;
        x = b0 * c; c = x + c3; c3 = c4 - a1 * c; c4 = -x - a2 * c;
        const d = c < 0 ? -c : c; ce += (d - ce) * (d > ce ? carUp : carDown);
        const s = (MAKEUP * c * e2 * (g0 + ((g1 - g0) * i) / n)) / (ce > floor ? ce : floor);
        l[i] += s * pl; r[i] += s * pr;
      }
      z[o] = m1; z[o + 1] = m2; z[o + 2] = m3; z[o + 3] = m4; z[o + 4] = c1; z[o + 5] = c2; z[o + 6] = c3; z[o + 7] = c4;
      env[2 * b] = e1; env[2 * b + 1] = e2; car[b] = ce;
    }
  }

  private makeCarrier(n: number, unvoiced: number) {
    const { carrier, phase, notes } = this; carrier.fill(0, 0, n);
    notes.step(n / this.sr, 0.025, 0.025);
    for (let s = 0; s < NOTES; s++) {
      const g = notes.gain[s]; if (g === 0) continue;
      for (let u = 0; u < SAWS; u++) {
        const dt = midiToHz(notes.note[s] + DETUNE[u]) / this.sr; let p = phase[s * SAWS + u];
        for (let i = 0; i < n; i++) {
          p += dt; if (p >= 1) p -= 1;
          let v = 2 * p - 1; // band-limited step at the jump
          if (p < dt) { const t = p / dt; v -= t + t - t * t - 1; } else if (p > 1 - dt) { const t = (p - 1) / dt; v -= t * t + t + t + 1; }
          carrier[i] += v * g;
        }
        phase[s * SAWS + u] = p;
      }
    }
    const from = this.noise, to = (this.noise += (0.05 + 0.95 * unvoiced - from) * smoothK(0.006, this.sr, n));
    for (let i = 0; i < n; i++) { const m = from + ((to - from) * i) / n; carrier[i] = carrier[i] * (1 - m) + this.rand.bi() * m; }
  }
}
