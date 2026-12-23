/** Silent stand-in for the audio engine: logs calls and synthesises plausible analysis data from the current parameters. */
import { DRUM_LANES, type AudioEngine, type ChordParams, type DrumName, type FxParams, type GrainParams, type HarmonicParams, type PluckParams, type Side, type StretchParams, type VoiceInput, type VoiceParams } from '../src/core/types';

export interface Call { name: string; args: unknown[] }
export interface FakeAudio extends AudioEngine { calls: Call[]; now: number; last: { stretch: StretchParams | null; harmonics: HarmonicParams | null; grain: GrainParams | null; chord: Record<Side, ChordParams | null>; voice: VoiceParams | null }; mic: { state: VoiceInput['state']; level: number; pitch: number }; count(name: string): number; tick(dt: number): void }
export function createFakeAudio(): FakeAudio {
  const calls: Call[] = [], log = (name: string, ...args: unknown[]) => { calls.push({ name, args }); if (calls.length > 4000) calls.splice(0, 2000); };
  const last: FakeAudio['last'] = { stretch: null, harmonics: null, grain: null, chord: { left: null, right: null }, voice: null };
  const mic = { state: 'off' as VoiceInput['state'], level: 0, pitch: 0 }, rung: { hz: number; a: number }[] = [];
  const analysis = { bands: new Float32Array(64), waveform: new Float32Array(512), level: 0, bass: 0, mid: 0, treble: 0, beatPhase: 0, barPhase: 0, beat: false };
  const pattern = DRUM_LANES.map(() => new Float32Array(16)), hits = new Set<(n: DrumName, v: number) => void>(), fx: FxParams = { filter: 0.5, resonance: 0.2, reverb: 0.2, delay: 0, crush: 0, width: 0.5, riser: 0 };
  const bandGains = new Float32Array(8), energy = new Float32Array(64);
  let plucks = 0, phase = 0, step = -1, playing = false, level = 0, kick = 0;
  const freqBin = (hz: number) => 63 * Math.log(Math.max(40, hz) / 40) / Math.log(400);
  const bump = (hz: number, a: number, w = 1.1) => { const c = freqBin(hz); for (let i = 0; i < 64; i++) energy[i] = Math.max(energy[i], a * Math.exp(-((i - c) ** 2) / w)); };
  const e = {
    calls, last, mic, now: 0, count: (n: string) => calls.filter(c => c.name === n).length,
    ctx: null as unknown as AudioContext, ready: true, start: async () => {}, suspend: async () => {},
    transport: { running: true, bpm: 100, nextBeat: () => 0, nextBar: () => 0, nextSixteenth: () => 0, positionBars: () => (e.now * 100) / 240, start() {}, stop() {}, onStep: () => () => {} },
    drums: {
      hit(n: DrumName, v: number, q?: boolean) { log('hit', n, v, q); hits.forEach(cb => cb(n, v)); if (n === 'kick') kick = 1; },
      pattern, setStep(l: number, s: number, v: number) { log('setStep', l, s, v); pattern[l][s] = v; },
      generate(d: number, s: number) { log('generate', d, s); pattern.forEach((p, l) => { for (let i = 0; i < 16; i++) p[i] = l === 0 ? (i % 4 === 0 ? 1 : 0) : l === 1 ? (i % 8 === 4 ? 0.9 : 0) : (i * 7 + l * 5) % 11 < d * 5 ? 0.6 : 0; }); },
      styles: ['House', 'Trap', 'Breaks', 'Techno'], clear() { pattern.forEach(p => p.fill(0)); },
      get playing() { return playing; }, set playing(v) { log('playing', v); playing = v; }, get step() { return playing ? step : -1; }, onHit(cb: (n: DrumName, v: number) => void) { hits.add(cb); return () => hits.delete(cb); },
    },
    analysis,
    stretch(p: StretchParams | null) { log('stretch', p && { ...p }); last.stretch = p && { ...p }; },
    harmonics(p: HarmonicParams | null) { log('harmonics', p && { ...p, partials: Array.from(p.partials) }); last.harmonics = p && { ...p, partials: Array.from(p.partials) }; },
    pluck(p: PluckParams) { log('pluck', { ...p }); rung.push({ hz: p.freq, a: p.velocity }); if (rung.length > 12) rung.shift(); return ++plucks; },
    bendPluck(id: number, hz: number) { log('bendPluck', id, hz); }, mutePluck(id: number) { log('mutePluck', id); },
    chord(side: Side, p: ChordParams | null) { log('chord', side, p && { ...p }); last.chord[side] = p && { ...p }; },
    voice: {
      get state() { return mic.state; }, get level() { return mic.level; }, get pitch() { return mic.pitch; },
      async start(id?: string) { log('voice.start', id); mic.state = 'on'; }, stop() { log('voice.stop'); mic.state = 'off'; },
      set(p: VoiceParams) { last.voice = { ...p, harmonies: [...p.harmonies] }; }, listInputs: async () => [],
    },
    grain(p: GrainParams | null) { log('grain', p && { ...p }); last.grain = p && { ...p }; },
    async captureGrain(s?: number) { log('captureGrain', s); return Float32Array.from({ length: 128 }, (_, i) => (0.25 + 0.75 * Math.exp(-((i % 16) / 5))) * (0.5 + 0.5 * Math.abs(Math.sin(i * 0.9)))); },
    setBand(i: number, db: number) { log('setBand', i, db); bandGains[i] = db; }, bandGains, setFrequencyShift(hz: number) { log('shift', hz); },
    setFx(p: Partial<FxParams>) { log('setFx', { ...p }); Object.assign(fx, p); }, fx, drop(s: number) { log('drop', s); kick = 1; }, startCapture() {}, stopCapture: async () => new Blob(), capturing: false, setVolume() {}, update() {},
    tick(dt: number) {
      e.now += dt;
      const p0 = phase; phase = (phase + dt * (100 / 240)) % 1;
      analysis.barPhase = phase; analysis.beatPhase = (phase * 4) % 1; analysis.beat = Math.floor(phase * 4) !== Math.floor(p0 * 4);
      const s = Math.floor(phase * 16);
      if (s !== step) { step = s; if (playing) DRUM_LANES.forEach((n, l) => { const v = pattern[l][s]; if (v > 0) { hits.forEach(cb => cb(n, v)); if (l === 0) kick = 1; bump(n === 'kick' ? 60 : n === 'snare' ? 900 : 7000, v, 30); } }); }
      kick *= Math.exp(-dt * 8);
      for (let i = 0; i < 64; i++) energy[i] *= Math.exp(-dt * 7);
      const st = last.stretch, ha = last.harmonics, gr = last.grain;
      if (st) for (let n = 1; n < 12; n++) bump(st.freq * n, st.level * (0.95 / n ** (1.1 - st.brightness * 0.7)));
      if (ha) for (let n = 0; n < 10; n++) bump(ha.root * (n + 1) ** ha.stretch, ha.level * ha.partials[n] * 0.9);
      for (const side of ['left', 'right'] as const) for (const m of last.chord[side]?.notes ?? []) for (let n = 1; n < 6; n++) bump(440 * 2 ** ((m - 69) / 12) * n, last.chord[side]!.level * 0.7 / n);
      for (const r of rung) { r.a *= Math.exp(-dt * 1.2); for (let n = 1; n < 9; n++) bump(r.hz * n, r.a / n ** 0.8); }
      if (gr) for (let n = 1; n < 20; n++) bump(110 * n * (0.8 + 0.4 * Math.sin(e.now * 0.7 + n)), 0.55 / n ** 0.4 * (0.6 + 0.4 * Math.sin(e.now * 3 + n * 2)), 3);
      if (kick > 0.02) bump(58, kick, 12);
      let sum = 0;
      for (let i = 0; i < 64; i++) { const t = energy[i] * (0.93 + 0.07 * Math.sin(e.now * 40 + i)); analysis.bands[i] += (t - analysis.bands[i]) * 0.4; sum += analysis.bands[i]; }
      const target = Math.min(1, sum / 14); level += (target - level) * 0.2; analysis.level = level; analysis.bass = Math.max(kick, analysis.bands[5]); analysis.mid = analysis.bands[28]; analysis.treble = analysis.bands[50];
      const f = st?.freq ?? ha?.root ?? rung.at(-1)?.hz ?? 120;
      for (let i = 0; i < 512; i++) { const x = (i / 48000) * f * 6.283; analysis.waveform[i] = level * (0.6 * Math.sin(x) + 0.3 * Math.sin(2 * x + e.now * 3) + 0.2 * Math.sin(5 * x)); }
    },
  };
  return e as unknown as FakeAudio;
}
