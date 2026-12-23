import type {
  AudioEngine, ChordParams, DrumName, Drums, FxParams, GrainParams, HarmonicParams, Looper, LoopTrackInfo, Side, StretchParams, Transport,
} from '../../core/types';
import { LOOP_TRACKS } from '../../core/types';
import { createDrums, createLooper, createTransport, loadRhythmWorklets } from '../rhythm';
import { createVoiceInput, loadVoiceWorklets, type VoiceInputExt } from '../voice';
import { Analyser } from './analysis';
import { WavFile, grainFrom, renderPad } from './capture';
import { grainTransfers, peaksOf, type GrainBuffer } from './dsp/grainbuffer';
import { CHORD_NOTES } from './dsp/chord';
import { PARTIALS } from './dsp/harmonics';
import { glide, put, safe } from './params';
import { Impact, PingPong, Reverb } from './space';
import type { PluckMessage } from './engine.worklet';
import workletUrl from './engine.worklet.ts?worker&url';

export const EQ_HZ = [60, 150, 350, 800, 1800, 4000, 8000, 14000] as const;
const EQ_Q = [0.8, 1, 1.05, 1.1, 1.1, 1.1, 1.1, 0.8];
const PARTIAL_KEYS = Array.from({ length: PARTIALS }, (_, i) => 'p' + i);
/** How many plucks can be told apart later on: far more than the polyphony, as short ones make room for long ones. */
const RECENT = 256;
const CHORD_KEYS = ['level', 'brightness', 'attack', 'motion', 'pan'];
const DEFAULT_FX: FxParams = { filter: 0.5, resonance: 0.1, reverb: 0.22, delay: 0.08, crush: 0, width: 0.4, riser: 0 };

export interface JarvisAudioEngine extends AudioEngine {
  /** Where the granular voice is reading, 0..1 inside the captured buffer. */
  readonly grainPlayhead: number;
  readonly looper: Looper & { latencyCompensation: number };
  readonly voice: VoiceInputExt;
  dispose(): Promise<void>;
}

export function createAudioEngine(): JarvisAudioEngine {
  // A fixed rate keeps CPU load the same on 96/192 kHz devices; the browser resamples at the output.
  return createEngineOn(new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 }));
}

/** Looper stand-in that is valid before the worklets exist and forwards once they do. */
class LooperFacade implements Looper {
  real: (Looper & { dispose?(): void; latencyCompensation?: number }) | null = null;
  private idle: LoopTrackInfo[] = Array.from({ length: LOOP_TRACKS }, () =>
    ({ state: 'empty', bars: 1, volume: 1, progress: 0, peaks: new Float32Array(64), level: 0 }));
  private wantBars: 1 | 2 | 4 | 8 = 2; private touched = new Set<number>(); private wantLatency = 0;
  attach(l: Looper) { this.real = l; l.bars = this.wantBars; if (this.wantLatency) this.latencyCompensation = this.wantLatency; for (const i of this.touched) l.setVolume(i, this.idle[i].volume); }
  get tracks() { return this.real ? this.real.tracks : this.idle; }
  get bars() { return this.real ? this.real.bars : this.wantBars; }
  set bars(b) { this.wantBars = b; if (this.real) this.real.bars = b; }
  toggle(i: number) { this.real?.toggle(i); }
  overdub(i: number) { this.real?.overdub(i); }
  clear(i: number) { this.real?.clear(i); }
  undo(i: number) { this.real?.undo(i); }
  setVolume(i: number, v: number) {
    if (this.real) this.real.setVolume(i, v); else if (this.idle[i]) { this.idle[i].volume = safe(v, 0, 1.5, 1); this.touched.add(i); }
  }
  clearAll() { this.real?.clearAll(); }
  update() { this.real?.update(); }
  /** Seconds by which new recordings are moved earlier (camera delay of the performer). */
  get latencyCompensation() { return this.real?.latencyCompensation ?? this.wantLatency; }
  set latencyCompensation(v: number) { this.wantLatency = v; if (this.real) this.real.latencyCompensation = v; }
}

/** Builds the engine on any context; tests render it through an OfflineAudioContext. */
export function createEngineOn(ctx: BaseAudioContext): JarvisAudioEngine {
  const live = ctx instanceof OfflineAudioContext ? null : (ctx as AudioContext);
  const g = (gain = 1) => new GainNode(ctx, { gain });

  // instruments -> pads ─┬─> padDuck ─┐
  // plucks, microphone ──┤            │
  // live drums ──────────┼────────────┼─> mix ─> mixDuck ─> EQ ─> crusher ─> fxBus ─> (dry, reverb, delay) ─> strip ─> limiter ─> volume
  //                      └─> playBus (looper input)
  // loops ─> loopDuck ─┬─> shifter ─> mix          riser, impact ─> fxBus
  // sequencer ─────────┘
  const pads = g(0.62), padDuck = g(), solo = g(), liveDrums = g(0.82), playBus = g(), loopBus = g(), loopDuck = g(), beatBus = g(0.82);
  const toShift = g(), mix = g(), mixDuck = g(), fxBus = g(), dry = g(), wet = g(), volume = g(0.64);
  pads.connect(padDuck).connect(mix); pads.connect(playBus);
  solo.connect(mix); solo.connect(playBus);
  liveDrums.connect(mix); liveDrums.connect(playBus);
  loopBus.connect(loopDuck).connect(toShift); beatBus.connect(toShift);
  mix.connect(mixDuck); fxBus.connect(dry).connect(wet); volume.connect(ctx.destination);

  // Touches no device and needs no worklet until its own start(), so it exists from the beginning.
  const voiceReverb = g(), voiceDelay = g(), voice = createVoiceInput(ctx as AudioContext, solo, voiceReverb, voiceDelay);

  const eq = EQ_HZ.map((frequency, i) => {
    const f = new BiquadFilterNode(ctx, { type: 'peaking', frequency, Q: EQ_Q[i], gain: 0 });
    f.gain.automationRate = f.frequency.automationRate = f.Q.automationRate = f.detune.automationRate = 'k-rate';
    return f;
  });
  eq.reduce<AudioNode>((a, b) => a.connect(b), mixDuck);

  const transport: Transport & { dispose?(): void } = createTransport(ctx as AudioContext);
  const drums: Drums & { dispose?(): void } = createDrums(ctx as AudioContext, transport, liveDrums, beatBus);
  const looper = new LooperFacade();

  const tap = g(); // full-level master: drives analysis and recording, independent of the volume knob
  const analyser = new Analyser(ctx, tap);
  const fx: FxParams = { ...DEFAULT_FX };
  const bandGains = new Float32Array(EQ_HZ.length);

  interface Nodes {
    pluck: AudioWorkletNode; chordL: AudioWorkletNode; chordR: AudioWorkletNode;
    stretch: AudioWorkletNode; harm: AudioWorkletNode; grain: AudioWorkletNode; shift: AudioWorkletNode; crush: AudioWorkletNode;
    strip: AudioWorkletNode; riser: AudioWorkletNode; limiter: AudioWorkletNode; ring: AudioWorkletNode; wav: AudioWorkletNode;
    reverb: Reverb; delay: PingPong; impact: Impact;
  }
  let n: Nodes | null = null, starting: Promise<void> | null = null, wantRunning = false, disposed = false;
  let vol = 0.8, shiftHz = 0, root = 110, playhead = 0;
  let pendingGrain: GrainBuffer | null = null, hasGrain = false;
  let lastStretch: StretchParams | null = null, lastHarm: HarmonicParams | null = null, lastGrain: GrainParams | null = null;
  /** The latest plucks, so that bends which change nothing are not sent every frame. The worklet ignores dead ids. */
  const rungId = new Float64Array(RECENT), rungHz = new Float64Array(RECENT); let pluckId = 0;
  const tellPluck = (m: PluckMessage) => n?.pluck.port.postMessage(m);
  interface Chord { p: ChordParams | null; held: boolean; sent: number[] }
  const chords: Record<Side, Chord> = { left: { p: null, held: false, sent: [] }, right: { p: null, held: false, sent: [] } };
  let wav: { file: WavFile; done: (b: Blob) => void; result: Promise<Blob> } | null = null;
  const freezes = new Map<number, (r: { n: number; l: Float32Array; r: Float32Array }) => void>();
  let freezeId = 0;

  function build(): Nodes {
    const make = (name: string, inputs: 0 | 1) => {
      const w = new AudioWorkletNode(ctx, name, { numberOfInputs: inputs, numberOfOutputs: 1, outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' });
      w.onprocessorerror = (e) => console.error('audio worklet failed:', name, e);
      return w;
    };
    const stretch = make('jr-stretch', 0), harm = make('jr-harmonics', 0), grain = make('jr-grain', 0), riser = make('jr-riser', 0);
    const shift = make('jr-shift', 1), crush = make('jr-crush', 1), strip = make('jr-strip', 1), limiter = make('jr-limiter', 1);
    const ring = make('jr-ring', 1), wavNode = make('jr-wav', 1);
    const pluck = make('jr-pluck', 0), chordL = make('jr-chord', 0), chordR = make('jr-chord', 0);
    for (const v of [stretch, harm, grain, chordL, chordR]) v.connect(pads);
    pluck.connect(g(0.8)).connect(solo); // headroom: hard low strings only just touch the limiter
    toShift.connect(shift).connect(mix);
    mix.connect(ring).connect(ctx.destination); // silent output, connected only so it is pulled
    eq[eq.length - 1].connect(crush).connect(fxBus);
    riser.connect(fxBus);
    const reverb = new Reverb(ctx, fxBus, wet), delay = new PingPong(ctx, fxBus, wet, reverb.input);
    voiceReverb.connect(reverb.input); voiceDelay.connect(delay.input);
    wet.connect(strip).connect(limiter).connect(tap).connect(volume);
    tap.connect(wavNode).connect(ctx.destination);

    grain.port.onmessage = (e: MessageEvent<number>) => { playhead = e.data; };
    ring.port.onmessage = (e) => { freezes.get(e.data.id)?.(e.data); freezes.delete(e.data.id); };
    wavNode.port.onmessage = (e: MessageEvent<Int16Array<ArrayBuffer> | { frames: number }>) => {
      if (!wav) return;
      if (e.data instanceof Int16Array) wav.file.add(e.data);
      else { const w = wav; wav = null; w.done(w.file.finish(ctx.sampleRate)); }
    };
    return { pluck, chordL, chordR, stretch, harm, grain, shift, crush, strip, riser, limiter, ring, wav: wavNode, reverb, delay, impact: new Impact(ctx, fxBus) };
  }

  const P = (w: AudioWorkletNode, k: string) => w.parameters.get(k)!;
  /** AudioParamMap lookups by string every frame are avoidable garbage: resolve them once. */
  interface Fast { s: Record<keyof StretchParams | 'gate', AudioParam>; h: Record<string, AudioParam>; hp: AudioParam[]; g: Record<keyof GrainParams | 'gate', AudioParam>; c: Record<Side, Record<'level' | 'brightness' | 'attack' | 'motion' | 'pan', AudioParam>> }
  let fast: Fast | null = null;
  const pick = (w: AudioWorkletNode, keys: string[]) => Object.fromEntries(keys.map((k) => [k, P(w, k)])) as any;

  const applyFx = () => {
    if (!n) return;
    put(P(n.strip, 'filter'), fx.filter); put(P(n.strip, 'resonance'), fx.resonance); put(P(n.strip, 'width'), fx.width);
    put(P(n.crush, 'amount'), fx.crush); put(P(n.riser, 'amount'), fx.riser);
    n.reverb.set(fx.reverb); n.delay.set(fx.delay);
    glide(ctx, dry.gain, 1 - 0.28 * fx.reverb * fx.reverb, 0.05);
  };
  const setGrainBuffer = (b: GrainBuffer) => {
    hasGrain = true;
    if (n) n.grain.port.postMessage(b, grainTransfers(b)); else pendingGrain = b;
  };
  const duck = (p: AudioParam, t: number, depth: number, hold: number, tau: number) => {
    p.setTargetAtTime(depth, t, 0.007); p.setTargetAtTime(1, t + hold, tau);
  };
  const pump = (v: number, t: number) => {
    const d = safe(v, 0, 1, 0.8); duck(padDuck.gain, t, 1 - 0.3 * d, 0.045, 0.1); duck(loopDuck.gain, t, 1 - 0.15 * d, 0.04, 0.08);
  };
  // onHit fires when a hit is HEARD, i.e. one output latency too late to duck under it. Sequenced kicks are
  // known in advance, so those are ducked sample-accurately from the step clock; onHit covers played ones.
  const ahead = new Float64Array(8).fill(-1); let aheadAt = 0;
  const offStep = transport.onStep((step, when) => {
    const s = step & 15, v = drums.pattern[0][s];
    if (!n || !drums.playing || !(v > 0)) return;
    const swing = (drums as { swing?: number }).swing ?? 0;
    const t = Math.max(ctx.currentTime, s & 1 ? when + (swing * 5) / transport.bpm : when);
    ahead[aheadAt++ & 7] = t; pump(v, t);
  });
  const offHit = drums.onHit((name: DrumName, v: number) => {
    if (name !== 'kick' || !n) return;
    const t = ctx.currentTime, heard = t - (live?.outputLatency || 0);
    for (const a of ahead) if (Math.abs(a - heard) < 0.05) return;
    pump(v, t);
  });

  // Browsers may refuse to run audio before a click or key press; keep trying at every such event.
  const wake = () => { if (live && wantRunning && live.state !== 'running' && live.state !== 'closed') live.resume().catch(() => {}); };
  const events = ['pointerdown', 'keydown'] as const;
  if (live) { live.addEventListener('statechange', wake); for (const e of events) globalThis.addEventListener?.(e, wake, true); }

  async function start(): Promise<void> {
    if (disposed) return;
    wantRunning = true;
    starting ??= (async () => {
      await Promise.all([
        ctx.audioWorklet.addModule(workletUrl), loadRhythmWorklets(ctx as AudioContext),
        // Only a head start for the microphone: without it everything else must still play.
        loadVoiceWorklets(ctx).catch((e) => console.error('voice', e)),
      ]);
      if (disposed) return;
      n ??= build(); // a retry after a failed start must not wire the graph twice
      fast = {
        s: pick(n.stretch, ['gate', 'freq', 'level', 'tension', 'brightness', 'fm', 'vibrato', 'unison', 'pan']),
        h: pick(n.harm, ['gate', 'root', 'stretch', 'level', 'shimmer', 'pan']), hp: PARTIAL_KEYS.map((k) => P(n!.harm, k)),
        g: pick(n.grain, ['gate', 'position', 'speed', 'pitch', 'size', 'spray', 'level']),
        c: { left: pick(n.chordL, CHORD_KEYS), right: pick(n.chordR, CHORD_KEYS) },
      };
      looper.attach(createLooper(ctx as AudioContext, playBus, loopBus, transport));
      applyFx(); n.delay.tempo(transport.bpm); put(P(n.shift, 'hz'), shiftHz);
      engine.stretch(lastStretch); engine.harmonics(lastHarm); engine.grain(lastGrain);
      engine.chord('left', chords.left.p); engine.chord('right', chords.right.p);
      if (pendingGrain) { setGrainBuffer(pendingGrain); pendingGrain = null; }
      else if (!hasGrain) renderPad(root, ctx.sampleRate).then((b) => { if (!hasGrain && !disposed) setGrainBuffer(b); }).catch((e) => console.warn('pad', e));
      if (!transport.running) transport.start();
    })().catch((e) => { starting = null; throw e; });
    await starting;
    // resume() can stay pending forever without a user gesture, so it must not block the caller.
    if (live && live.state !== 'running') await Promise.race([live.resume().catch(() => {}), new Promise((r) => setTimeout(r, 1200))]);
  }

  const engine: JarvisAudioEngine = {
    ctx: ctx as AudioContext,
    get ready() { return n !== null; },
    start,
    async suspend() { wantRunning = false; if (live && live.state === 'running') await live.suspend(); },
    transport, drums, looper, voice, analysis: analyser.out, bandGains, fx,
    get grainPlayhead() { return playhead; },

    stretch(p) {
      lastStretch = p; if (!fast) return;
      const s = fast.s; if (!p) { put(s.gate, 0); return; }
      const f = safe(p.freq, 20, 8000, 220); root = f;
      put(s.freq, f); put(s.level, safe(p.level, 0, 1, 0)); put(s.tension, safe(p.tension, 0, 1, 0));
      put(s.brightness, safe(p.brightness, 0, 1, 0.5)); put(s.fm, safe(p.fm, 0, 1, 0)); put(s.vibrato, safe(p.vibrato, 0, 1, 0));
      put(s.unison, safe(p.unison, 0, 1, 0.3)); put(s.pan, safe(p.pan, -1, 1, 0)); put(s.gate, 1);
    },
    harmonics(p) {
      lastHarm = p; if (!fast) return;
      const h = fast.h; if (!p) { put(h.gate, 0); return; }
      const f = safe(p.root, 16, 4000, 110); root = f;
      put(h.root, f); put(h.stretch, safe(p.stretch, 0.2, 3, 1)); put(h.level, safe(p.level, 0, 1, 0));
      put(h.shimmer, safe(p.shimmer, 0, 1, 0)); put(h.pan, safe(p.pan, -1, 1, 0));
      for (let i = 0; i < PARTIALS; i++) put(fast.hp[i], safe(p.partials[i], 0, 1, 0));
      put(h.gate, 1);
    },
    grain(p) {
      lastGrain = p; if (!fast) return;
      const q = fast.g; if (!p) { put(q.gate, 0); return; }
      put(q.position, safe(p.position, 0, 1, 0.5)); put(q.speed, safe(p.speed, -4, 4, 1)); put(q.pitch, safe(p.pitch, -24, 24, 0));
      put(q.size, safe(p.size, 0.02, 0.4, 0.1)); put(q.spray, safe(p.spray, 0, 1, 0)); put(q.level, safe(p.level, 0, 1, 0)); put(q.gate, 1);
    },

    pluck(p) {
      // A sleeping context would collect plucks and fire them all at once on waking.
      if (!n || (live && live.state !== 'running')) return 0;
      const id = ++pluckId, freq = safe(p.freq, 20, 3500, 220);
      root = freq; rungId[id % RECENT] = id; rungHz[id % RECENT] = freq;
      tellPluck({ t: 'pluck', id, freq, velocity: safe(p.velocity, 0, 1, 0.7), position: safe(p.position, 0, 1, 0.6), tone: safe(p.tone, 0, 1, 0.3), pan: safe(p.pan, -1, 1, 0), decay: safe(p.decay, 0.3, 12, 4) });
      return id;
    },
    bendPluck(id, freq) {
      const k = id % RECENT, f = safe(freq, 20, 3500, 0);
      if (!(id > 0) || rungId[k] !== id || !f || Math.abs(f / rungHz[k] - 1) < 1e-5) return;
      rungHz[k] = f; tellPluck({ t: 'bend', id, freq: f });
    },
    mutePluck(id) {
      const k = id % RECENT;
      if (id > 0 && rungId[k] === id) { rungId[k] = 0; tellPluck({ t: 'mute', id }); }
    },
    chord(hand, p) {
      const c = chords[hand]; c.p = p; if (!fast || !n) return;
      const { port } = hand === 'left' ? n.chordL : n.chordR;
      const size = p ? Math.min(CHORD_NOTES, p.notes.length) : 0;
      if (!p || !size) { if (c.held) { c.held = false; port.postMessage(null); } return; }
      const q = fast.c[hand];
      put(q.level, safe(p.level, 0, 1, 0)); put(q.brightness, safe(p.brightness, 0, 1, 0.5)); put(q.attack, safe(p.attack, 0, 1, 0));
      put(q.motion, safe(p.motion, 0, 1, 0.3)); put(q.pan, safe(p.pan, -1, 1, 0));
      let same = c.held && c.sent.length === size;
      for (let i = 0; same && i < size; i++) same = c.sent[i] === p.notes[i];
      if (same) return;
      c.held = true; c.sent.length = size; for (let i = 0; i < size; i++) c.sent[i] = p.notes[i];
      port.postMessage(c.sent);
    },

    async captureGrain(seconds = 4) {
      const sr = ctx.sampleRate; let b: GrainBuffer | null = null;
      if (n) {
        const frames = Math.round(safe(seconds, 0.25, 11, 4) * sr), id = ++freezeId, port = n.ring.port;
        const l = new Float32Array(frames), r = new Float32Array(frames);
        const got = await new Promise<{ n: number; l: Float32Array; r: Float32Array } | null>((resolve) => {
          const timer = setTimeout(() => { freezes.delete(id); resolve(null); }, 800);
          freezes.set(id, (x) => { clearTimeout(timer); resolve(x); });
          port.postMessage({ id, l, r }, [l.buffer, r.buffer]);
        });
        if (got) b = grainFrom(got.l.subarray(0, got.n), got.r.subarray(0, got.n), sr);
      }
      if (!b) { let f = root; while (f > 170) f /= 2; while (f < 82) f *= 2; b = await renderPad(f, sr); }
      const peaks = peaksOf(b); // before the arrays are transferred away
      setGrainBuffer(b);
      return peaks;
    },

    setBand(i, v) {
      if (!(i >= 0 && i < eq.length)) return;
      const d = safe(v, -24, 18, 0); bandGains[i] = d; glide(ctx, eq[i | 0].gain, d, 0.025);
    },
    setFrequencyShift(hz) { shiftHz = safe(hz, -8000, 8000, 0); if (n) put(P(n.shift, 'hz'), shiftHz); },
    setFx(p) {
      for (const k in p) if (k in fx) { const key = k as keyof FxParams; fx[key] = safe(p[key], 0, 1, fx[key]); }
      applyFx();
    },
    drop(strength) {
      if (!n) return;
      const s = safe(strength, 0, 1, 0.8); if (s <= 0) return;
      n.impact.fire(0.4 + 0.6 * s, ctx.currentTime + 0.004); mixDuck.gain.cancelScheduledValues(ctx.currentTime); duck(mixDuck.gain, ctx.currentTime, 1 - 0.72 * s, 0.13, 0.2);
    },

    startCapture() {
      if (!n || wav) return;
      let done!: (b: Blob) => void; const result = new Promise<Blob>((r) => { done = r; });
      wav = { file: new WavFile(), done, result }; n.wav.port.postMessage('start');
    },
    stopCapture() {
      if (!n || !wav) return Promise.resolve(new WavFile().finish(ctx.sampleRate));
      const w = wav; n.wav.port.postMessage('stop');
      // Should the audio thread be gone, still hand over what has arrived.
      setTimeout(() => { if (wav === w) { wav = null; w.done(w.file.finish(ctx.sampleRate)); } }, 2000);
      return w.result;
    },
    get capturing() { return wav !== null; },
    setVolume(v) { vol = safe(v, 0, 1, vol); glide(ctx, volume.gain, vol * vol, 0.03); },

    update(dt) {
      looper.update();
      if (n) {
        const bps = transport.bpm / 60; n.delay.tempo(transport.bpm);
        if (fx.riser > 0) {
          put(P(n.riser, 'bps'), bps);
          if (transport.running) { const b = transport.positionBars(ctx.currentTime) * 4; put(P(n.riser, 'beat'), b - Math.floor(b)); }
        }
      }
      analyser.update(dt, transport, live ? live.outputLatency || live.baseLatency || 0 : 0);
    },

    async dispose() {
      if (disposed) return;
      disposed = true; wantRunning = false;
      live?.removeEventListener('statechange', wake); for (const e of events) globalThis.removeEventListener?.(e, wake, true);
      offHit(); offStep(); voice.dispose(); transport.stop(); looper.real?.dispose?.(); drums.dispose?.(); transport.dispose?.();
      if (n) { for (const v of Object.values(n)) if (v instanceof AudioWorkletNode) { v.disconnect(); v.port.close(); } n.reverb.dispose(); n.delay.dispose(); }
      analyser.dispose(); n = null; fast = null;
      if (live && live.state !== 'closed') await live.close();
    },
  };
  return engine;
}
