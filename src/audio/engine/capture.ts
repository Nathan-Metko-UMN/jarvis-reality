import { makeGrainBuffer, trimSilence, type GrainBuffer } from './dsp/grainbuffer';
import { wavHeader } from './dsp/record';

/** Built-in texture for when there is nothing to freeze: open fifths with slow filter and beating motion. */
export async function renderPad(root: number, sampleRate: number, seconds = 5): Promise<GrainBuffer> {
  const ctx = new OfflineAudioContext(2, Math.round(seconds * sampleRate), sampleRate);
  const lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 700, Q: 1.2 });
  lp.frequency.setValueAtTime(500, 0);
  lp.frequency.exponentialRampToValueAtTime(3800, seconds * 0.45); lp.frequency.exponentialRampToValueAtTime(500, seconds);
  lp.connect(ctx.destination);
  const ratios = [0.5, 1, 1.5, 2, 3, 4];
  ratios.forEach((r, i) => [-1, 1].forEach((side) => {
    const o = new OscillatorNode(ctx, { type: i % 2 ? 'sawtooth' : 'triangle', frequency: root * r, detune: side * (4 + i * 1.7) });
    const g = new GainNode(ctx, { gain: 0.16 / (1 + i * 0.55) }), p = new StereoPannerNode(ctx, { pan: side * (0.2 + 0.12 * i) });
    o.connect(g).connect(p).connect(lp); o.start();
  }));
  // Airy top: gives grains something to sparkle with.
  [6, 8, 9].forEach((r, i) => {
    const o = new OscillatorNode(ctx, { frequency: root * r }), g = new GainNode(ctx, { gain: 0 });
    g.gain.setValueCurveAtTime(Float32Array.from({ length: 64 }, (_, k) => 0.035 * Math.sin((Math.PI * k) / 63 * (i + 2)) ** 2), 0, seconds);
    o.connect(g).connect(new StereoPannerNode(ctx, { pan: i - 1 })).connect(ctx.destination); o.start();
  });
  const b = await ctx.startRendering();
  return makeGrainBuffer(b.getChannelData(0), b.getChannelData(1), sampleRate);
}

export function grainFrom(l: Float32Array, r: Float32Array, sampleRate: number): GrainBuffer | null {
  const t = trimSilence(l, r, sampleRate);
  return t && makeGrainBuffer(t[0], t[1], sampleRate);
}

/** Collects PCM chunks; folds them into Blobs, which the browser can move out of memory to disk. */
export class WavFile {
  private parts: BlobPart[] = []; private loose: BlobPart[] = []; private looseBytes = 0;
  /** frames received so far */
  frames = 0;
  add(c: Int16Array<ArrayBuffer>) {
    this.loose.push(c); this.looseBytes += c.byteLength; this.frames += c.length >> 1;
    if (this.looseBytes > 4 << 20) { this.parts.push(new Blob(this.loose)); this.loose = []; this.looseBytes = 0; }
  }
  finish(sampleRate: number): Blob {
    return new Blob([wavHeader(this.frames, sampleRate), ...this.parts, ...this.loose], { type: 'audio/wav' });
  }
}
