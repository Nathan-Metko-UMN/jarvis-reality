import { Rand } from './dsp/common';
import { glide } from './params';

/** Lush synthetic hall: diffuse onset, a few early reflections, highs that die sooner than lows. */
export function makeImpulse(ctx: BaseAudioContext, seconds = 3.8): AudioBuffer {
  const sr = ctx.sampleRate, n = Math.round(sr * seconds), buf = ctx.createBuffer(2, n, sr);
  const pre = Math.round(sr * 0.014);
  for (let ch = 0; ch < 2; ch++) {
    const x = buf.getChannelData(ch), rnd = new Rand(101 + ch * 37);
    let lp = 0, lp2 = 0, env = 1; const dec = Math.exp(-6.2 / (seconds * 0.92 * sr));
    let k = 0.75; const kd = Math.exp(-2.1 / (seconds * 0.5 * sr));
    for (let i = pre; i < n; i++) {
      const t = (i - pre) / sr;
      env *= dec; k = 0.045 + (k - 0.045) * kd;
      lp += (rnd.bi() - lp) * k; lp2 += (lp - lp2) * Math.min(1, k * 2.2);
      x[i] = lp2 * env * (1 - Math.exp(-t / 0.022)) / Math.sqrt(k) * Math.min(1, (n - i) / (0.25 * sr));
    }
    for (let e = 0; e < 9; e++) x[pre + Math.round(sr * (0.004 + 0.0085 * e + 0.006 * rnd.next()))] += (rnd.next() > 0.5 ? 1 : -1) * 0.32 * 0.8 ** e;
  }
  return buf;
}

export class Reverb {
  private conv: ConvolverNode; private hp: BiquadFilterNode; private send: GainNode;
  constructor(private ctx: BaseAudioContext, input: AudioNode, output: AudioNode) {
    this.send = new GainNode(ctx, { gain: 0 });
    this.hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 170, Q: 0.5 });
    this.conv = new ConvolverNode(ctx, { buffer: makeImpulse(ctx) });
    input.connect(this.send).connect(this.hp).connect(this.conv).connect(output);
  }
  get input(): AudioNode { return this.hp; }
  set(v: number) { glide(this.ctx, this.send.gain, 1.5 * v ** 1.3, 0.05); }
  dispose() { this.send.disconnect(); this.hp.disconnect(); this.conv.disconnect(); this.conv.buffer = null; }
}

/** Dotted-eighth ping-pong echo, darker with every repeat. */
export class PingPong {
  private nodes: AudioNode[] = [];
  private send: GainNode; private fbA: GainNode; private fbB: GainNode; private dA: DelayNode; private dB: DelayNode;
  private bpm = 0;
  /** Extra send that bypasses the delay amount. */
  readonly input: GainNode;
  constructor(private ctx: BaseAudioContext, input: AudioNode, output: AudioNode, reverb: AudioNode) {
    const g = (gain: number) => { const n = new GainNode(ctx, { gain }); this.nodes.push(n); return n; };
    const delay = () => { const n = new DelayNode(ctx, { maxDelayTime: 2.5, delayTime: 0.45 }); this.nodes.push(n); return n; };
    const tone = (from: AudioNode) => {
      const lp = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 4600, Q: 0.3 }), hp = new BiquadFilterNode(ctx, { type: 'highpass', frequency: 220, Q: 0.3 });
      this.nodes.push(lp, hp); return from.connect(lp).connect(hp);
    };
    this.send = new GainNode(ctx, { gain: 0, channelCount: 1, channelCountMode: 'explicit' });
    this.input = new GainNode(ctx, { channelCount: 1, channelCountMode: 'explicit' }); this.nodes.push(this.send, this.input);
    this.fbA = g(0.3); this.fbB = g(0.3); this.dA = delay(); this.dB = delay();
    const merge = new ChannelMergerNode(ctx, { numberOfInputs: 2 }); this.nodes.push(merge);
    input.connect(this.send).connect(this.dA); this.input.connect(this.dA);
    const a = tone(this.dA), b = tone(this.dB);
    a.connect(this.fbA).connect(this.dB); b.connect(this.fbB).connect(this.dA);
    // A little crossfeed keeps the echoes from being hard-panned.
    const xa = g(0.25), xb = g(0.25);
    a.connect(merge, 0, 0); a.connect(xa).connect(merge, 0, 1); b.connect(merge, 0, 1); b.connect(xb).connect(merge, 0, 0);
    merge.connect(output); const wet = g(0.35); merge.connect(wet).connect(reverb);
  }
  set(v: number) {
    glide(this.ctx, this.send.gain, 0.85 * v ** 1.1, 0.04);
    const fb = 0.32 + 0.4 * v; glide(this.ctx, this.fbA.gain, fb, 0.05); glide(this.ctx, this.fbB.gain, fb, 0.05);
  }
  tempo(bpm: number) {
    if (Math.abs(bpm - this.bpm) < 0.01) return;
    const first = this.bpm === 0; this.bpm = bpm;
    const s = Math.min(2.4, (60 / bpm) * 0.75), t = this.ctx.currentTime;
    for (const d of [this.dA, this.dB]) first ? d.delayTime.setValueAtTime(s, t) : d.delayTime.setTargetAtTime(s, t, 0.12);
  }
  dispose() { for (const n of this.nodes) n.disconnect(); }
}

/** One-shot impact: pitch-diving sub, a thud and an airy tail. */
export class Impact {
  private noise: AudioBuffer;
  constructor(private ctx: BaseAudioContext, private out: AudioNode) {
    const n = Math.round(ctx.sampleRate * 2), rnd = new Rand(55);
    this.noise = ctx.createBuffer(2, n, ctx.sampleRate);
    for (let c = 0; c < 2; c++) { const x = this.noise.getChannelData(c); for (let i = 0; i < n; i++) x[i] = rnd.bi(); }
  }
  fire(strength: number, t: number) {
    const { ctx } = this, live: AudioNode[] = [];
    const env = (peak: number, attack: number, tau: number) => {
      const g = new GainNode(ctx, { gain: 0 }); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(peak, t + attack);
      g.gain.setTargetAtTime(0, t + attack, tau); g.connect(this.out); live.push(g); return g;
    };
    const sub = new OscillatorNode(ctx, { type: 'sine', frequency: 130 });
    sub.frequency.setValueAtTime(130, t); sub.frequency.exponentialRampToValueAtTime(46, t + 0.16); sub.frequency.exponentialRampToValueAtTime(31, t + 1.6);
    sub.connect(env(0.85 * strength, 0.004, 0.42));
    const body = new AudioBufferSourceNode(ctx, { buffer: this.noise }), lp = new BiquadFilterNode(ctx, { type: 'lowpass', Q: 0.8, frequency: 2600 });
    lp.frequency.setValueAtTime(2600, t); lp.frequency.exponentialRampToValueAtTime(90, t + 0.35);
    body.connect(lp).connect(env(0.75 * strength, 0.003, 0.11));
    const air = new AudioBufferSourceNode(ctx, { buffer: this.noise, loop: true, playbackRate: 0.93 }), bp = new BiquadFilterNode(ctx, { type: 'bandpass', Q: 0.5, frequency: 5200 });
    bp.frequency.setValueAtTime(6500, t); bp.frequency.exponentialRampToValueAtTime(900, t + 1.8);
    air.connect(bp).connect(env(0.22 * strength, 0.006, 0.38));
    live.push(sub, body, lp, air, bp);
    for (const s of [sub, body, air]) s.start(t);
    body.stop(t + 1.2); air.stop(t + 3.2); sub.stop(t + 4.2);
    sub.onended = () => { for (const n of live) n.disconnect(); };
  }
}
