export const SR = 48000;
/** Hann-windowed magnitude of one frequency, scaled so a sine of amplitude A reads A. */
export function mag(x: ArrayLike<number>, hz: number, a = 0, n = x.length - a, sr = SR): number {
  let re = 0, im = 0; const w = (2 * Math.PI * hz) / sr;
  for (let i = 0; i < n; i++) { const h = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n), v = x[a + i] * h; re += v * Math.cos(w * i); im += v * Math.sin(w * i); }
  return (4 * Math.hypot(re, im)) / n;
}
/** Strongest frequency within +-range of a guess (fine search). */
export function peakHz(x: ArrayLike<number>, guess: number, cents = 80, a = 0, n = x.length - a): number {
  let best = 0, at = guess;
  for (let step = 4, lo = -cents, hi = cents, c0 = 0; step > 0.02; step /= 6) {
    for (let c = lo; c <= hi; c += step) { const f = guess * 2 ** ((c0 + c) / 1200), m = mag(x, f, a, n); if (m > best) { best = m; at = f; } }
    c0 = 1200 * Math.log2(at / guess); lo = -step; hi = step;
  }
  return at;
}
export const cents = (a: number, b: number) => 1200 * Math.log2(a / b);
export const db = (v: number) => 20 * Math.log10(Math.max(v, 1e-12));
export const rmsOf = (x: ArrayLike<number>, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s += x[i] ** 2; return Math.sqrt(s / (b - a)); };
export const maxAbs = (x: ArrayLike<number>, a = 0, b = x.length) => { let s = 0; for (let i = a; i < b; i++) s = Math.max(s, Math.abs(x[i])); return s; };
export const maxStep = (x: ArrayLike<number>, a = 1, b = x.length) => { let s = 0; for (let i = Math.max(1, a); i < b; i++) s = Math.max(s, Math.abs(x[i] - x[i - 1])); return s; };
/** Second difference: exposes clicks that a slope alone hides. */
export const maxJerk = (x: ArrayLike<number>, a = 2, b = x.length) => { let s = 0; for (let i = Math.max(2, a); i < b; i++) s = Math.max(s, Math.abs(x[i] - 2 * x[i - 1] + x[i - 2])); return s; };
export const allFinite = (x: ArrayLike<number>) => { for (let i = 0; i < x.length; i++) if (!Number.isFinite(x[i])) return false; return true; };
/** Runs a block processor and joins its output. */
export function run(seconds: number, f: (L: Float32Array, R: Float32Array, block: number, t: number) => void): [Float32Array, Float32Array] {
  const blocks = Math.round((seconds * SR) / 128), L = new Float32Array(blocks * 128), R = new Float32Array(blocks * 128);
  for (let b = 0; b < blocks; b++) f(L.subarray(b * 128, b * 128 + 128), R.subarray(b * 128, b * 128 + 128), b, (b * 128) / SR);
  return [L, R];
}
