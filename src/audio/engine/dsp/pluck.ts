import { Rand, Smooth, Svf, TAU, clampN, smoothK, softClip } from './common';

export const PLUCK_VOICES = 16;
/** Slots beyond the polyphony: a stolen string fades out here while its successor already sounds. */
const SPARE = 4;
const BLOCK = 64;
const LOW = 20, HIGH = 3500;

/** First-order damping coefficient whose gain at cos(w) = `cw` is `r` times its gain at DC. */
export function dampingFor(r: number, cw: number): number {
  const q = r * r;
  if (q > 0.999999) return 0;
  const b = 1 - q * cw, c = 1 - q;
  return Math.min(0.995, (b - Math.sqrt(Math.max(0, b * b - c * c))) / c);
}
/** Phase delay in samples of the damping filter (1-a)/(1-a/z) and of the allpass (c+1/z)/(1+c/z). */
const lpDelay = (a: number, w: number) => Math.atan2(a * Math.sin(w), 1 - a * Math.cos(w)) / w;
const apDelay = (c: number, w: number) => 1 - (2 * Math.atan2(c * Math.sin(w), 1 + c * Math.cos(w))) / w;

/** One polarisation of the string: delay line, damping, two dispersion allpasses. */
class StringLoop {
  private line: Float32Array; private mask: number; private w = 0;
  private lp = 0; private z1 = 0; private z2 = 0;
  private delay = 100; private gain = 0; private damp = 0;
  private toDelay = 100; private toGain = 0; private toDamp = 0;

  constructor(private sr: number) {
    let size = 64; while (size < sr / LOW + 16) size *= 2;
    this.line = new Float32Array(size); this.mask = size - 1;
  }
  reset() { this.line.fill(0); this.lp = this.z1 = this.z2 = 0; }

  /** Tunes the loop so that delay line + filters together last exactly one period. */
  tune(f: number, low: number, high: number, c: number, snap: boolean) {
    const { sr } = this, w0 = (TAU * f) / sr;
    // Decay times per band become gains per round trip.
    const ref = Math.min(0.42 * sr, Math.max(4000, 3 * f)), loss = (t: number) => 10 ** (-3 / (f * t));
    const a = dampingFor(loss(high) / loss(low), Math.cos((TAU * ref) / sr));
    const atF0 = (1 - a) / Math.sqrt(1 - 2 * a * Math.cos(w0) + a * a);
    this.toDamp = a; this.toGain = Math.min(0.99995, loss(low) / atF0);
    this.toDelay = Math.max(4, sr / f - lpDelay(a, w0) - 2 * apDelay(c, w0));
    if (snap) { this.delay = this.toDelay; this.gain = this.toGain; this.damp = a; }
  }

  /** Adds `level` x string to out; `exc` is fed in from index `at`. */
  run(exc: Float32Array, at: number, len: number, c: number, out: Float64Array, level: number, n: number) {
    const { line, mask } = this, kr = 1 / n;
    let { w, lp, z1, z2, delay, gain, damp } = this;
    const dD = (this.toDelay - delay) * kr, dG = (this.toGain - gain) * kr, dA = (this.toDamp - damp) * kr;
    const moving = Math.abs(dD) > 1e-9;
    let back = 0, h0 = 0, h1 = 0, h2 = 0, h3 = 0, h4 = 0, h5 = 0;
    for (let i = 0; i < n; i++) {
      gain += dG; damp += dA; delay += dD;
      if (moving || i === 0) { // 5th-order Lagrange interpolation between six samples
        back = Math.ceil(delay);
        const t = back - delay, a = t + 2, b = t + 1, d = t - 1, e = t - 2, g = t - 3;
        const ab = a * b, eg = e * g, abt = ab * t, deg = d * eg;
        h0 = (b * t * deg) / -120; h1 = (a * t * deg) / 24; h2 = (ab * deg) / -12;
        h3 = (abt * eg) / 12; h4 = (abt * d * g) / -24; h5 = (abt * d * e) / 120;
      }
      const j = w - back;
      const y = line[(j - 2) & mask] * h0 + line[(j - 1) & mask] * h1 + line[j & mask] * h2
        + line[(j + 1) & mask] * h3 + line[(j + 2) & mask] * h4 + line[(j + 3) & mask] * h5;
      lp = y + (lp - y) * damp;
      const u = c * lp + z1; z1 = lp - c * u;
      const v = c * u + z2; z2 = u - c * v;
      const k = at + i, x = v * gain + (k < len ? exc[k] : 0);
      line[w & mask] = x; w = (w + 1) & mask;
      out[i] += x * level;
    }
    this.w = w; this.lp = lp; this.z1 = z1; this.z2 = z2;
    this.delay = this.toDelay; this.gain = this.toGain; this.damp = this.toDamp;
  }
}

const LEVEL_A = 0.72, LEVEL_B = 0.4;

class PluckVoice {
  id = 0; age = 0; active = false; leaving = false;
  private a: StringLoop; private b: StringLoop;
  private exc: Float32Array; private at = 0; private len = 0;
  private pitch = new Smooth(); private target = 0; private tau = 0.04; private settled = true;
  private low = 1; private high = 1; private disp = 0; private detune = 0;
  private fade = 1; private fadeStep = 0;
  drive = 1; tone = 0;
  panL = 1; panR = 1; panL2 = 1; panR2 = 1;
  readonly outA = new Float64Array(BLOCK); readonly outB = new Float64Array(BLOCK);

  constructor(private sr: number) {
    this.a = new StringLoop(sr); this.b = new StringLoop(sr);
    this.exc = new Float32Array(Math.ceil(sr / LOW) + 8);
  }

  start(id: number, freq: number, velocity: number, position: number, tone: number, pan: number, decay: number, rnd: Rand, scratch: Float32Array) {
    const { sr } = this, f = clampN(freq, LOW, HIGH), v = clampN(velocity, 0, 1), t = clampN(tone, 0, 1), T = clampN(decay, 0.1, 20);
    this.id = id; this.age = 0; this.active = true; this.leaving = false; this.fade = 1; this.fadeStep = 0;
    this.a.reset(); this.b.reset();
    // Vertical motion loses energy into the bridge quickly, horizontal motion sings on: the two-stage decay of a
    // real string. The sum reaches -60 dB after T.
    this.low = T; this.high = T ** 0.6 * (0.24 + 0.56 * t);
    // The two planes are slightly out of tune with each other: slow beating.
    this.detune = Math.min(1.4, 1200 * Math.log2(1 + 0.28 / f)) / 1200 / 2;
    this.disp = this.dispersion(f, 1.5 + 6 * t);
    this.target = Math.log2(f);
    // A hard pluck stretches the string, so it starts a touch sharp.
    this.pitch.snap(this.target + ((1.5 + 5 * t) * v * v) / 1200); this.tau = 0.04; this.settled = false;
    this.tune(2 ** this.pitch.y, true);
    this.excite(f, v, clampN(position, 0, 1), t, rnd, scratch);
    this.tone = t; this.drive = 1 + 2.6 * clampN((t - 0.4) / 0.6, 0, 1) * (0.4 + 0.6 * v);
    const p = clampN(pan, -1, 1) * 0.85, gain = (q: number) => Math.SQRT2 * Math.sin(((clampN(q, -1, 1) + 1) * Math.PI) / 4);
    this.panL = gain(-(p - 0.14)); this.panR = gain(p - 0.14); this.panL2 = gain(-(p + 0.42)); this.panR2 = gain(p + 0.42);
  }

  /** Allpass coefficient that makes the 10th partial `cents` sharp, as string stiffness does. */
  private dispersion(f: number, cents: number): number {
    const { sr } = this, w0 = (TAU * f) / sr, wn = w0 * Math.max(2, Math.min(10, (0.3 * sr) / f)), P = sr / f;
    let lo = -0.93, hi = 0;
    for (let i = 0; i < 14; i++) {
      const c = (lo + hi) / 2, d0 = 2 * apDelay(c, w0), dn = 2 * apDelay(c, wn);
      if (d0 > P * 0.4 || 1200 * Math.log2(P / (P - d0 + dn)) > cents) lo = c; else hi = c;
    }
    return hi;
  }
  private tune(f: number, snap: boolean) {
    const hi = Math.min(this.high, this.low * 0.4);
    this.a.tune(f * 2 ** -this.detune, this.low * 0.55, hi, this.disp, snap);
    this.b.tune(f * 2 ** this.detune, this.low * 1.18, hi * 1.5, this.disp, snap);
  }

  /** One period of the bridge force of a string pulled aside at `position` and let go, plus the scrape of the finger. */
  private excite(f: number, v: number, position: number, t: number, rnd: Rand, tmp: Float32Array) {
    const { sr, exc } = this, P = Math.max(8, Math.round(sr / f));
    const beta = 0.46 - 0.385 * position ** 0.8 + 0.012 * rnd.bi(), edge = Math.max(1, Math.round(beta * P));
    // Softer and rounder plucks have a blunter corner.
    const soft = (650 + 1100 * t) * 2 ** ((2.1 + 0.9 * t) * v) * (f / 220) ** 0.4;
    const k = smoothK(1 / (TAU * clampN(soft, 1.3 * f, 0.3 * sr)), sr);
    let s1 = 0, s2 = 0, power = 0, from = 0;
    for (let i = -P; i < P; i++) { // the first lap settles the filter: the shape closes on itself
      const x = (i < 0 ? i + P : i) < edge ? 1 - beta : -beta;
      s1 += (x - s1) * k; s2 += (s1 - s2) * k;
      if (i >= 0) { if (tmp[i - 1] <= 0 && s2 > 0) from = i; tmp[i] = s2; power += s2 * s2; }
    }
    const burst = Math.min(exc.length, Math.round(0.007 * sr)); this.len = Math.max(P, burst); this.at = 0;
    const amp = 0.2 * (0.12 + 0.88 * v ** 1.35) * clampN((f / 220) ** -0.22, 0.62, 1.35), g = amp / Math.sqrt(power / P);
    // No two plucks are alike: a little coloured noise varies the balance of the partials.
    const kn = smoothK(1 / (TAU * Math.min(soft * 1.6, 0.3 * sr)), sr), vary = amp * 0.5 * (0.6 + 0.4 * v), scrape = amp * (0.1 + 0.2 * t) * (0.3 + 0.7 * v);
    let n1 = 0, n2 = 0;
    for (let i = 0; i < this.len; i++) {
      const x = rnd.bi(); n1 += (x - n1) * kn; n2 += (n1 - n2) * 0.02;
      let y = 0;
      if (i < P) { const u = i / P; y = tmp[(from + i) % P] * g + (n1 - n2) * vary * 4 * u * (1 - u); }
      if (i < burst) y += (n1 - n2) * scrape * Math.min(1, i / 12) * Math.exp(-i / (0.0016 * sr)) * (1 - i / burst);
      exc[i] = y;
    }
  }

  bend(freq: number) { this.target = Math.log2(clampN(freq, LOW, HIGH)); this.tau = 0.013; this.settled = false; }
  /** Fades to nothing within `seconds`, never slower than a fade already under way. */
  leave(seconds: number) {
    this.leaving = true;
    this.fadeStep = Math.max(this.fadeStep, 1 / (seconds * this.sr));
  }

  render(n: number) {
    if (!this.settled) {
      const y = this.pitch.step(this.target, smoothK(this.tau, this.sr, n));
      if (Math.abs(y - this.target) < 1e-6) { this.pitch.snap(this.target); this.settled = true; }
      this.tune(2 ** this.pitch.y, false);
    }
    const { outA, outB, at, len } = this;
    outA.fill(0, 0, n); outB.fill(0, 0, n);
    this.a.run(this.exc, at, len, this.disp, outA, LEVEL_A, n);
    this.b.run(this.exc, at, len, this.disp, outB, LEVEL_B, n);
    this.at = Math.min(len, at + n); this.age += n;
    let e = 0;
    for (let i = 0; i < n; i++) {
      if (this.fadeStep) {
        this.fade = Math.max(0, this.fade - this.fadeStep);
        const g = this.fade * this.fade * (3 - 2 * this.fade); outA[i] *= g; outB[i] *= g;
      }
      e += outA[i] * outA[i] + outB[i] * outB[i];
    }
    if (!(e / n < 100)) { outA.fill(0); outB.fill(0); this.active = false; } // never let a fault reach the speakers
    else if (this.fade === 0 || (this.at >= len && e / n < 1e-10)) this.active = false;
  }
}

/** [Hz, Q, gain, side] of the wooden box behind the nylon strings. */
const BODY = [[102, 9, 0.34, 0], [204, 14, 0.3, 0.25], [292, 16, -0.2, -0.3], [418, 18, 0.18, 0.4], [635, 18, -0.12, -0.45], [980, 16, 0.09, 0.5]] as const;

/** Sixteen plucked strings (extended Karplus-Strong) over a shared body and pickup. */
export class PluckBank {
  private voices: PluckVoice[]; private rnd: Rand; private scratch: Float32Array;
  private body = BODY.map(() => new Svf()); private pickL = new Svf(); private pickR = new Svf();
  private tail = 0;

  constructor(private sr: number, seed = 5) {
    this.voices = Array.from({ length: PLUCK_VOICES + SPARE }, () => new PluckVoice(sr));
    this.rnd = new Rand(seed); this.scratch = new Float32Array(Math.ceil(sr / LOW) + 8);
    BODY.forEach(([hz, q], i) => this.body[i].set(hz, q, sr));
    this.pickL.set(4300, 1.15, sr); this.pickR.set(4300, 1.15, sr);
  }

  get sounding(): number { let n = 0; for (const v of this.voices) if (v.active && !v.leaving) n++; return n; }

  pluck(id: number, freq: number, velocity: number, position: number, tone: number, pan: number, decay: number) {
    let oldest: PluckVoice | null = null, slot: PluckVoice | null = null, held = 0;
    for (const v of this.voices) {
      if (!v.active) { slot ??= v; continue; }
      if (!v.leaving) { held++; if (!oldest || v.age > oldest.age) oldest = v; }
    }
    if (held >= PLUCK_VOICES) oldest!.leave(0.012);
    if (!slot) { // more steals than spares within a few ms: reuse the one that has faded longest
      slot = this.voices[0];
      for (const v of this.voices) if (v.leaving && (!slot.leaving || v.age > slot.age)) slot = v;
    }
    slot.start(id, freq, velocity, position, tone, pan, decay, this.rnd, this.scratch);
  }
  private find(id: number) { for (const v of this.voices) if (v.active && v.id === id) return v; return null; }
  bend(id: number, freq: number) { this.find(id)?.bend(freq); }
  mute(id: number) { this.find(id)?.leave(0.09); }

  /** Writes n samples; false when silent. */
  process(L: Float32Array, R: Float32Array, n: number): boolean {
    let any = false; for (const v of this.voices) if (v.active) { any = true; break; }
    if (any) this.tail = Math.round(0.4 * this.sr);
    L.fill(0, 0, n); R.fill(0, 0, n);
    if (this.tail <= 0) return false;
    this.tail -= n;
    for (let o = 0; o < n; o += BLOCK) this.block(L, R, o, Math.min(BLOCK, n - o));
    return true;
  }

  private aL = new Float64Array(BLOCK); private aR = new Float64Array(BLOCK);
  private eL = new Float64Array(BLOCK); private eR = new Float64Array(BLOCK);
  private block(L: Float32Array, R: Float32Array, o: number, n: number) {
    const { aL, aR, eL, eR, body, pickL, pickR } = this;
    aL.fill(0); aR.fill(0); eL.fill(0); eR.fill(0);
    for (const v of this.voices) {
      if (!v.active) continue;
      v.render(n);
      const { outA, outB, panL, panR, panL2, panR2 } = v, t = v.tone, wood = 1 - t, d = v.drive, back = d ** -0.75;
      for (let i = 0; i < n; i++) {
        let a = outA[i], b = outB[i];
        if (d > 1) { a = softClip(a * d) * back; b = softClip(b * d) * back; }
        const l = a * panL + b * panL2, r = a * panR + b * panR2;
        aL[i] += l * wood; aR[i] += r * wood; eL[i] += l * t; eR[i] += r * t;
      }
    }
    for (let i = 0; i < n; i++) {
      pickL.tick(eL[i]); pickR.tick(eR[i]);
      let l = aL[i] + pickL.lp, r = aR[i] + pickR.lp;
      const m = (aL[i] + aR[i]) * 0.5 + (pickL.lp + pickR.lp) * 0.1;
      for (let k = 0; k < body.length; k++) {
        const s = body[k]; s.tick(m);
        const x = s.bp * BODY[k][2], w = BODY[k][3]; l += x * (1 - w); r += x * (1 + w);
      }
      L[o + i] = l; R[o + i] = r;
    }
    for (const s of body) s.clean();
    pickL.clean(); pickR.clean();
  }
}
