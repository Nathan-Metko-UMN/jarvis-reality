import { DRUM_LANES, type DrumName, type Drums, type Transport } from '../../core/types';
import { STYLE_NAMES, fillPattern, styleIndex, styleSwing } from './patterns';
import type { RhythmTransport } from './transport';
import { VARIATIONS, renderVoice } from './voices';

/** Mix position of each voice: level (mono ones lose 3 dB in the panner), pan, velocity-to-brightness floor in Hz (full velocity is unfiltered). */
const MIX: Record<DrumName, [level: number, pan: number, dark: number]> = {
  kick: [1.25, 0, 900], snare: [0.62, 0, 2200], hat: [0.3, 0.22, 7000], openHat: [0.3, 0.22, 6500],
  clap: [0.55, -0.12, 1800], tom: [0.82, -0.25, 700], rim: [0.55, 0.3, 1800], crash: [0.34, -0.2, 5000],
};
/** Voices that cut each other: closed hat stops the open one, and a new kick stops the tail of the last. */
const CHOKES: Partial<Record<DrumName, readonly DrumName[]>> = { hat: ['openHat', 'hat'], openHat: ['openHat', 'hat'], kick: ['kick'], crash: ['crash'] };
const RELEASE = 0.012;

interface Voice { name: DrumName; src: AudioBufferSourceNode; amp: GainNode; when: number; sequenced: boolean; cue: Cue | null }
interface Cue { timer: ReturnType<typeof setTimeout> }

export interface DrumsExt extends Drums {
  /** 0 = straight, 1 = full triplet swing on the off 16ths. generate() sets the style's own value. */
  swing: number;
  dispose(): void;
}

export function createDrums(ctx: BaseAudioContext, transport: Transport, liveOut: AudioNode, beatOut: AudioNode): DrumsExt {
  const buffers = {} as Record<DrumName, AudioBuffer[]>;
  for (const name of DRUM_LANES) buffers[name] = Array.from({ length: VARIATIONS }, (_, v) => {
    const ch = renderVoice(name, v, ctx.sampleRate), b = ctx.createBuffer(ch.length, ch[0].length, ctx.sampleRate);
    ch.forEach((c, i) => b.copyToChannel(c as Float32Array<ArrayBuffer>, i));
    return b;
  });
  const strips = (out: AudioNode) => Object.fromEntries(DRUM_LANES.map(name => {
    const p = new StereoPannerNode(ctx, { pan: MIX[name][1] });
    p.connect(out);
    return [name, p];
  })) as Record<DrumName, StereoPannerNode>;
  const live = strips(liveOut), beat = strips(beatOut);
  const turn = Object.fromEntries(DRUM_LANES.map(n => [n, 0])) as Record<DrumName, number>;
  const voices = new Set<Voice>();
  const subs = new Set<(name: DrumName, velocity: number) => void>();
  const cues = new Set<Cue>();
  const pattern = DRUM_LANES.map(() => new Float32Array(16));
  let playing = false, swing = 0, disposed = false;

  const announce = (name: DrumName, velocity: number, when: number): Cue | null => {
    if (!subs.size) return null;
    const wait = (when - ctx.currentTime + ((ctx as AudioContext).outputLatency || 0)) * 1000;
    if (wait < 4) { for (const s of subs) s(name, velocity); return null; }
    const cue: Cue = { timer: setTimeout(() => { cues.delete(cue); for (const s of subs) s(name, velocity); }, wait) };
    cues.add(cue);
    return cue;
  };
  const release = (v: Voice, at: number) => {
    v.amp.gain.setTargetAtTime(0, at, RELEASE / 3);
    v.src.stop(at + RELEASE * 2);
  };
  const play = (name: DrumName, velocity: number, when: number, sequenced: boolean) => {
    const vel = Math.min(1, Math.max(0, velocity)), now = ctx.currentTime;
    if (!(vel > 0.005) || disposed) return;
    const at = Math.max(when, now), [level, , dark] = MIX[name];
    const cut = CHOKES[name];
    if (cut) for (const v of voices) if (v.when <= at && cut.includes(v.name)) release(v, at);
    const src = new AudioBufferSourceNode(ctx, { buffer: buffers[name][turn[name]] });
    turn[name] = (turn[name] + 1) % VARIATIONS;
    const amp = new GainNode(ctx, { gain: level * vel ** 1.4 });
    let head: AudioNode = src;
    if (vel < 0.9) {
      const lp = new BiquadFilterNode(ctx, { type: 'lowpass', Q: 0, frequency: Math.min(ctx.sampleRate * 0.45, dark * (19000 / dark) ** (vel / 0.9)) });
      head.connect(lp); head = lp;
    }
    head.connect(amp).connect((sequenced ? beat : live)[name]);
    const voice: Voice = { name, src, amp, when: at, sequenced, cue: null };
    voices.add(voice);
    src.onended = () => { voices.delete(voice); src.disconnect(); if (head !== src) head.disconnect(); amp.disconnect(); };
    src.start(at);
    voice.cue = announce(name, vel, at);
  };
  /** Takes back hits that were scheduled ahead but have not sounded yet. */
  const cancelAhead = () => {
    const now = ctx.currentTime;
    for (const v of voices) if (v.sequenced && v.when > now) {
      v.src.stop(0); v.amp.disconnect();
      if (v.cue) { clearTimeout(v.cue.timer); cues.delete(v.cue); }
      voices.delete(v);
    }
  };
  const offStep = transport.onStep((step, when) => {
    if (!playing) return;
    const s = step % 16, t = s & 1 ? when + swing * (15 / transport.bpm) / 3 : when;
    for (let lane = 0; lane < 8; lane++) { const v = pattern[lane][s]; if (v > 0) play(DRUM_LANES[lane], v, t, true); }
  });
  const offChange = (transport as Partial<RhythmTransport>).onChange?.(e => { if (e === 'stop') cancelAhead(); });

  return {
    pattern, styles: STYLE_NAMES,
    hit(name, velocity, quantize = false) {
      let when = 0;
      if (quantize && transport.running) {
        const next = transport.nextSixteenth(), step = 15 / transport.bpm;
        if (next - ctx.currentTime <= step / 2) when = next;
      }
      play(name, velocity, when, false);
    },
    setStep(lane, step, velocity) {
      if (pattern[lane] && step >= 0 && step < 16) pattern[lane][Math.floor(step)] = Math.min(1, Math.max(0, velocity || 0));
    },
    generate(density, style) { const i = styleIndex(style); fillPattern(pattern, density, i); swing = styleSwing(i); },
    clear() { for (const l of pattern) l.fill(0); },
    get swing() { return swing; },
    set swing(v) { swing = Math.min(1, Math.max(0, v || 0)); },
    get playing() { return playing; },
    set playing(v) {
      if (v === playing) return;
      playing = v;
      if (v) transport.start(); else cancelAhead();
    },
    get step() { return playing && transport.running ? Math.floor(transport.positionBars() * 16 + 1e-6) % 16 : -1; },
    onHit(cb) { subs.add(cb); return () => { subs.delete(cb); }; },
    dispose() {
      disposed = true; playing = false;
      offStep(); offChange?.();
      for (const c of cues) clearTimeout(c.timer);
      for (const v of voices) { v.src.onended = null; v.src.stop(0); v.src.disconnect(); v.amp.disconnect(); }
      voices.clear(); cues.clear(); subs.clear();
      for (const s of [live, beat]) for (const n of DRUM_LANES) s[n].disconnect();
    },
  };
}
