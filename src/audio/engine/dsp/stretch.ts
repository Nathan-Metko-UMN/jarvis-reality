import { Rand, Smooth, Svf, TAU, clampN, finite, sine, smoothK, softClip } from './common';
import { StringTables, TABLE_SIZE } from './wavetable';

export interface StretchControls {
  gate: number; freq: number; level: number; tension: number; brightness: number;
  fm: number; vibrato: number; unison: number; pan: number;
}

const BLOCK = 32;
const VOICES = 5;
const SPREAD = [0, -1, 1, -0.53, 0.53];
const MASK = 8191;
const METAL = [2.756, 5.404];

/**
 * The glowing elastic string: a unison stack of band-limited bowed-string wavetables drives a tuned
 * waveguide (which keeps ringing after release), plus inharmonic FM, a sub and tension formants.
 */
export class StretchVoice {
  private tables: StringTables;
  private rnd: Rand;
  private pitch = new Smooth(Math.log2(220));
  private amp = new Smooth(); private tension = new Smooth(); private bright = new Smooth(0.5);
  private fm = new Smooth(); private vib = new Smooth(); private uni = new Smooth(); private pan = new Smooth();
  private phase = new Float64Array(VOICES);
  private inc = new Float64Array(VOICES);
  private drift = new Float64Array(VOICES); private driftTo = new Float64Array(VOICES);
  private gl = new Float64Array(VOICES); private gr = new Float64Array(VOICES);
  private subPhase = 0; private subGain = 0;
  private carPhase = 0; private modPhase = new Float64Array(2); private fmGain = 0; private fmIndex = 0;
  private lfo = 0;
  private line = new Float32Array(MASK + 1); private w = 0; private loopLp = 0; private delay = 200;
  private loopGain = 0.95; private strIn = 0;
  private lpL = new Svf(); private lpR = new Svf();
  private f1L = new Svf(); private f1R = new Svf(); private f2L = new Svf(); private f2R = new Svf();
  private formGain = 0; private drive = 1; private out = 0; private panL = 1; private panR = 1;
  private oscAmp = 0; private noiseAmp = 0; private nLp = 0;
  private wasGate = false; private settleT = 10; private settleDepth = 0; private settleMul = 0;
  private energy = 0;
  private mip = 0; private oldMip = 0; private mipMix = 1;
  active = false;

  constructor(private sr: number, seed = 7, tables?: StringTables) {
    this.tables = tables ?? new StringTables(sr);
    this.rnd = new Rand(seed);
    for (let i = 0; i < VOICES; i++) { this.phase[i] = this.rnd.next(); this.driftTo[i] = this.rnd.bi(); }
  }

  private reset() {
    this.line.fill(0); this.loopLp = this.nLp = this.energy = 0;
    this.amp.snap(0); this.oscAmp = this.noiseAmp = this.subGain = this.fmGain = this.formGain = this.out = 0;
    this.gl.fill(0); this.gr.fill(0);
    for (const f of [this.lpL, this.lpR, this.f1L, this.f1R, this.f2L, this.f2R]) f.reset();
    this.active = false;
  }

  /** Writes (does not add) n samples. Returns false when it was silent. */
  process(L: Float32Array, R: Float32Array, n: number, c: StretchControls): boolean {
    const gate = c.gate > 0.5;
    if (!gate && !this.active) { L.fill(0, 0, n); R.fill(0, 0, n); this.wasGate = false; return false; }
    if (gate && !this.active) {
      this.active = true;
      this.pitch.snap(Math.log2(clampN(c.freq, 20, 8000)));
      this.tension.snap(clampN(c.tension, 0, 1)); this.bright.snap(clampN(c.brightness, 0, 1));
      this.pan.snap(clampN(c.pan, -1, 1)); this.uni.snap(clampN(c.unison, 0, 1)); this.fm.snap(clampN(c.fm, 0, 1));
      this.settleMul = 0;
      this.mip = this.oldMip = StringTables.mip(clampN(c.freq, 20, 8000)); this.mipMix = 1;
    }
    if (!gate && this.wasGate) { this.settleT = 0; this.settleDepth = (8 + 34 * this.tension.y) / 1200; }
    this.wasGate = gate;
    for (let o = 0; o < n; o += BLOCK) this.block(L, R, o, Math.min(BLOCK, n - o), gate, c);

    if (!Number.isFinite(this.energy) || this.energy > 1e6) { this.reset(); L.fill(0, 0, n); R.fill(0, 0, n); return false; }
    if (!gate && this.amp.y < 1e-5 && this.energy < 1e-10) this.reset();
    return true;
  }

  private block(L: Float32Array, R: Float32Array, o: number, m: number, gate: boolean, c: StretchControls) {
    const sr = this.sr, k = smoothK(0.012, sr, m), kr = 1 / m;
    // Held controls freeze on release, so the tail keeps its character.
    if (gate) this.pitch.step(Math.log2(clampN(c.freq, 20, 8000)), smoothK(0.016, sr, m));
    const tension = gate ? this.tension.step(clampN(c.tension, 0, 1), k) : this.tension.y;
    const bright = this.bright.step(gate ? clampN(c.brightness, 0, 1) : this.bright.y * 0.9, gate ? k : smoothK(0.3, sr, m));
    const fm = this.fm.step(gate ? clampN(c.fm, 0, 1) : 0, gate ? k : smoothK(0.35, sr, m));
    const vib = this.vib.step(gate ? clampN(c.vibrato, 0, 1) : 0, smoothK(0.05, sr, m));
    const uni = this.uni.step(gate ? clampN(c.unison, 0, 1) : this.uni.y, k);
    const pan = this.pan.step(gate ? clampN(c.pan, -1, 1) : this.pan.y, k);
    const lvl = clampN(c.level, 0, 1);
    // The string sings through most of its travel and only bites near the end.
    const bite = tension * tension * (0.55 + 0.45 * tension);
    const amp = this.amp.step(gate ? lvl * (0.35 + 0.65 * lvl) : 0, gate ? smoothK(0.014, sr, m) : smoothK(0.13, sr, m));

    this.lfo += (5.1 + 0.5 * tension) * m / sr; if (this.lfo >= 1) this.lfo -= 1;
    const wob = sine(this.lfo);
    this.settleT += m / sr;
    this.settleMul += ((gate ? 0 : 1) - this.settleMul) * smoothK(0.015, sr, m);
    const settle = this.settleMul * this.settleDepth * Math.exp(-this.settleT / 0.24) * sine(this.settleT * 6.2);
    const f = 2 ** (this.pitch.y + wob * vib * vib * 0.035 + settle);

    const cents = (3 + 14 * uni) / 1200, side = 0.25 + 0.55 * uni;
    const norm = 1 / Math.sqrt(1 + 4 * side * side);
    const inc0 = f / sr;
    for (let v = 0; v < VOICES; v++) {
      this.drift[v] += (this.driftTo[v] - this.drift[v]) * smoothK(0.35, sr, m);
      if (Math.abs(this.driftTo[v] - this.drift[v]) < 0.05) this.driftTo[v] = this.rnd.bi();
      this.inc[v] = inc0 * 2 ** (SPREAD[v] * cents + this.drift[v] * (v ? 0.0012 : 0.0004));
    }

    // Timbre morph silk -> bowed -> bite
    const morph = clampN(0.3 + 0.3 * bright + 1.4 * bite, 0, 1.999), ti = morph | 0, tf = morph - ti;
    // Glides cross table levels; fade between them (about 6 ms) so the top harmonics never switch.
    const wantMip = StringTables.mip(f * 1.02);
    if (this.mipMix >= 1 && wantMip !== this.mip) { this.oldMip = this.mip; this.mip = wantMip; this.mipMix = 0; }
    const { tables } = this.tables, A = tables[ti][this.mip], B = tables[ti + 1][this.mip];
    const fading = this.mipMix < 1, dMip = 1 / 288, OA = tables[ti][this.oldMip], OB = tables[ti + 1][this.oldMip];

    const low = clampN((f / 220) ** -0.28, 0.45, 1.35);
    const oscTo = amp * low, dOsc = (oscTo - this.oscAmp) * kr;
    const noiseTo = amp * (0.006 + 0.05 * bite), dNoise = (noiseTo - this.noiseAmp) * kr;
    const subTo = amp * 0.3 * clampN(1.4 - f / 700, 0, 1) * clampN((f - 45) / 30, 0, 1), dSub = (subTo - this.subGain) * kr;

    // FM index is capped so that Carson's bandwidth stays below Nyquist.
    const room = (0.46 / inc0 - 1) / METAL[0] - 2;
    const idxTo = Math.min(fm * (0.8 + 3.2 * fm), Math.max(0, room)), dIdx = (idxTo - this.fmIndex) * kr;
    const fmTo = room > 0 ? oscTo * Math.min(1, fm * 1.6) * 0.34 : 0, dFm = (fmTo - this.fmGain) * kr;

    const track = f * 2 ** (1.2 + 3.6 * bright + 1.3 * bite) * (0.75 + 0.25 * Math.min(1, amp * 3)) * (1 + 0.12 * vib * wob);
    const cutoff = clampN(track, 160, Math.min(13000, sr * 0.42));
    const q = 0.7 + 0.6 * bite;
    this.lpL.set(cutoff, q, sr); this.lpR.set(cutoff * 1.015, q, sr);
    const f1 = 430 + 620 * tension, f2 = 980 + 1750 * tension;
    this.f1L.set(f1, 4, sr); this.f1R.set(f1 * 1.03, 4, sr);
    this.f2L.set(f2 * 1.02, 5, sr); this.f2R.set(f2, 5, sr);
    const formTo = 0.22 + 0.95 * bite, dForm = (formTo - this.formGain) * kr;
    const driveTo = 1 + 2.2 * bite * bite, dDrive = (driveTo - this.drive) * kr;
    const outTo = 0.8 / (1 + 0.6 * bite), dOut = (outTo - this.out) * kr;
    const th = (pan + 1) * Math.PI / 4;
    const plTo = Math.cos(th) * Math.SQRT2, prTo = Math.sin(th) * Math.SQRT2;
    const dPl = (plTo - this.panL) * kr, dPr = (prTo - this.panR) * kr;

    // Waveguide: loop length = period minus the low-pass phase delay, so it is exactly in tune.
    const damp = clampN(0.5 - 0.42 * bright, 0.06, 0.5), w0 = TAU * inc0;
    const lpDelay = Math.atan2(damp * Math.sin(w0), 1 - damp * Math.cos(w0)) / w0;
    const dlTo = clampN(1 / inc0 - lpDelay, 3, MASK - 8), dDl = (dlTo - this.delay) * kr;
    if (Math.abs(dDl) > 60) this.delay = dlTo;
    const gHeld = 10 ** (-3 / (f * 0.9));
    const gTo = gate ? gHeld : 10 ** (-3 / (f * 4.2));
    this.loopGain += (gTo - this.loopGain) * smoothK(0.03, sr, m);
    const strIn = (1 - gHeld) * 1.1;
    this.strIn = strIn;

    const sideW = 0.35 + 0.65 * uni;
    for (let v = 0; v < VOICES; v++) {
      const p = SPREAD[v] * sideW, g = (v ? side : 1) * norm;
      this.gl[v] = g * (1 - 0.7 * Math.max(0, p)); this.gr[v] = g * (1 - 0.7 * Math.max(0, -p));
    }

    const { phase, inc, gl, gr, line, rnd, modPhase } = this;
    const g = this.loopGain, moveDl = Math.abs(dDl) <= 60;
    let energy = 0;
    for (let i = 0; i < m; i++) {
      this.oscAmp += dOsc; this.noiseAmp += dNoise; this.subGain += dSub;
      this.fmGain += dFm; this.fmIndex += dIdx; this.formGain += dForm; this.drive += dDrive;
      this.out += dOut; this.panL += dPl; this.panR += dPr;
      if (moveDl) this.delay += dDl;

      let l = 0, r = 0;
      const mm = fading ? (this.mipMix = Math.min(1, this.mipMix + dMip)) : 1;
      for (let v = 0; v < VOICES; v++) {
        let p = phase[v] + inc[v]; if (p >= 1) p -= 1; phase[v] = p;
        const x = p * TABLE_SIZE, j = x | 0, fr = x - j;
        const a = A[j] + (A[j + 1] - A[j]) * fr, b = B[j] + (B[j + 1] - B[j]) * fr;
        let s = a + (b - a) * tf;
        if (fading) {
          const oa = OA[j] + (OA[j + 1] - OA[j]) * fr, ob = OB[j] + (OB[j + 1] - OB[j]) * fr, os = oa + (ob - oa) * tf;
          s = os + (s - os) * mm;
        }
        l += s * gl[v]; r += s * gr[v];
      }
      l *= this.oscAmp; r *= this.oscAmp;

      // Bow noise comes in little slips, once per period.
      this.nLp += (rnd.bi() - this.nLp) * 0.35;
      const noise = this.nLp * this.noiseAmp * (0.35 + phase[0] * phase[0]);

      const rd = this.w - this.delay + MASK + 1, ri = Math.floor(rd), t = rd - ri;
      const y0 = line[(ri - 1) & MASK], y1 = line[ri & MASK], y2 = line[(ri + 1) & MASK], y3 = line[(ri + 2) & MASK];
      // 3rd-order Lagrange
      const c1 = y2 - y0 / 3 - y1 / 2 - y3 / 6, c2 = (y0 + y2) / 2 - y1, c3 = (y3 - y0) / 6 + (y1 - y2) / 2;
      const s = ((c3 * t + c2) * t + c1) * t + y1;
      this.loopLp = s * (1 - damp) + this.loopLp * damp;
      line[this.w] = clampN(this.loopLp * g + ((l + r) * 0.5 + noise * 2.2) * this.strIn, -4, 4);
      // Second pickup point widens the string and adds its comb colour.
      const pick = line[(this.w - (this.delay * 0.21 | 0)) & MASK];
      this.w = (this.w + 1) & MASK;

      this.subPhase += inc0 * 0.5; if (this.subPhase >= 1) this.subPhase -= 1;
      this.carPhase += inc0; if (this.carPhase >= 1) this.carPhase -= 1;
      let metal = 0;
      if (this.fmGain > 1e-6) {
        modPhase[0] += inc0 * METAL[0]; if (modPhase[0] >= 1) modPhase[0] -= 1;
        modPhase[1] += inc0 * METAL[1]; if (modPhase[1] >= 1) modPhase[1] -= 1;
        const pm = (this.fmIndex * sine(modPhase[0]) + this.fmIndex * 0.12 * sine(modPhase[1])) / TAU;
        metal = sine(this.carPhase + pm + 4) * this.fmGain;
      }
      const sub = sine(this.subPhase) * this.subGain;
      const sl = l + s * 0.62 - pick * 0.2 + noise + metal * 0.9, sr2 = r + s * 0.5 + pick * 0.2 + noise + metal;

      this.lpL.tick(sl); this.lpR.tick(sr2);
      this.f1L.tick(this.lpL.lp); this.f1R.tick(this.lpR.lp);
      this.f2L.tick(this.lpL.lp); this.f2R.tick(this.lpR.lp);
      const fg = this.formGain, dr = this.drive;
      const ol = softClip((this.lpL.lp + (this.f1L.bp + this.f2L.bp * 1.25) * fg) * dr) + sub;
      const or = softClip((this.lpR.lp + (this.f1R.bp + this.f2R.bp * 1.25) * fg) * dr) + sub;
      L[o + i] = ol * this.out * this.panL;
      R[o + i] = or * this.out * this.panR;
      energy += ol * ol + or * or;
    }
    for (const x of [this.lpL, this.lpR, this.f1L, this.f1R, this.f2L, this.f2R]) x.clean();
    this.energy = finite(this.energy, Infinity) * 0.98 + (energy / m) * 0.02;
  }
}
