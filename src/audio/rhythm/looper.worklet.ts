import { LOOP_TRACKS } from '../../core/types';
import { LooperCore, type LooperCommand } from './looperCore';

declare const sampleRate: number;
declare const currentFrame: number;
declare class AudioWorkletProcessor { readonly port: MessagePort }
declare function registerProcessor(name: string, cls: new () => AudioWorkletProcessor): void;

class LooperProcessor extends AudioWorkletProcessor {
  private readonly core = new LooperCore(sampleRate, LOOP_TRACKS, (e, transfer) => this.port.postMessage(e, transfer ?? []));
  private readonly silence = new Float32Array(128);
  private alive = true;
  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<LooperCommand>) => {
      if (e.data.t === 'dispose') { this.alive = false; return; }
      this.core.now = Math.max(this.core.now, currentFrame);
      this.core.handle(e.data);
    };
  }
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const i = inputs[0], o = outputs[0];
    const l = i[0] ?? this.silence;
    this.core.process(l, i[1] ?? l, o[0], o[1], o[0].length, currentFrame);
    return this.alive;
  }
}
registerProcessor('jarvis-looper', LooperProcessor);
