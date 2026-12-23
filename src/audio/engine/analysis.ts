import type { AudioAnalysis, Transport } from '../../core/types';
import { damp } from '../../core/math';

const BANDS = 64, LO = 40, HI = 16000;
const FLOOR_DB = -70, RANGE_DB = 52;

/** Two FFT sizes: a long one resolves the bass, a short one keeps the highs snappy. */
export class Analyser {
  readonly out: AudioAnalysis = {
    bands: new Float32Array(BANDS), waveform: new Float32Array(512), level: 0, bass: 0, mid: 0, treble: 0,
    beatPhase: 0, barPhase: 0, beat: false,
  };
  private long: AnalyserNode; private short: AnalyserNode;
  private fLong: Float32Array<ArrayBuffer>; private fShort: Float32Array<ArrayBuffer>; private time: Float32Array<ArrayBuffer>;
  private tilt = new Float32Array(BANDS); private agc = 1; private lastBeat = NaN; private edges = new Float64Array(BANDS + 1);

  constructor(private ctx: BaseAudioContext, source: AudioNode) {
    this.long = ctx.createAnalyser(); this.long.fftSize = 4096; this.long.smoothingTimeConstant = 0;
    this.short = ctx.createAnalyser(); this.short.fftSize = 2048; this.short.smoothingTimeConstant = 0;
    source.connect(this.long); source.connect(this.short);
    this.fLong = new Float32Array(2048); this.fShort = new Float32Array(1024); this.time = new Float32Array(2048);
    for (let i = 0; i <= BANDS; i++) this.edges[i] = LO * (HI / LO) ** (i / BANDS);
    // Summing power per log band already lifts noise 3 dB/octave; music still falls off faster than that.
    for (let i = 0; i < BANDS; i++) this.tilt[i] = 2.6 * Math.log2(Math.sqrt(this.edges[i] * this.edges[i + 1]) / 150);
  }

  update(dt: number, transport: Transport, latency: number) {
    const { out, edges } = this, t = this.ctx.currentTime - latency;
    this.long.getFloatFrequencyData(this.fLong); this.short.getFloatFrequencyData(this.fShort);
    this.short.getFloatTimeDomainData(this.time);

    let peak = 0;
    const up = damp(38, dt), down = damp(7.5, dt);
    for (let b = 0; b < BANDS; b++) {
      const useLong = edges[b] < 700, f = useLong ? this.fLong : this.fShort, hz = this.ctx.sampleRate / 2 / f.length;
      const a = edges[b] / hz, z = edges[b + 1] / hz;
      let p = 0;
      if (z - a < 1.5) { // narrower than the grid: interpolate between bins
        const c = (a + z) / 2, i = Math.floor(c), k = c - i;
        const d = f[i] + (f[Math.min(i + 1, f.length - 1)] - f[i]) * k; p = d > -140 ? 10 ** (d / 10) : 0;
      } else for (let i = Math.floor(a); i < z && i < f.length; i++) {
        const w = Math.min(i + 1, z) - Math.max(i, a); if (f[i] > -140) p += w * 10 ** (f[i] / 10);
      }
      const db = p > 0 ? 10 * Math.log10(p) + this.tilt[b] : -200;
      let v = (db - FLOOR_DB) / RANGE_DB; v = v < 0 ? 0 : v;
      if (v > peak) peak = v;
      v = Math.min(1, v * this.agc); v = v * v * (1.6 - 0.6 * v); // expand: valleys sink, peaks stand out
      const old = out.bands[b]; out.bands[b] = old + (v - old) * (v > old ? up : down);
      if (out.bands[b] < 1e-4) out.bands[b] = 0;
    }
    // Slow, gentle auto-gain so one quiet instrument still fills the visuals; silence stays silent.
    const want = peak > 0.25 ? Math.min(1.45, Math.max(0.8, 0.95 / peak)) : 1;
    this.agc += (want - this.agc) * damp(want < this.agc ? 3 : 0.5, dt);

    let sum = 0; const x = this.time;
    for (let i = 0; i < 2048; i += 2) sum += x[i] * x[i];
    const rms = Math.sqrt(sum / 1024), lvl = Math.min(1, rms * 2.7) ** 0.75;
    out.level += (lvl - out.level) * (lvl > out.level ? damp(30, dt) : damp(6, dt)); if (out.level < 1e-4) out.level = 0;
    // Start at a rising zero crossing: the drawn wave stands still for steady tones.
    let s = 0; for (let i = 1; i < 1023; i++) if (x[i - 1] <= 0 && x[i] > 0) { s = i; break; }
    for (let i = 0; i < 512; i++) out.waveform[i] = x[s + i * 2];
    const mean = (a: number, b: number) => { let m = 0; for (let i = a; i < b; i++) m += out.bands[i]; return m / (b - a); };
    out.bass = mean(0, 15); out.mid = mean(15, 44); out.treble = mean(44, BANDS);

    if (transport.running) {
      const bars = transport.positionBars(t), beats = bars * 4, n = Math.floor(beats);
      out.barPhase = bars - Math.floor(bars); out.beatPhase = beats - n;
      out.beat = n >= 0 && n !== this.lastBeat && !Number.isNaN(this.lastBeat); this.lastBeat = n;
    } else { out.beat = false; out.beatPhase = out.barPhase = 0; this.lastBeat = NaN; }
  }
  dispose() { this.long.disconnect(); this.short.disconnect(); }
}
