/** Small seeded random source, so that every trial can be repeated exactly. */
export class Rng {
  private s: number;
  constructor(seed: number) { this.s = (seed * 2654435761 + 0x9e3779b9) >>> 0; for (let i = 0; i < 3; i++) this.u(); }
  /** 0..1 */
  u(): number {
    let t = (this.s = (this.s + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  between(a: number, b: number) { return a + (b - a) * this.u(); }
  chance(p: number) { return this.u() < p; }
  pick<T>(a: readonly T[]): T { return a[Math.floor(this.u() * a.length)]; }
  sign() { return this.u() < 0.5 ? -1 : 1; }
  private spare = NaN;
  /** normal, mean 0, sd 1 */
  g(): number {
    if (this.spare === this.spare) { const v = this.spare; this.spare = NaN; return v; }
    const r = Math.sqrt(-2 * Math.log(this.u() + 1e-12)), a = 2 * Math.PI * this.u();
    this.spare = r * Math.sin(a);
    return r * Math.cos(a);
  }
}
