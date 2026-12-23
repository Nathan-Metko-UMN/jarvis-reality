import { createDrums, createLooper, createTransport, loadRhythmWorklets } from '../src/audio/rhythm';
import { DRUM_LANES, type DrumName } from '../src/core/types';

/** Records mono input + output of the looper together with the absolute frame, for sample-exact checks. */
const TAP = `registerProcessor('tap', class extends AudioWorkletProcessor {
  process(i) { const f = new Float32Array(256); if (i[0][0]) f.set(i[0][0]); if (i[1][0]) f.set(i[1][0], 128);
    this.port.postMessage({ frame: currentFrame, f }, [f.buffer]); return true; } });`;

/** Renders sequenced hits offline: [step time in s, lane, velocity]. Channel 0 = live output, 1 = beat output. */
async function offlineDrums(events: [number, number, number][], seconds: number, live: [DrumName, number][] = []) {
  const ctx = new OfflineAudioContext(2, seconds * 48000, 48000), merge = new ChannelMergerNode(ctx, { numberOfInputs: 2 });
  merge.connect(ctx.destination);
  const outs = [0, 1].map(i => { const g = new GainNode(ctx, { channelCount: 1, channelCountMode: 'explicit' }); g.connect(merge, 0, i); return g; });
  let step: (s: number, w: number) => void = () => {};
  const clock = { running: true, bpm: 100, start() {}, onStep: (cb: typeof step) => { step = cb; return () => {}; } } as unknown as ReturnType<typeof createTransport>;
  const d = createDrums(ctx, clock, outs[0], outs[1]);
  d.playing = true;
  events.forEach(([when, lane, v]) => { d.clear(); d.setStep(lane, 0, v); step(0, when); });
  live.forEach(([n, v]) => d.hit(n, v));
  const b = await ctx.startRendering();
  return [b.getChannelData(0), b.getChannelData(1)];
}

async function boot() {
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  await loadRhythmWorklets(ctx);
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([TAP], { type: 'text/javascript' })));
  const play = new GainNode(ctx), loops = new GainNode(ctx), beat = new GainNode(ctx), master = new GainNode(ctx, { gain: 0.6 });
  for (const n of [play, loops, beat]) n.connect(master);
  master.connect(ctx.destination);
  const transport = createTransport(ctx), drums = createDrums(ctx, transport, play, beat), looper = createLooper(ctx, play, loops, transport);

  const osc = new OscillatorNode(ctx, { type: 'sawtooth', frequency: 110 }), voice = new GainNode(ctx, { gain: 0 });
  osc.connect(voice).connect(play); osc.start();

  const tap = new AudioWorkletNode(ctx, 'tap', { numberOfInputs: 2, numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
  play.connect(tap, 0, 0); loops.connect(tap, 0, 1);
  const log = { first: -1, gaps: [] as string[], blocks: [] as Float32Array[], on: false };
  tap.port.onmessage = e => {
    if (!log.on) return;
    if (log.first < 0) log.first = e.data.frame;
    // A repeated currentFrame for a single block is a Chromium quirk, not a gap; a real one shifts all later blocks.
    else if (e.data.frame !== log.first + log.blocks.length * 128) log.gaps.push(`${log.blocks.length}: ${e.data.frame - log.first - log.blocks.length * 128}`);
    log.blocks.push(e.data.f);
  };
  const hits: { name: string; velocity: number; at: number }[] = [];
  drums.onHit((name, velocity) => { hits.push({ name, velocity, at: ctx.currentTime }); flash[name] = 1; });
  const flash: Partial<Record<DrumName, number>> = {};

  const ui = document.getElementById('ui')!;
  const button = (label: string, fn: () => void) => { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { void ctx.resume(); fn(); }; ui.append(b); };
  const row = () => ui.append(document.createElement('br'));
  const slider = (label: string, min: number, max: number, value: number, fn: (v: number) => void) => {
    const i = Object.assign(document.createElement('input'), { type: 'range', min, max, step: 0.01, value: String(value) });
    i.oninput = () => fn(+i.value); ui.append(` ${label} `, i);
  };
  button('drums on/off', () => { drums.playing = !drums.playing; }); button('stop clock', () => transport.stop());
  let density = 0.5, style = 0;
  slider('density', 0, 1, density, v => drums.generate((density = v), style)); slider('bpm', 60, 180, 100, v => { transport.bpm = v; });
  row(); drums.styles.forEach((s, i) => button(s, () => drums.generate(density, (style = i))));
  row(); for (const n of DRUM_LANES) button(n, () => drums.hit(n, 0.9));
  button('synth', () => { voice.gain.value = voice.gain.value ? 0 : 0.15; });
  row(); for (let i = 0; i < 6; i++) { button(`${i + 1} toggle`, () => looper.toggle(i)); button('dub', () => looper.overdub(i)); button('clear', () => looper.clear(i)); button('undo', () => looper.undo(i)); if (i % 2) row(); }
  for (const b of [1, 2, 4, 8] as const) button(`${b} bars`, () => { looper.bars = b; });
  drums.generate(density, style);

  const g = (document.getElementById('c') as HTMLCanvasElement).getContext('2d')!;
  const colour = { empty: '#234', armed: '#ffb347', recording: '#ff5548', playing: '#35e0ff', overdub: '#ffb347', muted: '#456' };
  const draw = () => {
    looper.update();
    g.clearRect(0, 0, 900, 470);
    looper.tracks.forEach((t, i) => {
      const y = 25 + i * 45; g.fillStyle = colour[t.state];
      g.fillText(`${i + 1} ${t.state} ${t.bars} bar  ${t.progress.toFixed(2)}`, 0, y);
      for (let k = 0; k < 64; k++) { const h = 1 + t.peaks[k] * 36; g.fillRect(170 + k * 8, y - h / 2, 6, h); }
      g.fillStyle = '#fff'; if (t.state !== 'empty') g.fillRect(170 + t.progress * 512, y - 20, 2, 40);
      g.fillRect(700, y - 4, t.level * 180, 8);
    });
    drums.pattern.forEach((l, i) => {
      const name = DRUM_LANES[i], y = 300 + i * 20, f = (flash[name] = (flash[name] ?? 0) * 0.85);
      g.fillStyle = f > 0.1 ? '#ffb347' : '#9fe'; g.fillText(name, 0, y + 11);
      l.forEach((v, s) => { g.fillStyle = s === drums.step ? '#ffb347' : '#0b2a3a'; g.fillRect(170 + s * 32, y, 29, 16); g.fillStyle = '#35e0ff'; g.globalAlpha = v; g.fillRect(172 + s * 32, y + 2, 25, 12); g.globalAlpha = 1; });
    });
    g.fillStyle = '#9fe'; g.fillText(`bar ${transport.positionBars().toFixed(2)}  ${transport.bpm.toFixed(1)} bpm`, 0, 285);
    requestAnimationFrame(draw);
  };
  draw();
  Object.assign(window, { rhythm: { ctx, transport, drums, looper, voice, osc, log, hits, play, loops, beat, offlineDrums } });
}
void boot().catch(e => { document.body.append(String(e)); throw e; });
