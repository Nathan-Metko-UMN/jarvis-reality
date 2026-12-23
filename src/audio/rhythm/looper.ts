import { LOOP_TRACKS, type Looper, type LoopTrackInfo, type Transport } from '../../core/types';
import { capacityFor, sizesFor } from './clip';
import { OVERDUB_BUFS, STATES, STATUS_FIELDS, countsAsChange, type AudioBufs, type LooperCommand, type LooperEvent } from './looperCore';
import { MIN_BPM, type RhythmTransport } from './transport';
import workletUrl from './looper.worklet.ts?worker&url';

const loaded = new WeakMap<BaseAudioContext, Promise<void>>();
export function loadRhythmWorklets(ctx: BaseAudioContext): Promise<void> {
  let p = loaded.get(ctx);
  if (!p) {
    loaded.set(ctx, (p = ctx.audioWorklet.addModule(workletUrl)));
    p.catch(() => loaded.delete(ctx));
  }
  return p;
}

export interface LooperExt extends Looper {
  /** Seconds by which recorded audio is moved earlier, to make up for the camera delay of the performer (0..0.5).
   *  Audio that was already on the grid (quantised hits) would then be early, so the default is 0. */
  latencyCompensation: number;
  dispose(): void;
}

/** Main-thread side of the loop box: sends commands, owns the audio memory, mirrors the worklet's state. */
export function createLooper(ctx: BaseAudioContext, input: AudioNode, output: AudioNode, transport: Transport): LooperExt {
  const clock = transport as RhythmTransport;
  if (!clock.map) throw new Error('createLooper needs the transport made by createTransport()');
  const node = new AudioWorkletNode(ctx, 'jarvis-looper', {
    numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [2],
    channelCount: 2, channelCountMode: 'explicit', channelInterpretation: 'speakers',
  });
  input.connect(node); node.connect(output);

  const sizes = sizesFor(ctx.sampleRate);
  const pool = new Map<number, AudioBufs[]>();
  const alloc = (bars: number, count: number): AudioBufs[] => {
    const cap = capacityFor(bars, MIN_BPM, sizes), free = pool.get(cap), out: AudioBufs[] = [];
    while (out.length < count) {
      const b = free?.pop();
      if (b) { b.l.fill(0); b.r.fill(0); }
      out.push(b ?? { l: new Float32Array(cap), r: new Float32Array(cap) });
    }
    return out;
  };

  const tracks: LoopTrackInfo[] = Array.from({ length: LOOP_TRACKS }, () => ({
    state: 'empty', bars: 1, volume: 1, progress: 0, peaks: new Float32Array(64), level: 0,
  }));
  let status = new Float64Array(1 + LOOP_TRACKS * STATUS_FIELDS), sent = 0, latency = 0;
  const post = (c: LooperCommand) => {
    if (countsAsChange(c)) sent++;
    node.port.postMessage(c, 'bufs' in c ? c.bufs.flatMap(b => [b.l.buffer as ArrayBuffer, b.r.buffer as ArrayBuffer]) : []);
  };
  node.port.onmessage = (e: MessageEvent<LooperEvent>) => {
    const m = e.data;
    if (m.t === 'status') status = m.data as Float64Array<ArrayBuffer>;
    else if (m.t === 'peaks') tracks[m.i].peaks.set(m.peaks);
    else {
      const cap = m.bufs.l.length;
      let free = pool.get(cap);
      if (!free) pool.set(cap, (free = []));
      if (free.length < OVERDUB_BUFS) free.push(m.bufs);
    }
  };

  const sendGrid = (start: boolean) => {
    const { map } = clock, i = map.n - 1, sr = ctx.sampleRate;
    post({ t: 'grid', frame: map.t[i] * sr, beat: map.b[i], beatsPerFrame: map.r[i] / sr, start });
  };
  const off = clock.onChange(e => {
    if (e === 'stop') post({ t: 'stop' });
    else if (e === 'start' || clock.running) sendGrid(e === 'start');
  });
  if (clock.running) sendGrid(true);

  const valid = (i: number) => Number.isInteger(i) && i >= 0 && i < LOOP_TRACKS;
  /** State of a track as far as the worklet has reported it, or undefined while a command is on its way. */
  const known = (i: number) => (status[0] === sent ? STATES[status[1 + i * STATUS_FIELDS]] : undefined);
  const newBars = () => (self.bars >= 8 ? 8 : self.bars >= 4 ? 4 : self.bars >= 2 ? 2 : 1);

  const self: LooperExt = {
    tracks, bars: 2,
    toggle(i) {
      if (!valid(i)) return;
      const s = known(i), bars = newBars();
      if (!transport.running && (s ?? tracks[i].state) === 'empty') transport.start();
      post({ t: 'toggle', i, bars, bufs: s === undefined || s === 'empty' ? alloc(bars, 1) : [] });
    },
    overdub(i) {
      if (!valid(i)) return;
      const s = known(i), bars = s === undefined || s === 'empty' ? newBars() : status[2 + i * STATUS_FIELDS];
      if (!transport.running) transport.start();
      // With a command under way the track may turn out longer than the new-loop length; 8 bars always fit.
      post({ t: 'overdub', i, bars, bufs: s === 'overdub' || s === 'armed' ? [] : alloc(s === undefined ? 8 : bars, OVERDUB_BUFS) });
    },
    clear(i) { if (valid(i)) post({ t: 'clear', i }); },
    undo(i) { if (valid(i)) post({ t: 'undo', i }); },
    setVolume(i, v) {
      if (!valid(i) || !Number.isFinite(v)) return;
      v = Math.min(1.5, Math.max(0, v));
      if (v === tracks[i].volume) return;
      tracks[i].volume = v;
      post({ t: 'volume', i, v });
    },
    clearAll() { for (let i = 0; i < LOOP_TRACKS; i++) post({ t: 'clear', i }); },
    update() {
      const beat = transport.running ? clock.map.beatAt(ctx.currentTime) : 0;
      for (let i = 0, k = 1; i < LOOP_TRACKS; i++, k += STATUS_FIELDS) {
        const t = tracks[i], state = STATES[status[k]], length = status[k + 1] * 4;
        t.state = state;
        t.level = status[k + 3];
        t.bars = state === 'empty' ? newBars() : status[k + 1];
        if (state === 'empty') { t.progress = 0; if (t.peaks[0] || t.peaks.some(Boolean)) t.peaks.fill(0); continue; }
        const at = (beat - status[k + 2]) / length;
        t.progress = state === 'armed' || !transport.running ? 0 : state === 'recording' ? Math.min(1, Math.max(0, at)) : at - Math.floor(at);
      }
    },
    get latencyCompensation() { return latency; },
    set latencyCompensation(v) {
      v = Math.min(0.5, Math.max(0, v || 0));
      if (v !== latency) { latency = v; post({ t: 'latency', frames: v * ctx.sampleRate }); }
    },
    dispose() {
      off();
      post({ t: 'dispose' });
      node.port.onmessage = null;
      node.port.close();
      input.disconnect(node); node.disconnect();
      pool.clear();
    },
  };
  return self;
}
