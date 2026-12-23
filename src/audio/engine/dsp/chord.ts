import { Rand, Smooth, Svf, clampN, sine, smoothK } from './common';
import { CLASSIC, StringTables, TABLE_SIZE } from './wavetable';

export interface ChordControls { level: number; brightness: number; attack: number; motion: number; pan: number }

export const CHORD_NOTES = 6;
const VOICES = 24, BLOCK = 32, OSCS = 3;
/** Seconds in which changed notes hand over to each other. */
const CROSSFADE = 0.06;
/** Oscillators: a triangle in the middle, a saw on either side. */
const PLACE = [0, -1, 1], LEVEL = [1, 0.62, 0.62];
const enum Phase { Idle, On, Change, Release }

class ChordVoice {
  phase = Phase.Idle; midi = 0;
  /** 0..1 along the equal-power fade */
  env = 0;
  private pitch = new Smooth(); private pluck = 0; private lfo = 0;
  private ph = new Float64Array(OSCS); private inc = new Float64Array(OSCS);
  private gl = new Float64Array(OSCS); private gr = new Float64Array(OSCS);
  private toL = new Float64Array(OSCS); private toR = new Float64Array(OSCS);
  private fl = new Svf(); private fr = new Svf();
  constructor(private sr: number, private tables: StringTables, private rnd: Rand) {}

  start(midi: number) {
    if (this.phase === Phase.Idle) {
      for (let i = 0; i < OSCS; i++) this.ph[i] = this.rnd.next();
      this.gl.fill(0); this.gr.fill(0); this.fl.reset(); this.fr.reset();
    }
    this.phase = Phase.On; this.midi = midi; this.env = 0; this.pluck = 1; this.lfo = this.rnd.next();
    this.pitch.snap(midi);
  }
  /** Back in the chord before it had faded: carry on from where it is. */
  hold() {
    if (this.phase !== Phase.On) { this.phase = Phase.On; this.pluck = Math.max(this.pluck, 1 - this.env); }
  }
  slide(midi: number) { this.midi = midi; this.hold(); }

  render(L: Float32Array, R: Float32Array, o: number, m: number, level: number, bright: number, attack: number, motion: number, pan: number) {
    const { sr, ph, inc, gl, gr, toL, toR } = this, dt = m / sr;
    if (this.phase === Phase.On) this.env = Math.min(1, this.env + dt / (0.004 + (CROSSFADE - 0.004) * (1 - attack) ** 1.5));
    else if (this.phase === Phase.Change) this.env = Math.max(0, this.env - dt / CROSSFADE);
    else this.env *= Math.exp(-dt / 0.26);
    this.pluck *= Math.exp(-dt / 0.2);
    this.lfo += dt * (0.06 + 0.1 * motion); if (this.lfo >= 1) this.lfo -= 1;
    const sway = sine(this.lfo) * motion, sway2 = sine(this.lfo * 2 + 0.3) * motion;

    const midi = this.pitch.step(this.midi, smoothK(0.03, sr, m)), f = 440 * 2 ** ((midi - 69) / 12);
    const cents = 5 + 4 * motion + 1.5 * sway2;
    for (let i = 0; i < OSCS; i++) inc[i] = (f * 2 ** ((PLACE[i] * cents) / 1200)) / sr;

    const shape = 1 + attack * (1.1 * this.pluck - 0.4), low = clampN((f / 260) ** -0.3, 0.6, 1.25);
    const g = level * low * shape * (1 + 0.1 * sway2) * sine(this.env * 0.25);
    const idle = (this.phase !== Phase.On && this.env < 3e-4);
    for (let i = 0; i < OSCS; i++) {
      const p = clampN(pan * 0.8 + PLACE[i] * (0.55 + 0.25 * sway) + (i ? 0 : 0.3 * sway), -1, 1), a = idle ? 0 : g * LEVEL[i];
      toL[i] = (a * sine((1 - p) / 8) * Math.SQRT2 - gl[i]) / m; toR[i] = (a * sine((1 + p) / 8) * Math.SQRT2 - gr[i]) / m;
    }
    const cutoff = clampN(440 * 2 ** (3.4 * bright + 0.45 * sway + attack * this.pluck * 2) * (f / 260) ** 0.4, Math.min(1.1 * f, 2000), 9000);
    this.fl.set(cutoff, 0.68, sr); this.fr.set(cutoff * 1.03, 0.68, sr);

    const mip = StringTables.mip(f * 1.01), [tris, saws] = this.tables.tables, tri = tris[mip], saw = saws[mip];
    const { fl, fr } = this;
    for (let k = o, e = o + m; k < e; k++) {
      let l = 0, r = 0;
      for (let i = 0; i < OSCS; i++) {
        let p = ph[i] + inc[i]; if (p >= 1) p -= 1; ph[i] = p;
        const x = p * TABLE_SIZE, j = x | 0, T = i ? saw : tri, s = T[j] + (T[j + 1] - T[j]) * (x - j);
        l += s * (gl[i] += toL[i]); r += s * (gr[i] += toR[i]);
      }
      fl.tick(l); fr.tick(r);
      L[k] += fl.lp; R[k] += fr.lp;
    }
    fl.clean(); fr.clean();
    if (idle) this.phase = Phase.Idle;
  }
}

/** One hand's chord: up to six sustained notes; only the notes that change are re-voiced. */
export class ChordBank {
  private voices: ChordVoice[];
  private level = new Smooth(); private bright = new Smooth(0.5); private attack = new Smooth(); private motion = new Smooth(); private pan = new Smooth();
  private share = new Smooth(); private count = 0; private resting = true; private wanted = new Float64Array(CHORD_NOTES);
  constructor(private sr: number, seed = 31, tables = new StringTables(sr, CLASSIC)) {
    const rnd = new Rand(seed);
    this.voices = Array.from({ length: VOICES }, () => new ChordVoice(sr, tables, rnd));
  }
  get active(): boolean { for (const v of this.voices) if (v.phase !== Phase.Idle) return true; return false; }

  /** null lets the chord ring out. */
  setNotes(notes: ArrayLike<number> | null) {
    const { voices, wanted } = this;
    if (!notes || !notes.length) { for (const v of voices) if (v.phase === Phase.On) v.phase = Phase.Release; this.count = 0; return; }
    let n = 0;
    for (let i = 0; i < notes.length && n < CHORD_NOTES; i++) {
      const m = notes[i]; let known = !(m >= 12 && m <= 120);
      for (let j = 0; j < n; j++) if (Math.abs(wanted[j] - m) < 0.01) known = true;
      if (!known) wanted[n++] = m;
    }
    this.count = n;
    // Voices already on a wanted pitch stay, everything else fades; what is then missing starts.
    for (const v of voices) if (v.phase === Phase.On) v.phase = Phase.Change;
    for (let i = 0; i < n; i++) {
      const v = this.nearest(wanted[i], 0.01); if (v) { v.hold(); wanted[i] = -1; }
    }
    for (let i = 0; i < n; i++) if (wanted[i] >= 0) {
      const v = this.nearest(wanted[i], 0.6);
      if (v) v.slide(wanted[i]); else this.spare().start(wanted[i]);
    }
  }
  private nearest(midi: number, range: number): ChordVoice | null {
    let best: ChordVoice | null = null;
    for (const v of this.voices) if (v.phase > Phase.On && Math.abs(v.midi - midi) < range && (!best || v.env > best.env)) best = v;
    return best;
  }
  private spare(): ChordVoice {
    let best: ChordVoice | null = null;
    for (const v of this.voices) { if (v.phase === Phase.Idle) return v; if (v.phase !== Phase.On && (!best || v.env < best.env)) best = v; }
    return best!; // VOICES > CHORD_NOTES, so a fading one exists; its gains glide on from their present values
  }

  /** Writes n samples; false when silent. */
  process(L: Float32Array, R: Float32Array, n: number, c: ChordControls): boolean {
    L.fill(0, 0, n); R.fill(0, 0, n);
    const { sr } = this;
    if (!this.active) { this.resting = true; return false; }
    // More notes are fuller, not louder. While releasing the last share stays.
    const share = this.count ? this.count ** -0.55 : this.share.y;
    if (this.resting) { // the first chord starts with its own settings instead of sliding from old ones
      this.resting = false; this.share.snap(share);
      this.level.snap(clampN(c.level, 0, 1)); this.bright.snap(clampN(c.brightness, 0, 1)); this.attack.snap(clampN(c.attack, 0, 1));
      this.motion.snap(clampN(c.motion, 0, 1)); this.pan.snap(clampN(c.pan, -1, 1));
    }
    for (let o = 0; o < n; o += BLOCK) {
      const m = Math.min(BLOCK, n - o), k = smoothK(0.02, sr, m), held = this.count > 0;
      const lv = this.level.step(held ? clampN(c.level, 0, 1) : this.level.y, k);
      const g = 0.62 * lv * (0.3 + 0.7 * lv) * this.share.step(share, smoothK(0.03, sr, m));
      const b = this.bright.step(clampN(c.brightness, 0, 1), k), a = this.attack.step(clampN(c.attack, 0, 1), k);
      const mo = this.motion.step(clampN(c.motion, 0, 1), smoothK(0.08, sr, m)), p = this.pan.step(clampN(c.pan, -1, 1), k);
      for (const v of this.voices) if (v.phase !== Phase.Idle) v.render(L, R, o, m, g, b, a, mo, p);
    }
    return true;
  }
}
