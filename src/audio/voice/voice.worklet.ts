import { CARRIERS, HARMONIES, OFF, SCALE_NAMES, VOICE_PARAMS, type VoiceStatus } from './params';
import { VoiceCore, defaultControls } from './core';

declare const sampleRate: number;
declare class AudioWorkletProcessor { readonly port: MessagePort }
declare function registerProcessor(name: string, ctor: unknown): void;

registerProcessor('jr-voice', class extends AudioWorkletProcessor {
  static parameterDescriptors = VOICE_PARAMS;
  private readonly core = new VoiceCore(sampleRate);
  private readonly c = defaultControls();
  private readonly status: VoiceStatus = { level: 0, midi: 0, howling: false };
  private tick = 0; private alive = true;
  constructor() { super(); this.port.onmessage = () => { this.alive = false; }; }

  process(inputs: Float32Array[][], outputs: Float32Array[][], p: Record<string, Float32Array>) {
    const { c, core, status } = this, [l, r] = outputs[0];
    c.dry = p.dry[0]; c.pitch = p.pitch[0]; c.formant = p.formant[0]; c.harmonyLevel = p.harmonyLevel[0]; c.tune = p.tune[0];
    c.key = p.key[0]; c.scale = SCALE_NAMES[p.scale[0]]; c.vocoder = p.vocoder[0]; c.freeze = p.freeze[0];
    c.harmonyCount = list(p, 'h', HARMONIES, c.harmonies); c.carrierCount = list(p, 'c', CARRIERS, c.carrier);
    core.process(inputs[0][0] ?? null, l, r, l.length, c);
    if (++this.tick % 8 === 0) { status.level = core.level; status.midi = core.midi; status.howling = core.howling; this.port.postMessage(status); }
    return this.alive;
  }
});

const KEYS: Record<string, readonly string[]> = {
  h: Array.from({ length: HARMONIES }, (_, i) => 'h' + i), c: Array.from({ length: CARRIERS }, (_, i) => 'c' + i),
};
/** Collects the used entries of a numbered parameter group. */
function list(p: Record<string, Float32Array>, group: 'h' | 'c', size: number, out: Float32Array): number {
  let n = 0;
  for (let i = 0; i < size; i++) { const v = p[KEYS[group][i]][0]; if (v !== OFF) out[n++] = v; }
  return n;
}
