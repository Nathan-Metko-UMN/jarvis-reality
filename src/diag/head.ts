/** How far the drawn picture is behind the head, and whether it goes the same way. */
export interface Follow {
  /** ms from the camera picture to the drawn picture that shows the same head position */
  lagMs: number;
  /** false: the scene moved against the head */
  same: boolean;
  /** 0..1, how alike the two movements are */
  sure: number;
  /** seconds of real head movement this is based on */
  seconds: number;
}

const STEP = 20, MAX_LAG = 1000, STILL = 0.004;
/** Slow drift says nothing about the lag: keep what differs from the second around it. */
function lively(a: Float64Array): Float64Array {
  const half = 1000 / STEP, out = new Float64Array(a.length), sum = new Float64Array(a.length + 1);
  for (let i = 0; i < a.length; i++) sum[i + 1] = sum[i] + a[i];
  for (let i = 0; i < a.length; i++) { const from = Math.max(0, i - half), to = Math.min(a.length, i + half + 1); out[i] = a[i] - (sum[to] - sum[from]) / (to - from); }
  return out;
}

/**
 * Slides the drawn eye against the measured head until both fit best.
 * headX: sideways place of the eyes in the camera picture (0..1 of its width, more = the way the scene should be seen from), at the time it was taken.
 * eyeX: eye position the room was drawn from, at the time it was drawn; NaN where no room was on screen.
 */
export function measureFollow(headT: ArrayLike<number>, headX: ArrayLike<number>, eyeT: ArrayLike<number>, eyeX: ArrayLike<number>): Follow | null {
  if (headT.length < 20 || eyeT.length < 60) return null;
  const from = Math.max(headT[0], eyeT[0]), n = Math.floor((Math.min(headT[headT.length - 1], eyeT[eyeT.length - 1]) - from) / STEP), lags = MAX_LAG / STEP;
  if (n < 3 * lags) return null;
  const grid = (t: ArrayLike<number>, x: ArrayLike<number>, gap: number) => {
    const out = new Float64Array(n), ok = new Uint8Array(n);
    for (let i = 0, k = 0, hold = 0; i < n; i++) {
      const at = from + i * STEP;
      while (k + 1 < t.length && t[k + 1] <= at) k++;
      const a = x[k], b = x[Math.min(k + 1, x.length - 1)], span = k + 1 < t.length ? t[k + 1] - t[k] : 0, good = !(Number.isNaN(a) || Number.isNaN(b)) && span < gap;
      out[i] = hold = good ? a + (span > 0 ? ((b - a) * (at - t[k])) / span : 0) : hold; ok[i] = good ? 1 : 0;
    }
    return { x: lively(out), ok };
  };
  const h = grid(headT, headX, 700), e = grid(eyeT, eyeX, 200);
  // Only stretches in which the head moves can show a lag.
  const moving = new Uint8Array(n);
  let used = 0;
  for (let i = 0; i < n; i += 25) {
    let sq = 0, good = true;
    const to = Math.min(n, i + 25);
    for (let k = i; k < to; k++) { sq += h.x[k] ** 2; good &&= h.ok[k] === 1; }
    if (good && Math.sqrt(sq / (to - i)) > STILL) { moving.fill(1, i, to); used += to - i; }
  }
  if (used * STEP < 2000) return null;
  let best = 0, at = 0;
  const fit = new Float64Array(lags + 1);
  for (let lag = 0; lag <= lags; lag++) {
    let xy = 0, xx = 0, yy = 0;
    for (let i = 0; i + lag < n; i++) if (moving[i] && e.ok[i + lag]) { const a = h.x[i], b = e.x[i + lag]; xy += a * b; xx += a * a; yy += b * b; }
    fit[lag] = xx && yy ? xy / Math.sqrt(xx * yy) : 0;
    // A steady sway fits again, reversed, half a period later: the earlier one counts unless the later one is clearly better.
    if (Math.abs(fit[lag]) > Math.abs(best) + (Math.sign(fit[lag]) === Math.sign(best) || !best ? 0 : 0.08)) { best = fit[lag]; at = lag; }
  }
  const a = Math.abs(fit[at - 1] ?? 0), b = Math.abs(best), c = Math.abs(fit[at + 1] ?? 0), bend = a - 2 * b + c;
  return { lagMs: Math.round((at + (at > 0 && at < lags && bend < 0 ? (0.5 * (a - c)) / bend : 0)) * STEP), same: best > 0, sure: Math.round(b * 100) / 100, seconds: Math.round((used * STEP) / 1000) };
}
