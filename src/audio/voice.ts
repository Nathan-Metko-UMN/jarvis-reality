import type { VoiceInput } from '../core/types';
import { CARRIERS, HARMONIES, OFF, SCALE_NAMES, VOICE_PARAMS, type VoiceStatus } from './voice/params';
import workletUrl from './voice/voice.worklet.ts?worker&url';

const loaded = new WeakMap<BaseAudioContext, Promise<void>>();
/** Loads the voice processor into a context; repeated calls share one load, a failed one is retried. */
export function loadVoiceWorklets(ctx: BaseAudioContext): Promise<void> {
  let p = loaded.get(ctx);
  if (!p) {
    loaded.set(ctx, (p = ctx.audioWorklet.addModule(workletUrl)));
    p.catch(() => loaded.delete(ctx));
  }
  return p;
}

export interface VoiceInputExt extends VoiceInput {
  /** True while the output is ducked because the speakers feed back into the microphone (hint: use headphones). */
  readonly feedback: boolean;
  dispose(): void;
}

const num = (v: number, lo: number, hi: number, fallback: number) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);
const FADE = 0.03;

function failure(err: unknown): VoiceInput['state'] {
  const name = (err as DOMException | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  return name === 'NotFoundError' || name === 'OverconstrainedError' ? 'no-mic' : 'error';
}

async function openMic(deviceId: string): Promise<MediaStream> {
  const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1, latency: 0 } as MediaTrackConstraints;
  if (!deviceId) return navigator.mediaDevices.getUserMedia({ audio });
  try { return await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: deviceId } } }); }
  catch (err) {
    if (failure(err) !== 'no-mic') throw err; // the chosen microphone is not plugged in: use the default one
    return navigator.mediaDevices.getUserMedia({ audio });
  }
}

/** The singer's voice as an instrument. Opens the microphone only between start() and stop(). */
export function createVoiceInput(ctx: AudioContext, out: AudioNode, reverbSend: AudioNode, delaySend: AudioNode): VoiceInputExt {
  const reverb = new GainNode(ctx, { gain: 0 }), delay = new GainNode(ctx, { gain: 0 });
  reverb.connect(reverbSend); delay.connect(delaySend);
  // Wanted values, in the order of VOICE_PARAMS; they outlive the audio node.
  const values = new Float64Array(VOICE_PARAMS.map(p => p.defaultValue));
  let params: AudioParam[] = [], sendR = 0, sendD = 0;
  let state: VoiceInput['state'] = 'off', device = '', attempt = 0;
  let level = 0, midi = 0, feedback = false;
  let live: { stream: MediaStream; close(): void } | null = null;

  const put = (i: number, v: number) => { if (values[i] !== v) { values[i] = v; if (params.length) params[i].value = v; } };
  const release = () => {
    attempt++; live?.close(); live = null; params = [];
    level = midi = 0; feedback = false;
  };

  function connect(stream: MediaStream) {
    const source = ctx.createMediaStreamSource(stream), fade = new GainNode(ctx, { gain: 0 });
    const node = new AudioWorkletNode(ctx, 'jr-voice', {
      numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 1, channelCountMode: 'explicit', channelInterpretation: 'speakers',
      parameterData: Object.fromEntries(VOICE_PARAMS.map((p, i) => [p.name, values[i]])),
    });
    params = VOICE_PARAMS.map(p => node.parameters.get(p.name)!);
    source.connect(node).connect(fade); fade.connect(out); fade.connect(reverb); fade.connect(delay);
    fade.gain.setTargetAtTime(1, ctx.currentTime, FADE / 3);
    node.port.onmessage = (e: MessageEvent<VoiceStatus>) => { ({ level, midi, howling: feedback } = e.data); };
    const [track] = stream.getAudioTracks();
    const lost = () => { release(); state = 'no-mic'; };
    const broken = () => { release(); state = 'error'; };
    track.addEventListener('ended', lost); node.addEventListener('processorerror', broken);
    live = {
      stream,
      close() {
        track.removeEventListener('ended', lost); node.removeEventListener('processorerror', broken);
        for (const t of stream.getTracks()) t.stop();
        source.disconnect(); node.port.onmessage = null;
        fade.gain.cancelScheduledValues(ctx.currentTime); fade.gain.setTargetAtTime(0, ctx.currentTime, FADE / 3);
        setTimeout(() => { node.port.postMessage('stop'); node.disconnect(); fade.disconnect(); }, FADE * 3000);
      },
    };
  }

  const self: VoiceInputExt = {
    get state() { return state; },
    get level() { return level; },
    get pitch() { return midi; },
    get feedback() { return feedback; },

    async start(deviceId = '') {
      if ((state === 'on' || state === 'starting') && deviceId === device) return;
      release();
      const mine = attempt;
      state = 'starting'; device = deviceId;
      let stream: MediaStream | null = null;
      try {
        if (!navigator.mediaDevices) throw new Error('no media devices');
        [, stream] = await Promise.all([loadVoiceWorklets(ctx), openMic(deviceId).then(s => {
          // Stopped or restarted while the permission prompt was open: let go at once.
          if (mine !== attempt) { for (const t of s.getTracks()) t.stop(); return null; }
          return (stream = s);
        })]);
        if (mine !== attempt || !stream) { for (const t of stream?.getTracks() ?? []) t.stop(); return; }
        connect(stream);
        state = 'on';
      } catch (err) {
        for (const t of stream?.getTracks() ?? []) t.stop();
        if (mine !== attempt) return;
        attempt++; // a microphone that arrives after this failure is released as well
        state = failure(err);
        if (state === 'error') console.error('voice', err);
      }
    },
    stop() { release(); state = 'off'; },

    set(p) {
      put(0, num(p.dry, 0, 1, 1)); put(1, num(p.pitch, -24, 24, 0)); put(2, num(p.formant, -1, 1, 0));
      put(3, num(p.harmonyLevel, 0, 1, 0)); put(4, num(p.tune, 0, 1, 0));
      put(5, ((Math.round(num(p.key, -120, 120, 0)) % 12) + 12) % 12); put(6, Math.max(0, SCALE_NAMES.indexOf(p.scale)));
      put(7, num(p.vocoder, 0, 1, 0)); put(8, num(p.freeze, 0, 1, 0));
      for (let i = 0; i < HARMONIES; i++) put(9 + i, i < p.harmonies.length ? num(p.harmonies[i], -36, 36, OFF) : OFF);
      for (let i = 0; i < CARRIERS; i++) put(9 + HARMONIES + i, i < p.carrier.length ? num(p.carrier[i], 12, 115, OFF) : OFF);
      const r = num(p.reverb, 0, 1, 0), d = num(p.delay, 0, 1, 0);
      if (r !== sendR) reverb.gain.setTargetAtTime((sendR = r), ctx.currentTime, 0.03);
      if (d !== sendD) delay.gain.setTargetAtTime((sendD = d), ctx.currentTime, 0.03);
    },

    async listInputs() {
      const all = (await navigator.mediaDevices?.enumerateDevices()) ?? [];
      return all.filter(d => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'communications').map((d, i) => ({ id: d.deviceId === 'default' ? '' : d.deviceId, label: d.label || `Microphone ${i + 1}` }));
    },
    dispose() { self.stop(); reverb.disconnect(); delay.disconnect(); },
  };
  return self;
}
