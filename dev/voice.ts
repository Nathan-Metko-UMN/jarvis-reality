// Hand-operated bench for the voice instrument, also driven by dev/voice-check.mjs.
import { createVoiceInput, loadVoiceWorklets } from '../src/audio/voice';
import type { VoiceParams } from '../src/core/types';
import { noteName } from '../src/core/scales';

const ctx = new AudioContext({ latencyHint: 'interactive' });
const out = new GainNode(ctx), reverb = new GainNode(ctx), delay = new GainNode(ctx);
out.connect(ctx.destination);
const voice = createVoiceInput(ctx, out, reverb, delay);
const params = { dry: 1, pitch: 0, formant: 0, harmonies: [4, 7], harmonyLevel: 0, tune: 0, key: 9, scale: 'minorPentatonic', vocoder: 0, carrier: [45, 52, 57, 60, 64], freeze: 0, delay: 0, reverb: 0 } satisfies VoiceParams as VoiceParams;
const set = (p: Partial<VoiceParams>) => { Object.assign(params, p); voice.set(params); };
set({});

const TAP = `registerProcessor('tap',class extends AudioWorkletProcessor{process(i){const x=i[0];if(x[0])this.port.postMessage([x[0].slice(),(x[1]??x[0]).slice()]);return true}})`;
/** Records a node for some seconds. */
async function record(node: AudioNode, seconds: number): Promise<{ l: Float32Array; r: Float32Array }> {
  await tapReady;
  const tap = new AudioWorkletNode(ctx, 'tap', { numberOfOutputs: 0, channelCount: 2, channelCountMode: 'explicit' }), n = Math.round(seconds * ctx.sampleRate), l = new Float32Array(n), r = new Float32Array(n); let at = 0;
  await new Promise<void>(done => {
    tap.port.onmessage = e => { const [a, b] = e.data as Float32Array[], m = Math.min(a.length, n - at); l.set(a.subarray(0, m), at); r.set(b.subarray(0, m), at); at += m; if (at >= n) done(); };
    node.connect(tap);
  });
  node.disconnect(tap); return { l, r };
}
const tapReady = ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([TAP], { type: 'text/javascript' })));

/** The processor alone, faster than real time: returns its output and the seconds of work per second of sound. */
async function offline(input: Float32Array, values: Record<string, number>) {
  const o = new OfflineAudioContext(2, input.length, ctx.sampleRate); await loadVoiceWorklets(o);
  const node = new AudioWorkletNode(o, 'jr-voice', { outputChannelCount: [2], parameterData: values }), buffer = new AudioBuffer({ length: input.length, sampleRate: ctx.sampleRate });
  buffer.copyToChannel(input as Float32Array<ArrayBuffer>, 0); const s = new AudioBufferSourceNode(o, { buffer }); s.connect(node).connect(o.destination); s.start();
  const t = performance.now(), b = await o.startRendering();
  return { l: b.getChannelData(0), load: (performance.now() - t) / 1000 / b.duration };
}

const $ = (id: string) => document.getElementById(id)!;
$('start').onclick = () => { void ctx.resume(); void voice.start(); };
$('stop').onclick = () => voice.stop();
const sliders: [keyof VoiceParams, number, number, number][] = [['dry', 0, 1, 0.01], ['pitch', -24, 24, 0.1], ['formant', -1, 1, 0.01], ['tune', 0, 1, 0.01], ['harmonyLevel', 0, 1, 0.01], ['vocoder', 0, 1, 0.01], ['freeze', 0, 1, 0.01]];
for (const [key, min, max, step] of sliders) {
  const label = document.createElement('label'), input = document.createElement('input'), value = document.createElement('span');
  Object.assign(input, { type: 'range', min, max, step }); input.value = String(params[key]);
  const show = () => { value.textContent = input.value; }; show();
  input.oninput = () => { set({ [key]: +input.value }); show(); };
  label.append(key, input, value); $('controls').append(label);
}
(function draw() {
  requestAnimationFrame(draw);
  $('state').textContent = `${voice.state}${voice.pitch ? '   ' + noteName(voice.pitch) : ''}${voice.feedback ? '   feedback: use headphones' : ''}`;
  $('bar').style.width = `${voice.level * 450}px`;
})();
Object.assign(window, { bench: { ctx, out, reverb, delay, voice, set, record, offline } });
