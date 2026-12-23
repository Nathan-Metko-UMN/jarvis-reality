import { Rand } from './common';

/** Stereo ring that always holds the most recent audio. */
export class Ring {
  private l: Float32Array; private r: Float32Array; private w = 0; private filled = 0;
  constructor(readonly frames: number) { this.l = new Float32Array(frames); this.r = new Float32Array(frames); }
  write(L: Float32Array | null, R: Float32Array | null, n: number) {
    const first = Math.min(n, this.frames - this.w);
    if (L) {
      const S = R ?? L;
      for (let i = 0; i < first; i++) { this.l[this.w + i] = L[i]; this.r[this.w + i] = S[i]; }
      for (let i = first; i < n; i++) { this.l[i - first] = L[i]; this.r[i - first] = S[i]; }
    } else {
      this.l.fill(0, this.w, this.w + first); this.r.fill(0, this.w, this.w + first);
      if (n > first) { this.l.fill(0, 0, n - first); this.r.fill(0, 0, n - first); }
    }
    this.w = (this.w + n) % this.frames; this.filled = Math.min(this.frames, this.filled + n);
  }
  /** Copies the newest frames into the destinations; returns how many are valid (at their start). */
  read(L: Float32Array, R: Float32Array): number {
    const n = Math.min(L.length, this.filled), from = (this.w - n + this.frames) % this.frames;
    const a = Math.min(n, this.frames - from);
    L.set(this.l.subarray(from, from + a)); R.set(this.r.subarray(from, from + a));
    if (n > a) { L.set(this.l.subarray(0, n - a), a); R.set(this.r.subarray(0, n - a), a); }
    return n;
  }
}

/** Float stereo -> dithered interleaved 16-bit chunks. */
export class PcmWriter {
  private buf: Int16Array; private at = 0; private rnd = new Rand(3); frames = 0;
  constructor(private chunkFrames: number, private emit: (chunk: Int16Array) => void) { this.buf = new Int16Array(chunkFrames * 2); }
  write(L: Float32Array, R: Float32Array, n: number) {
    for (let i = 0; i < n; i++) {
      this.buf[this.at++] = this.q(L[i]); this.buf[this.at++] = this.q(R[i]);
      if (this.at === this.buf.length) { this.emit(this.buf); this.buf = new Int16Array(this.chunkFrames * 2); this.at = 0; }
    }
    this.frames += n;
  }
  private q(v: number): number {
    if (v === 0) return 0; // keep digital silence silent
    const x = Math.round(v * 32767 + this.rnd.next() - this.rnd.next());
    return x > 32767 ? 32767 : x < -32768 ? -32768 : x;
  }
  flush() { if (this.at) this.emit(this.buf.slice(0, this.at)); this.at = 0; }
}

export function wavHeader(frames: number, sampleRate: number, channels = 2): ArrayBuffer {
  const h = new ArrayBuffer(44), v = new DataView(h), bytes = Math.min(frames * channels * 2, 0xffffffff - 36);
  const s = (o: number, t: string) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  s(0, 'RIFF'); v.setUint32(4, 36 + bytes, true); s(8, 'WAVEfmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, channels, true); v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * channels * 2, true); v.setUint16(32, channels * 2, true); v.setUint16(34, 16, true);
  s(36, 'data'); v.setUint32(40, bytes, true);
  return h;
}
