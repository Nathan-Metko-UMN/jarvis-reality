/** Ring of recent samples addressed by absolute sample number (`end` = number of samples written so far). */
export class History {
  readonly buf: Float32Array;
  readonly mask: number;
  end = 0;
  constructor(minSize: number) {
    let n = 1024; while (n < minSize) n *= 2;
    this.buf = new Float32Array(n); this.mask = n - 1;
  }
  write(x: Float32Array, n: number) {
    const { buf, mask } = this; let e = this.end;
    for (let i = 0; i < n; i++) buf[e++ & mask] = x[i];
    this.end = e;
  }
}

/** Similarity (-1..1) of the `w` samples before `a` with those before `b`. */
export function similarity(h: History, a: number, b: number, w: number, stride: number): number {
  const { buf, mask } = h; let ab = 0, e = 1e-12;
  for (let i = 1; i <= w; i += stride) { const x = buf[(a - i) & mask], y = buf[(b - i) & mask]; ab += x * y; e += x * x + y * y; }
  return (2 * ab) / e;
}

/** Offset (-0.5..0.5) of the summit of a parabola through three neighbours, b being the largest. */
export const summit = (a: number, b: number, c: number) => { const d = a - 2 * b + c; return d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d)) : 0; };
