import { createEngineOn, createAudioEngine, type JarvisAudioEngine } from '../src/audio';
import { WavFile } from '../src/audio/engine/capture';
import { PcmWriter } from '../src/audio/engine/dsp/record';
import { makeGrainBuffer } from '../src/audio/engine/dsp/grainbuffer';
import workletUrl from '../src/audio/engine/engine.worklet.ts?worker&url';

const canvas = document.getElementById('c') as HTMLCanvasElement, g2 = canvas.getContext('2d')!;
const SR = 48000, hz = (m: number) => 440 * 2 ** ((m - 69) / 12);
type Step = (e: JarvisAudioEngine, t: number) => void;
const st = (o = {}) => ({ freq: 220, level: 0.8, tension: 0.35, brightness: 0.5, fm: 0, vibrato: 0.2, unison: 0.5, pan: 0, ...o });
const hm = (o = {}) => ({ root: 110, partials: [1, 1, 1, 1, 1, 0.8, 0.7, 0.6, 0.5, 0.4], stretch: 1, level: 0.8, shimmer: 0.3, pan: 0, ...o });
const gr = (o = {}) => ({ position: 0.4, speed: 0.3, pitch: 0, size: 0.12, spray: 0.1, level: 0.9, ...o });
const once = (() => { const seen = new WeakMap<object, Set<string>>(); return (e: object, k: string, f: () => void) => { const s = seen.get(e) ?? new Set(); seen.set(e, s); if (!s.has(k)) { s.add(k); f(); } }; })();

const pl = (o = {}) => ({ freq: 220, velocity: 0.75, position: 0.6, tone: 0.35, pan: 0, decay: 5, ...o });
const ch = (notes: number[], o = {}) => ({ notes, level: 0.75, brightness: 0.45, attack: 0.15, motion: 0.4, pan: 0, ...o });
const EIGHTH = 0.3;
/** Plays a list of [eighth, midi, velocity] once, looping every `bars` bars. */
const riff = (e: JarvisAudioEngine, t: number, notes: number[][], bars: number, o = {}) => {
  const k = Math.floor(t / EIGHTH), at = k % (bars * 8);
  once(e, 'riff' + k, () => { for (const [i, m, v] of notes) if (i === at) e.pluck(pl({ freq: hz(m), velocity: v, pan: (m - 57) / 24, ...o })); });
};
const RIFF = [[0, 40, 0.9], [2, 52, 0.6], [3, 55, 0.7], [4, 59, 0.8], [6, 57, 0.6], [7, 55, 0.5], [8, 45, 0.9], [10, 52, 0.6], [11, 60, 0.75], [12, 64, 0.85], [14, 62, 0.6], [15, 59, 0.5]];
const CHORDS = [[[45, 52, 57], [60, 64, 67, 71]], [[41, 48, 53], [57, 60, 64, 69]], [[36, 43, 48], [55, 60, 64, 67]], [[43, 50, 55], [59, 62, 67, 69]]];

const scenarios: Record<string, [number, Step]> = {
  strings: [14, (e, t) => { if (t < 9.6) riff(e, t, RIFF, 2, { tone: t < 4.8 ? 0.15 : 0.85 }); }],
  bend: [9, (e, t) => {
    const w = window as any; once(e, 'a', () => { w.a = e.pluck(pl({ freq: 110, decay: 9 })); w.b = e.pluck(pl({ freq: 165, tone: 0.9, decay: 9, pan: 0.5 })); });
    if (t > 1 && t < 5) e.bendPluck(w.a, 110 * 2 ** ((Math.min(1, (t - 1) / 1.5) * 12 - (t > 3 ? 7 : 0)) / 12)); e.bendPluck(w.b, 165 * (1 + 0.02 * Math.sin(t * 30))); if (t > 6) once(e, 'm', () => e.mutePluck(w.a));
  }],
  steal: [6, (e, t) => { const k = Math.floor(t / 0.05); if (t < 3) once(e, 's' + k, () => e.pluck(pl({ freq: 110 * 2 ** ((k * 5 % 24) / 12), decay: 10 }))); }],
  chords: [13, (e, t) => {
    const c = CHORDS[Math.floor(t / 2.4) % 4], pluck = t > 4.8 ? 0.8 : 0.1; if (t > 9.6) { e.chord('left', null); e.chord('right', null); return; }
    e.chord('left', ch(c[0], { pan: -0.3, attack: pluck })); e.chord('right', ch(c[1], { pan: 0.3, attack: pluck, brightness: 0.35 + 0.25 * Math.sin(t) }));
  }],
  song: [21, (e, t) => {
    const c = CHORDS[Math.floor(t / 2.4) % 4], end = t > 19.2;
    e.chord('left', end ? null : ch(c[0], { pan: -0.3, level: 0.6 })); e.chord('right', end ? null : ch(c[1], { pan: 0.3, level: 0.6 }));
    if (!end) riff(e, t, RIFF.map(([i, , v], j) => [i, [...c[1], c[0][1] + 12][j % 5] + (j % 3 === 2 ? 12 : 0), v]), 2);
    if (t > 4.8) once(e, 'beat', () => { e.drums.generate(0.5, 0); e.drums.playing = true; });
    e.stretch(t > 9.6 && !end ? st({ freq: hz([69, 67, 64, 62][Math.floor(t / 1.2) % 4]), level: 0.45, tension: 0.3 }) : null); if (end) once(e, 'stop', () => { e.drums.playing = false; });
  }],
  loudest: [6, (e, t) => {
    once(e, 'fx', () => { e.setFx({ reverb: 0, delay: 0 }); e.drums.generate(1, 0); e.drums.playing = true; });
    e.chord('left', ch([33, 40, 45, 52, 57, 60], { level: 1, brightness: 1, attack: 1 })); e.chord('right', ch([57, 60, 64, 67, 71, 76], { level: 1, brightness: 1, attack: 1 }));
    const k = Math.floor(t / 0.15); once(e, 'l' + k, () => { for (let i = 0; i < 6; i++) e.pluck(pl({ freq: 82 * 2 ** (i * 5 / 12), velocity: 1, tone: 1, decay: 8 })); });
  }],
  kick: [2, (e, t) => { if (t > 0.2) once(e, 'k', () => { e.setFx({ reverb: 0, delay: 0 }); e.drums.hit('kick', 1); }); }],
  stretchNotes: [9, (e, t) => { const n = [57, 60, 64, 69, 72, 45][Math.floor(t / 1.1)]; e.stretch(t < 6.4 ? st({ freq: hz(n ?? 45), tension: 0.15 + 0.12 * Math.floor(t / 1.1) }) : null); }],
  stretchSweep: [8, (e, t) => e.stretch(t < 6.5 ? st({ freq: hz(45 + 12 * Math.max(0, Math.sin(t))), tension: Math.min(1, t / 5), brightness: 0.2 + 0.7 * Math.min(1, t / 5), fm: t > 4 ? Math.min(1, (t - 4) / 2) : 0, unison: 0.7 }) : null)],
  harmonics: [9, (e, t) => e.harmonics(t < 7 ? hm({ partials: Array.from({ length: 10 }, (_, i) => (t > i * 0.3 ? 1 : 0)), stretch: t < 4 ? 1 : 1 + 0.5 * Math.sin((t - 4) * 2) }) : null)],
  grain: [10, (e, t) => {
    if (t < 3) e.stretch(st({ freq: hz([57, 60, 64][Math.floor(t)] ?? 64) })); else e.stretch(null);
    if (t > 3) once(e, 'cap', () => void e.captureGrain(3).then((p) => { (window as any).peaks = Array.from(p); }));
    e.grain(t > 4.5 && t < 9 ? gr({ speed: t < 6 ? 0 : t < 7.5 ? 0.25 : -1, pitch: t > 8.2 ? 12 : 0, position: 0.5 }) : null);
  }],
  fxTour: [14, (e, t) => {
    e.harmonics(hm({ level: 0.6 })); e.stretch(st({ freq: 165, level: 0.5 }));
    e.setFx({ filter: t < 2 ? 0.5 : t < 4 ? 0.5 - (t - 2) * 0.24 : t < 6 ? 0.5 + (t - 4) * 0.22 : 0.5, resonance: 0.6, crush: t > 6 && t < 8 ? (t - 6) / 2 : 0, riser: t > 8 && t < 11 ? (t - 8) / 3 : 0, delay: 0.4, reverb: 0.5 });
    if (t > 11) once(e, 'drop', () => { e.stretch(null); e.drop(1); }); for (let i = 0; i < 8; i++) e.setBand(i, t > 12.5 ? (i < 3 ? 12 : -18) : 0);
    if (t > 11) e.stretch(null);
  }],
  duck: [5, (e, t) => {
    once(e, 'beat', () => { for (const s of [0, 4, 8, 12]) e.drums.setStep(0, s, 1); e.drums.playing = true; e.setFx({ reverb: 0, delay: 0 }); });
    e.harmonics(hm({ root: 440, shimmer: 0, partials: [1] })); if (t > 2.5) once(e, 'stop', () => { e.drums.playing = false; });
  }],
  everything: [8, (e, t) => {
    once(e, 'beat', () => { e.drums.generate(0.9, 0); e.drums.playing = true; });
    e.harmonics(hm({ level: 1 })); e.stretch(st({ level: 1, freq: 110, tension: 0.8 })); e.grain(gr({ level: 1 })); e.setFrequencyShift(t > 4 && t < 6 ? 40 : 0);
    for (let i = 0; i < 8; i++) e.setBand(i, 6); e.setFx({ reverb: 0.6, delay: 0.5, width: 1 }); if (t > 6) once(e, 'd', () => e.drop(1));
  }],
};

async function render(name: string) {
  const [dur, step] = scenarios[name];
  const ctx = new OfflineAudioContext(2, dur * SR, SR), e = createEngineOn(ctx);
  e.setVolume(1); await e.start();
  await new Promise((r) => setTimeout(r, 400)); // built-in pad and port messages
  const hist: number[][] = [], dt = 1 / 60;
  for (let k = 1; k * dt < dur; k++) void ctx.suspend(k * dt).then(async () => {
    (e.transport as any).tick?.(); step(e, k * dt); e.update(dt); const a = e.analysis;
    hist.push([a.level, a.bass, a.mid, a.treble, a.beatPhase, +a.beat, ...a.bands]);
    if (k % 6 === 0) await new Promise((r) => setTimeout(r)); // let worklet port messages through
    void ctx.resume();
  });
  step(e, 0);
  const t0 = performance.now(), buf = await ctx.startRendering();
  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  let peak = 0, nan = 0, sum = 0, diff = 0; const jerk: [number, number][] = [];
  for (let i = 0; i < L.length; i++) { const v = L[i]; if (!Number.isFinite(v)) nan++; peak = Math.max(peak, Math.abs(v), Math.abs(R[i])); sum += v * v; diff += (v - R[i]) ** 2; }
  // Click detector: high-passed peak of 1 ms windows compared with the loudest within 4-30 ms on either side.
  const w = 48, hp = new Float32Array(Math.floor(L.length / w));
  for (let b = 0; b < hp.length; b++) for (let i = b * w + 3; i < b * w + w; i++) hp[b] = Math.max(hp[b], Math.abs(L[i] - 3 * L[i - 1] + 3 * L[i - 2] - L[i - 3]));
  for (let b = 40; b < hp.length - 40; b++) { let m = 0, q = 0; for (let j = 4; j < 30; j++) { m = Math.max(m, hp[b - j]); q = Math.max(q, hp[b + j]); } const r = hp[b] / (Math.max(m, q) + 1e-4); if (r > 1.6) jerk.push([+(b * w / SR).toFixed(3), +r.toFixed(1)]); }
  draw(name, L, R, hist);
  const file = new WavFile(), pcm = new PcmWriter(16384, (c) => file.add(c)); for (let i = 0; i + 128 <= L.length; i += 128) pcm.write(L.subarray(i, i + 128), R.subarray(i, i + 128), 128); pcm.flush();
  (window as any).wav = file.finish(SR);
  // Loudness per octave (dB, whole render) and the loudest 400 ms.
  const oct = [31, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000].map((f) => { const p = bandPower(L, f / Math.SQRT2, f * Math.SQRT2); return +(10 * Math.log10(p + 1e-12)).toFixed(1); });
  let loud = 0; for (let i = 0; i + 19200 < L.length; i += 4800) { let q = 0; for (let j = i; j < i + 19200; j++) q += L[j] * L[j] + R[j] * R[j]; loud = Math.max(loud, q / 38400); }
  await e.dispose();
  return { name, peak, nan, rmsDb: +(10 * Math.log10(sum / L.length)).toFixed(1), sideDb: +(10 * Math.log10(diff / L.length / 4)).toFixed(1), oct, loudestDb: +(10 * Math.log10(loud)).toFixed(1), clicks: jerk.length, worst: jerk.sort((a, b) => b[1] - a[1]).slice(0, 8), wallMs: Math.round(performance.now() - t0), audioMs: dur * 1000 };
}

function fft(re: Float64Array, im: Float64Array) {
  const n = re.length; for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let s = 2; s <= n; s <<= 1) { const a = (-2 * Math.PI) / s; for (let i = 0; i < n; i += s) for (let k = 0; k < s / 2; k++) { const c = Math.cos(a * k), d = Math.sin(a * k), u = i + k, v = u + s / 2, x = re[v] * c - im[v] * d, y = re[v] * d + im[v] * c; re[v] = re[u] - x; im[v] = im[u] - y; re[u] += x; im[u] += y; } }
}
function bandPower(x: Float32Array, a: number, b: number) {
  const N = 4096, re = new Float64Array(N), im = new Float64Array(N); let p = 0, k = 0;
  for (let s = 0; s + N <= x.length; s += N * 2, k++) {
    for (let i = 0; i < N; i++) { re[i] = x[s + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)); im[i] = 0; } fft(re, im);
    for (let i = Math.max(1, Math.round(a * N / SR)); i < b * N / SR && i < N / 2; i++) p += re[i] ** 2 + im[i] ** 2;
  }
  return (2 * p) / (k * N * N * 0.375);
}
function draw(name: string, L: Float32Array, R: Float32Array, hist: number[][]) {
  const W = canvas.width; g2.fillStyle = '#04080f'; g2.fillRect(0, 0, W, canvas.height);
  g2.strokeStyle = '#35e0ff'; g2.beginPath();
  for (let x = 0; x < W; x++) { let a = 1, b = -1; for (let i = Math.floor((x / W) * L.length), z = Math.floor(((x + 1) / W) * L.length); i < z; i++) { a = Math.min(a, L[i]); b = Math.max(b, L[i]); } g2.moveTo(x + 0.5, 80 - b * 75); g2.lineTo(x + 0.5, 81 - a * 75); } g2.stroke();
  const N = 4096, H = 620, img = g2.createImageData(W, H), re = new Float64Array(N), im = new Float64Array(N);
  for (let x = 0; x < W; x++) {
    const c = Math.floor((x / W) * L.length) - N / 2; for (let i = 0; i < N; i++) { const s = c + i; re[i] = s >= 0 && s < L.length ? ((L[s] + R[s]) / 2) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)) : 0; im[i] = 0; } fft(re, im);
    for (let y = 0; y < H; y++) { const f = 30 * (20000 / 30) ** (1 - y / H), b = (f * N) / SR, k = Math.floor(b), t = b - k; const m = Math.hypot(re[k], im[k]) * (1 - t) + Math.hypot(re[k + 1], im[k + 1]) * t; const v = Math.min(1, Math.max(0, (20 * Math.log10((m * 4) / N + 1e-9) + 90) / 80)); const o = (y * W + x) * 4; img.data[o] = 255 * v ** 3; img.data[o + 1] = 230 * v ** 1.5; img.data[o + 2] = 60 + 195 * v; img.data[o + 3] = 255; }
  }
  g2.putImageData(img, 0, 165);
  const y0 = 790, h = 220; hist.forEach((r, i) => { const x = (i / hist.length) * W; for (let b = 0; b < 64; b++) { g2.fillStyle = `hsl(${190 - 150 * r[6 + b]} 90% ${r[6 + b] * 65}%)`; g2.fillRect(x, y0 + h - ((b + 1) * h) / 64, W / hist.length + 1, h / 64 + 0.5); } });
  ['#fff', '#ffb347', '#35e0ff', '#a0f'].forEach((c, k) => { g2.strokeStyle = c; g2.beginPath(); hist.forEach((r, i) => g2.lineTo((i / hist.length) * W, 1140 - r[k] * 110)); g2.stroke(); });
  g2.fillStyle = '#ffb347'; g2.fillText(name + '  wave | spectrogram 30 Hz-20 kHz | analysis bands | level(white) bass(amber) mid(cyan) treble(violet)', 8, 12);
}

/** Real-time factor per processor: seconds of CPU per second of audio, idle and working. */
async function rtf() {
  const out: Record<string, { idle: number; busy: number }> = {}, dur = 20;
  const set: Record<string, Record<string, number>> = {
    'jr-stretch': { gate: 1, level: 1, tension: 0.7, fm: 1, unison: 1, vibrato: 1 }, 'jr-harmonics': { gate: 1, level: 1, shimmer: 1, ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => ['p' + i, 1])) },
    'jr-pluck': {}, 'jr-chord': { level: 1, motion: 1 }, 'jr-grain': { gate: 1, level: 1, size: 0.02, speed: 0.3 }, 'jr-shift': { hz: 100 }, 'jr-crush': { amount: 0.5 }, 'jr-strip': { filter: 0.2, resonance: 0.5 }, 'jr-riser': { amount: 0.8 }, 'jr-limiter': {}, 'jr-ring': {}, 'jr-wav': {},
  };
  const time = async (name: string | null, p: Record<string, number>, busy: boolean) => {
    const ctx = new OfflineAudioContext(2, dur * SR, SR); await ctx.audioWorklet.addModule(workletUrl);
    const src = new AudioBufferSourceNode(ctx, { loop: true }), b = ctx.createBuffer(2, SR, SR); for (let c = 0; c < 2; c++) { const x = b.getChannelData(c); for (let i = 0; i < SR; i++) x[i] = Math.random() * 0.8 - 0.4; } src.buffer = b; src.start();
    if (name) { const inputs = /stretch|harm|grain|riser|pluck|chord/.test(name) ? 0 : 1, w = new AudioWorkletNode(ctx, name, { numberOfInputs: inputs, outputChannelCount: [2] });
      if (busy) for (const k in p) w.parameters.get(k)!.value = p[k];
      if (name === 'jr-grain') { const x = new Float32Array(SR * 4).map((_, i) => 0.5 * Math.sin(i * 0.03)); w.port.postMessage(makeGrainBuffer(x, x, SR)); }
      if (name === 'jr-pluck' && busy) for (let i = 0; i < 16; i++) w.port.postMessage({ t: 'pluck', id: i + 1, freq: 80 * (1 + i * 0.4), velocity: 1, position: 0.5, tone: 0.8, pan: 0, decay: 12 });
      if (name === 'jr-chord' && busy) w.port.postMessage([45, 52, 57, 60, 64, 67]);
      if (name === 'jr-wav' && busy) w.port.postMessage('start');
      await new Promise((r) => setTimeout(r, 200)); // messages must arrive before the rendering starts
      if (inputs) src.connect(w); w.connect(ctx.destination); } else src.connect(ctx.destination);
    const t = performance.now(); await ctx.startRendering(); return (performance.now() - t) / (dur * 1000);
  };
  await time('jr-limiter', {}, true); const base = Math.min(await time(null, {}, false), await time(null, {}, false));
  for (const name in set) out[name] = { idle: +((await time(name, set[name], false)) - base).toFixed(4), busy: +((await time(name, set[name], true)) - base).toFixed(4) };
  // The complete engine, every instrument and effect sounding, without control updates.
  const ctx = new OfflineAudioContext(2, dur * SR, SR), e = createEngineOn(ctx); await e.start(); await new Promise((r) => setTimeout(r, 500));
  for (let i = 0; i < 16; i++) e.pluck(pl({ freq: 80 * (1 + i * 0.4), tone: 0.8, decay: 12 })); e.chord('left', ch([45, 52, 57, 60, 64])); e.chord('right', ch([57, 60, 64, 67, 71]));
  e.stretch(st({ level: 1, fm: 1 })); e.harmonics(hm()); e.grain(gr({ size: 0.05 })); e.setFrequencyShift(50); e.setFx({ filter: 0.3, reverb: 0.6, delay: 0.5, crush: 0.3, riser: 0.7 });
  await new Promise((r) => setTimeout(r, 200));
  const t = performance.now(); await ctx.startRendering(); const full = +((performance.now() - t) / (dur * 1000)).toFixed(4); await e.dispose();
  return { base: +base.toFixed(4), full, ...out };
}

/** The whole public API in real time (browser must be muted). */
async function live() {
  const e = createAudioEngine(), log: Record<string, unknown> = {}, wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // Everything must be callable before start.
  e.stretch(st()); e.stretch(null); e.harmonics(hm()); e.grain(gr()); e.grain(null); e.setBand(3, 5); e.setBand(3, 0); e.setBand(99, 3); e.setFrequencyShift(5); e.setFrequencyShift(0); e.setFx({ reverb: NaN, delay: 0.3 }); e.drop(1); e.setVolume(0.5); e.chord('left', ch([60])); e.chord('left', null); e.bendPluck(0, 200); e.mutePluck(7); e.startCapture(); e.update(0.016);
  log.early = [e.pluck(pl()), e.voice.state, e.voice.level, e.voice.pitch]; e.voice.set({ dry: 1, pitch: 0, formant: 0, harmonies: [], harmonyLevel: 0, tune: 0, key: 0, scale: 'minor', vocoder: 0, carrier: [], freeze: 0, delay: 0.2, reverb: 0.2 });
  log.emptyWav = (await e.stopCapture()).size; log.looper = [e.looper.tracks.length, e.looper.bars]; e.looper.toggle(0); e.looper.toggle(0); e.looper.bars = 1; e.looper.clearAll();
  log.earlyPeaks = Math.max(...(await e.captureGrain())); log.before = [e.ready, e.ctx.state, e.analysis.level];
  await Promise.all([e.start(), e.start()]); log.after = [e.ready, e.ctx.state, e.looper.bars];
  let on = true, frames = 0, beats = 0, maxLevel = 0, cost = 0; const bandMax = new Float32Array(64);
  const tick = (now: number) => { if (!on) return; frames++; const t = now / 1000, t0 = performance.now(); e.stretch(st({ freq: 165 + 10 * Math.sin(t) })); e.harmonics(hm({ pan: Math.sin(t) })); e.update(1 / 60); cost += performance.now() - t0; if (e.analysis.beat) beats++; maxLevel = Math.max(maxLevel, e.analysis.level); e.analysis.bands.forEach((v, i) => (bandMax[i] = Math.max(bandMax[i], v))); requestAnimationFrame(tick); }; requestAnimationFrame(tick);
  await wait(600); e.startCapture(); const c0 = e.ctx.currentTime; await wait(3000); log.capturing = e.capturing; const blob = await e.stopCapture(), c1 = e.ctx.currentTime;
  const v = new DataView(await blob.arrayBuffer()); let pk = 0; for (let i = 44; i < v.byteLength; i += 2) pk = Math.max(pk, Math.abs(v.getInt16(i, true)) / 32768);
  log.wav = { size: blob.size, type: blob.type, dataBytes: v.getUint32(40, true), seconds: (blob.size - 44) / 4 / 48000, ctxSeconds: c1 - c0, peak: pk };
  const pks = await e.captureGrain(2); log.capture = [pks.length, Math.max(...pks), Math.min(...pks)]; e.stretch(null); e.harmonics(null); on = false;
  for (let i = 0; i < 60; i++) { e.grain(gr({ speed: 0.5 })); e.update(1 / 60); await wait(16); } log.playhead = e.grainPlayhead; log.grainLevel = e.analysis.level; e.grain(null);
  log.frames = frames; log.beats = beats; log.maxLevel = maxLevel; log.bandMax = Array.from(bandMax, (x) => +x.toFixed(2)); log.mainThreadMsPerFrame = cost / frames; log.latency = [e.ctx.baseLatency, e.ctx.outputLatency];
  await e.suspend(); log.suspended = e.ctx.state; await e.start(); log.resumed = e.ctx.state; await e.dispose(); log.end = e.ctx.state;
  return log;
}
/** Pluck, bend, mute, chord, fake microphone and the loop box in real time. */
async function plucks() {
  const e = createAudioEngine(), wait = (ms: number) => new Promise((r) => setTimeout(r, ms)), log: Record<string, unknown> = {};
  e.setFx({ reverb: 0, delay: 0 }); await e.start(); await wait(300);
  const quiet = () => e.analysis.level, tap = async (ms: number) => { let m = 0; for (let i = 0; i < ms / 16; i++) { e.update(1 / 60); m = Math.max(m, quiet()); await wait(16); } return m; };
  log.silence = await tap(200); const id = e.pluck(pl({ freq: 220, decay: 6 })); log.id = id; log.pluck = await tap(300);
  for (let i = 0; i < 30; i++) { e.bendPluck(id, 220 * (1 + i / 60)); e.update(1 / 60); await wait(16); }
  const w = e.analysis.waveform; let z = 0; for (let i = 1; i < 512; i++) if (w[i - 1] <= 0 && w[i] > 0) z++; log.crossings = z;
  e.mutePluck(id); await tap(900); log.muted = quiet();
  e.chord('left', ch([57, 60, 64])); log.chord = await tap(300); e.chord('left', null); await tap(2500); log.chordGone = quiet();
  e.looper.bars = 1; e.transport.bpm = 160; e.looper.toggle(0); for (let i = 0; i < 300 && e.looper.tracks[0].state !== 'recording'; i++) await tap(16);
  await e.voice.start(); log.voice = e.voice.state; e.pluck(pl()); for (let i = 0; i < 300 && e.looper.tracks[0].state !== 'playing'; i++) await tap(16);
  log.voiceLevel = e.voice.level; e.voice.stop(); log.voiceOff = e.voice.state; await tap(2500); log.looped = Math.max(...e.looper.tracks[0].peaks); log.loopLevel = await tap(1500);
  await e.dispose(); return log;
}
/** Records a one-bar loop of the string through the real loop box, then plays it alone. */
async function loop() {
  const e = createAudioEngine(), log: Record<string, unknown> = {}, wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  e.transport.bpm = 160; e.looper.bars = 1; await e.start();
  let play = true; const id = setInterval(() => { e.stretch(play ? st({ freq: 220 }) : null); e.update(1 / 60); }, 16);
  await wait(300); e.looper.toggle(0); await wait(100); log.a = e.looper.tracks[0].state;
  for (let i = 0; i < 80 && e.looper.tracks[0].state !== 'playing'; i++) await wait(50); log.b = e.looper.tracks[0].state;
  play = false; e.setFx({ reverb: 0, delay: 0 }); await wait(6000); log.loopOnly = [e.analysis.level, Math.max(...e.looper.tracks[0].peaks)];
  e.setFrequencyShift(200); await wait(500); log.shifted = e.analysis.level; e.setFrequencyShift(0);
  const pk = await e.captureGrain(1); log.captureOfLoop = Math.min(...pk) > 0.05; e.looper.clear(0); await wait(5000); log.cleared = [e.looper.tracks[0].state, e.analysis.level];
  e.drums.hit('kick', 1); await wait(120); log.kick = e.analysis.level; clearInterval(id); await e.dispose(); return log;
}
Object.assign(window, { harness: { render, rtf, live, loop, plucks, create: createAudioEngine, names: Object.keys(scenarios) } });
const bar = document.getElementById('bar')!; for (const n of Object.keys(scenarios)) { const b = document.createElement('button'); b.textContent = n; b.onclick = () => render(n).then(console.log); bar.append(b); }
document.title = 'ready';
