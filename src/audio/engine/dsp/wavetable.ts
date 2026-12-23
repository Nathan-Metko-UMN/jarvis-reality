import { TAU } from './common';

export const TABLE_SIZE = 4096;
const HALF_OCTAVES = 20;
const BASE_HZ = 20;

type Spectrum = (n: number) => number;
// Bowed (Helmholtz) motion observed at a distance b from the bridge has harmonics sin(pi n b)/n.
const BOWED: Spectrum[] = [
  (n) => 1 / n ** 2.1,
  (n) => (0.35 + 0.65 * Math.abs(Math.sin(Math.PI * n * 0.137)) / 0.42) / n ** 1.15 * (n === 1 ? 1.3 : 1),
  (n) => (0.25 + Math.abs(Math.sin(Math.PI * n * 0.23))) / n ** 0.85,
];
/** Triangle and saw. */
export const CLASSIC: Spectrum[] = [(n) => (n & 1 ? (n & 2 ? -1 : 1) / (n * n) : 0), (n) => 1 / n];

/**
 * Periodic waves (three bowed-string timbres unless told otherwise), each stored band-limited per half octave, so the highest harmonic always lies
 * between ~0.33 and 0.47 of the sample rate. The large table keeps interpolation images below -80 dB.
 */
export class StringTables {
  /** [timbre][mip] */
  readonly tables: Float32Array[][] = [];
  constructor(sampleRate: number, spectra: readonly Spectrum[] = BOWED) {
    const N = TABLE_SIZE, sin = new Float64Array(N);
    for (let i = 0; i < N; i++) sin[i] = Math.sin((TAU * i) / N);
    for (const amp of spectra) {
      const mips: Float32Array[] = new Array(HALF_OCTAVES);
      const acc = new Float64Array(N);
      let h = 1, scale = 0;
      // From the top mip (fewest harmonics) down, adding harmonics as we go.
      for (let m = HALF_OCTAVES - 1; m >= 0; m--) {
        const topHz = BASE_HZ * 2 ** ((m + 1) / 2);
        const count = Math.min(N / 2 - 1, Math.max(1, Math.floor((0.47 * sampleRate) / topHz)));
        for (; h <= count; h++) {
          const a = amp(h); scale += a * a / 2;
          for (let i = 0, p = 0; i < N; i++, p = (p + h) & (N - 1)) acc[i] += a * sin[p];
        }
        mips[m] = Float32Array.from({ length: N + 1 }, (_, i) => acc[i & (N - 1)]);
      }
      const g = 0.3 / Math.sqrt(scale); // equal RMS for every timbre
      for (const t of mips) for (let i = 0; i <= N; i++) t[i] *= g;
      this.tables.push(mips);
    }
  }
  static mip(hz: number): number {
    const m = Math.floor(2 * Math.log2(Math.max(hz, BASE_HZ) / BASE_HZ));
    return m < HALF_OCTAVES ? m : HALF_OCTAVES - 1;
  }
}
