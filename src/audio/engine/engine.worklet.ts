import { StretchVoice, type StretchControls } from './dsp/stretch';
import { HarmonicBank, PARTIALS, type HarmonicControls } from './dsp/harmonics';
import { GrainPlayer, type GrainControls } from './dsp/grain';
import { ChordBank, type ChordControls } from './dsp/chord';
import { PluckBank } from './dsp/pluck';
import { Crusher, FrequencyShifter, Riser, Strip } from './dsp/effects';
import { Limiter } from './dsp/limiter';
import { PcmWriter, Ring } from './dsp/record';
import type { GrainBuffer } from './dsp/grainbuffer';

declare const sampleRate: number;
declare class AudioWorkletProcessor { readonly port: MessagePort }
declare function registerProcessor(name: string, ctor: unknown): void;

type P = Record<string, Float32Array>;
/** [name, default, min, max] */
type Desc = [string, number, number, number];
const params = (d: Desc[]) => d.map(([name, defaultValue, minValue, maxValue]) => ({ name, defaultValue, minValue, maxValue, automationRate: 'k-rate' }));

const ZERO = new Float32Array(4096);
let pairL: Float32Array = ZERO, pairR: Float32Array = ZERO;
/** Reads a stereo input into pairL/pairR; an unconnected input reads as silence. */
function read(input: Float32Array[]) {
  pairL = input.length ? input[0] : ZERO;
  pairR = input.length > 1 ? input[1] : pairL;
}

registerProcessor('jr-stretch', class extends AudioWorkletProcessor {
  static parameterDescriptors = params([['gate', 0, 0, 1], ['freq', 220, 20, 8000], ['level', 0, 0, 1], ['tension', 0, 0, 1],
    ['brightness', 0.5, 0, 1], ['fm', 0, 0, 1], ['vibrato', 0, 0, 1], ['unison', 0.3, 0, 1], ['pan', 0, -1, 1]]);
  v = new StretchVoice(sampleRate);
  c: StretchControls = { gate: 0, freq: 220, level: 0, tension: 0, brightness: 0, fm: 0, vibrato: 0, unison: 0, pan: 0 };
  process(_i: Float32Array[][], o: Float32Array[][], p: P) {
    const c = this.c;
    c.gate = p.gate[0]; c.freq = p.freq[0]; c.level = p.level[0]; c.tension = p.tension[0]; c.brightness = p.brightness[0];
    c.fm = p.fm[0]; c.vibrato = p.vibrato[0]; c.unison = p.unison[0]; c.pan = p.pan[0];
    this.v.process(o[0][0], o[0][1], o[0][0].length, c);
    return true;
  }
});

const PART_NAMES = Array.from({ length: PARTIALS }, (_, i) => 'p' + i);
registerProcessor('jr-harmonics', class extends AudioWorkletProcessor {
  static parameterDescriptors = params([['gate', 0, 0, 1], ['root', 110, 16, 4000], ['stretch', 1, 0.2, 3], ['level', 0, 0, 1],
    ['shimmer', 0, 0, 1], ['pan', 0, -1, 1], ...PART_NAMES.map((n): Desc => [n, 0, 0, 1])]);
  h = new HarmonicBank(sampleRate); parts = new Float32Array(PARTIALS);
  c: HarmonicControls = { gate: 0, root: 110, stretch: 1, level: 0, shimmer: 0, pan: 0, partials: this.parts };
  process(_i: Float32Array[][], o: Float32Array[][], p: P) {
    const c = this.c;
    c.gate = p.gate[0]; c.root = p.root[0]; c.stretch = p.stretch[0]; c.level = p.level[0]; c.shimmer = p.shimmer[0]; c.pan = p.pan[0];
    for (let i = 0; i < PARTIALS; i++) this.parts[i] = p[PART_NAMES[i]][0];
    this.h.process(o[0][0], o[0][1], o[0][0].length, c);
    return true;
  }
});

registerProcessor('jr-grain', class extends AudioWorkletProcessor {
  static parameterDescriptors = params([['gate', 0, 0, 1], ['position', 0.5, 0, 1], ['speed', 1, -4, 4], ['pitch', 0, -24, 24],
    ['size', 0.1, 0.02, 0.4], ['spray', 0, 0, 1], ['level', 0, 0, 1]]);
  g = new GrainPlayer(sampleRate); tick = 0;
  c: GrainControls = { gate: 0, position: 0, speed: 1, pitch: 0, size: 0.1, spray: 0, level: 0 };
  constructor() { super(); this.port.onmessage = (e: MessageEvent<GrainBuffer>) => this.g.setBuffer(e.data); }
  process(_i: Float32Array[][], o: Float32Array[][], p: P) {
    const c = this.c;
    c.gate = p.gate[0]; c.position = p.position[0]; c.speed = p.speed[0]; c.pitch = p.pitch[0]; c.size = p.size[0]; c.spray = p.spray[0]; c.level = p.level[0];
    if (this.g.process(o[0][0], o[0][1], o[0][0].length, c) && ++this.tick % 12 === 0) this.port.postMessage(this.g.playhead);
    return true;
  }
});

export type PluckMessage =
  | { t: 'pluck'; id: number; freq: number; velocity: number; position: number; tone: number; pan: number; decay: number }
  | { t: 'bend'; id: number; freq: number } | { t: 'mute'; id: number };
registerProcessor('jr-pluck', class extends AudioWorkletProcessor {
  b = new PluckBank(sampleRate);
  constructor() {
    super();
    this.port.onmessage = ({ data: m }: MessageEvent<PluckMessage>) => {
      if (m.t === 'pluck') this.b.pluck(m.id, m.freq, m.velocity, m.position, m.tone, m.pan, m.decay);
      else if (m.t === 'bend') this.b.bend(m.id, m.freq); else this.b.mute(m.id);
    };
  }
  process(_i: Float32Array[][], o: Float32Array[][]) { this.b.process(o[0][0], o[0][1], o[0][0].length); return true; }
});

/** Notes arrive as a message (null = let it ring out), everything continuous as parameters. */
registerProcessor('jr-chord', class extends AudioWorkletProcessor {
  static parameterDescriptors = params([['level', 0, 0, 1], ['brightness', 0.5, 0, 1], ['attack', 0, 0, 1], ['motion', 0, 0, 1], ['pan', 0, -1, 1]]);
  b = new ChordBank(sampleRate); c: ChordControls = { level: 0, brightness: 0.5, attack: 0, motion: 0, pan: 0 };
  constructor() { super(); this.port.onmessage = (e: MessageEvent<number[] | null>) => this.b.setNotes(e.data); }
  process(_i: Float32Array[][], o: Float32Array[][], p: P) {
    const c = this.c;
    c.level = p.level[0]; c.brightness = p.brightness[0]; c.attack = p.attack[0]; c.motion = p.motion[0]; c.pan = p.pan[0];
    this.b.process(o[0][0], o[0][1], o[0][0].length, c);
    return true;
  }
});

registerProcessor('jr-shift', class extends AudioWorkletProcessor {
  static parameterDescriptors = params([['hz', 0, -8000, 8000]]);
  s = new FrequencyShifter(sampleRate);
  process(i: Float32Array[][], o: Float32Array[][], p: P) {
    read(i[0]); const n = o[0][0].length;
    this.s.process(pairL.length === n ? pairL : ZERO.subarray(0, n), pairR.length === n ? pairR : ZERO.subarray(0, n), o[0][0], o[0][1], n, p.hz[0]);
    return true;
  }
});

registerProcessor('jr-crush', class extends AudioWorkletProcessor {
  static parameterDescriptors = params([['amount', 0, 0, 1]]);
  s = new Crusher(sampleRate);
  process(i: Float32Array[][], o: Float32Array[][], p: P) {
    read(i[0]); this.s.process(pairL, pairR, o[0][0], o[0][1], o[0][0].length, p.amount[0]);
    return true;
  }
});

registerProcessor('jr-strip', class extends AudioWorkletProcessor {
  static parameterDescriptors = params([['filter', 0.5, 0, 1], ['resonance', 0, 0, 1], ['width', 0.35, 0, 1]]);
  s = new Strip(sampleRate);
  process(i: Float32Array[][], o: Float32Array[][], p: P) {
    read(i[0]); this.s.process(pairL, pairR, o[0][0], o[0][1], o[0][0].length, p.filter[0], p.resonance[0], p.width[0]);
    return true;
  }
});

registerProcessor('jr-riser', class extends AudioWorkletProcessor {
  static parameterDescriptors = params([['amount', 0, 0, 1], ['beat', 0, 0, 1], ['bps', 1.7, 0.2, 8]]);
  s = new Riser(sampleRate);
  process(_i: Float32Array[][], o: Float32Array[][], p: P) {
    this.s.process(o[0][0], o[0][1], o[0][0].length, p.amount[0], p.beat[0], p.bps[0]);
    return true;
  }
});

registerProcessor('jr-limiter', class extends AudioWorkletProcessor {
  s = new Limiter(sampleRate);
  process(i: Float32Array[][], o: Float32Array[][]) {
    read(i[0]); this.s.process(pairL, pairR, o[0][0], o[0][1], o[0][0].length);
    return true;
  }
});

/** Always-running history of the pre-FX mix. Destination arrays travel with the request, so nothing is allocated here. */
registerProcessor('jr-ring', class extends AudioWorkletProcessor {
  ring = new Ring(Math.round(sampleRate * 12));
  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<{ id: number; l: Float32Array; r: Float32Array }>) => {
      const { id, l, r } = e.data, n = this.ring.read(l, r);
      this.port.postMessage({ id, n, l, r }, [l.buffer, r.buffer]);
    };
  }
  process(i: Float32Array[][], o: Float32Array[][]) {
    const x = i[0]; this.ring.write(x[0] ?? null, x[1] ?? null, o[0][0].length);
    return true;
  }
});

registerProcessor('jr-wav', class extends AudioWorkletProcessor {
  pcm: PcmWriter | null = null;
  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<'start' | 'stop'>) => {
      if (e.data === 'start') this.pcm = new PcmWriter(16384, (c) => this.port.postMessage(c, [c.buffer]));
      else { this.pcm?.flush(); this.port.postMessage({ frames: this.pcm?.frames ?? 0 }); this.pcm = null; }
    };
  }
  process(i: Float32Array[][], o: Float32Array[][]) {
    if (this.pcm) { read(i[0]); this.pcm.write(pairL, pairR, o[0][0].length); }
    return true;
  }
});
