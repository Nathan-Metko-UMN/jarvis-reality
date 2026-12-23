export const TAU = Math.PI * 2;
const SIZE = 4096;
const SINE = new Float32Array(SIZE + 2);
for (let i = 0; i < SIZE + 2; i++) SINE[i] = Math.sin((TAU * i) / SIZE);

/** Sine of a phase in cycles, phase must be >= 0. Error about -130 dB. */
export function sine(phase: number): number {
  const x = (phase - Math.floor(phase)) * SIZE, i = x | 0;
  const a = SINE[i];
  return a + (SINE[i + 1] - a) * (x - i);
}

export const clampN = (v: number, a: number, b: number) => (v > a ? (v < b ? v : b) : a); // NaN -> a
export const finite = (v: number, fallback: number) => (Number.isFinite(v) ? v : fallback);

/** Cubic soft clip: linear for small signals, reaches exactly +-1 at |x| = 1.5 with zero slope. */
export function softClip(x: number): number {
  return x >= 1.5 ? 1 : x <= -1.5 ? -1 : x - x * x * x * (4 / 27);
}

/** Small deterministic PRNG (audio-thread safe, reproducible in tests). */
export class Rand {
  private s: number;
  constructor(seed = 1) { this.s = (seed * 2654435761) >>> 0 || 1; }
  /** 0..1 */
  next(): number {
    let s = this.s;
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
    this.s = s >>> 0;
    return this.s / 4294967296;
  }
  /** -1..1 */
  bi(): number { return this.next() * 2 - 1; }
}

/**
 * Two cascaded one-poles. Control values arrive as 60 Hz stairs; a single pole would leave a slope
 * discontinuity at each stair, which is audible as zipper noise on pitch and resonant filters.
 */
export class Smooth {
  y: number; private z: number;
  constructor(v = 0) { this.y = this.z = v; }
  snap(v: number) { this.y = this.z = v; }
  /** k from smoothK() */
  step(target: number, k: number): number {
    this.z += (target - this.z) * k;
    this.y += (this.z - this.y) * k;
    return this.y;
  }
}
/** Pole coefficient for a time constant in seconds when stepped every `n` samples. */
export const smoothK = (tau: number, sampleRate: number, n = 1) => 1 - Math.exp(-n / (tau * sampleRate));

/** Topology-preserving state-variable filter; stays stable under audio-rate modulation. */
export class Svf {
  private s1 = 0; private s2 = 0;
  private a1 = 0; private a2 = 0; private a3 = 0; private k = 1;
  lp = 0; bp = 0; hp = 0;
  set(cutoff: number, q: number, sampleRate: number) {
    const g = Math.tan(Math.PI * clampN(cutoff / sampleRate, 0.0002, 0.47));
    this.k = 1 / q;
    this.a1 = 1 / (1 + g * (g + this.k)); this.a2 = g * this.a1; this.a3 = g * this.a2;
  }
  tick(x: number) {
    const v3 = x - this.s2;
    const v1 = this.a1 * this.s1 + this.a2 * v3;
    const v2 = this.s2 + this.a2 * this.s1 + this.a3 * v3;
    this.s1 = 2 * v1 - this.s1; this.s2 = 2 * v2 - this.s2;
    this.lp = v2; this.bp = v1 * this.k; this.hp = x - this.k * v1 - v2; // bp has unity peak gain
  }
  /** Call once per block: removes denormals and recovers from non-finite state. */
  clean() {
    if (!(Math.abs(this.s1) > 1e-15 && Math.abs(this.s1) < 1e6)) this.s1 = 0;
    if (!(Math.abs(this.s2) > 1e-15 && Math.abs(this.s2) < 1e6)) this.s2 = 0;
  }
  reset() { this.s1 = this.s2 = this.lp = this.bp = this.hp = 0; }
}
