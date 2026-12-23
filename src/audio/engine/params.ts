/** Remembers the last value written so per-frame control calls cost nothing while nothing moves. */
const last = new WeakMap<AudioParam, number>();

/** Direct set, for worklet params (their kernels smooth at audio rate). */
export function put(p: AudioParam, v: number) {
  if (last.get(p) === v) return;
  last.set(p, v); p.value = v;
}
/** Exponential approach, for native node params. */
export function glide(ctx: BaseAudioContext, p: AudioParam, v: number, tau = 0.03) {
  const was = last.get(p);
  if (was !== undefined && Math.abs(was - v) <= Math.abs(v) * 1e-4) return;
  last.set(p, v); p.setTargetAtTime(v, ctx.currentTime, tau);
}
/** Finite and inside the range, otherwise the fallback: AudioParams throw on NaN. */
export const safe = (v: number | undefined, a: number, b: number, fallback: number) =>
  v === undefined || v !== v ? fallback : v < a ? a : v > b ? b : v;
