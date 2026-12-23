/**
 * Piecewise-linear map between time and musical position (quarter-note beats). The unit of time is up to the
 * owner: the transport uses context seconds, the looper worklet uses sample frames. A tempo change adds a
 * segment that starts at the beat the previous one has reached, so the position never jumps.
 */
const CAP = 64;
export class BeatMap {
  readonly t = new Float64Array(CAP);
  readonly b = new Float64Array(CAP);
  /** beats per unit of time */
  readonly r = new Float64Array(CAP);
  n = 0;

  reset(t: number, beat: number, rate: number): void {
    this.t[0] = t; this.b[0] = beat; this.r[0] = rate; this.n = 1;
  }
  private indexAt(t: number): number {
    let i = this.n - 1;
    while (i > 0 && this.t[i] > t) i--;
    return i;
  }
  beatAt(t: number): number { const i = this.indexAt(t); return this.b[i] + (t - this.t[i]) * this.r[i]; }
  rateAt(t: number): number { return this.r[this.indexAt(t)]; }
  timeAt(beat: number): number {
    let i = this.n - 1;
    while (i > 0 && this.b[i] > beat) i--;
    return this.t[i] + (beat - this.b[i]) / this.r[i];
  }
  /** Tempo from time `t` on; replaces anything planned after `t`. */
  setRate(t: number, rate: number): void { this.push(t, this.beatAt(t), rate); }
  push(t: number, beat: number, rate: number): void {
    while (this.n > 1 && this.t[this.n - 1] >= t) this.n--;
    if (this.n === 1 && this.t[0] >= t) this.n = 0;
    if (this.n === CAP) this.drop(1);
    this.t[this.n] = t; this.b[this.n] = beat; this.r[this.n] = rate; this.n++;
  }
  /** Forget segments that ended before `t`. */
  prune(t: number): void {
    let k = 0;
    while (k + 1 < this.n && this.t[k + 1] <= t) k++;
    if (k) this.drop(k);
  }
  private drop(k: number): void {
    this.t.copyWithin(0, k, this.n); this.b.copyWithin(0, k, this.n); this.r.copyWithin(0, k, this.n);
    this.n -= k;
  }
}
