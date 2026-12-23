// Proves the voice instrument in a real (muted, headless) browser with a fake microphone: dev server, then production build.
// First run the unit tests, they write the recording that is "sung" into the microphone. node dev/voice-check.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build, createServer, preview } from 'vite';
import { chromium } from 'playwright-core';

const configFile = 'dev/voice.vite.config.ts', OUT = 'tests/out/voice', song = resolve(OUT, 'sung-0-before.wav');
if (!existsSync(song)) throw new Error('run npx vitest run tests/voice first');
const flags = ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${song}`];
const accepted = await chromium.launch({ channel: 'msedge', headless: true, args: [...flags, '--use-fake-ui-for-media-stream'] });
const refused = await chromium.launch({ channel: 'msedge', headless: true, args: [...flags, '--deny-permission-prompts'] });

function wav(name, { l, r }, sr) {
  const b = Buffer.alloc(44 + l.length * 4); b.write('RIFF', 0); b.writeUInt32LE(36 + l.length * 4, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(l.length * 4, 40);
  const s = v => Math.round(Math.max(-1, Math.min(1, v)) * 32767); for (let i = 0; i < l.length; i++) { b.writeInt16LE(s(l[i]), 44 + i * 4); b.writeInt16LE(s(r[i]), 46 + i * 4); }
  writeFileSync(`${OUT}/${name}.wav`, b);
}
async function open(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } }), errors = [];
  page.on('pageerror', e => errors.push(String(e))); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.addInitScript(() => { // remember every track that is handed out
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); window.tracks = []; window.asked = [];
    navigator.mediaDevices.getUserMedia = async c => { window.asked.push(c); const s = await real(c); window.tracks.push(...s.getTracks()); return s; };
  });
  await page.goto(`${base}/dev/voice.html`); await page.waitForFunction(() => window.bench, null, { timeout: 30000 });
  return { page, errors };
}

async function check(label, base) {
  const { page, errors } = await open(accepted, base);
  const r = await page.evaluate(async () => {
    const { ctx, out, reverb, voice, set, record, offline } = window.bench, sleep = ms => new Promise(f => setTimeout(f, ms)), r = {};
    await ctx.resume(); r.sampleRate = ctx.sampleRate; r.askedBeforeStart = window.asked.length;
    const starting = voice.start(); r.starting = voice.state; await starting; r.on = voice.state;
    const { deviceId, ...settings } = window.tracks[0].getSettings(); r.track = settings;
    const notes = []; let top = 0; for (let i = 0; i < 80; i++) { await sleep(50); if (voice.pitch) notes.push(voice.pitch); top = Math.max(top, voice.level); }
    r.level = top; r.sungNotes = [...new Set(notes.map(n => Math.round(n)))].sort().join(' ');
    r.takes = {};
    for (const [name, p] of Object.entries({ dry: {}, up7: { pitch: 7 }, choir: { harmonyLevel: 0.8, tune: 1 }, vocoder: { harmonyLevel: 0, vocoder: 1 }, frozen: { vocoder: 0, tune: 0, freeze: 1 } })) {
      set({ pitch: 0, reverb: 0.5, ...p }); await sleep(400); const t = await record(out, 2.2); let e = 0, peak = 0, bad = 0; for (const v of t.l) { e += v * v; peak = Math.max(peak, Math.abs(v)); if (!Number.isFinite(v)) bad++; }
      r.takes[name] = { rms: Math.sqrt(e / t.l.length), peak, bad }; (window.audio ??= {})[name] = t;
    }
    const send = await record(reverb, 0.3); r.reverbSend = Math.sqrt(send.l.reduce((s, v) => s + v * v, 0) / send.l.length);
    // Switch, race, unplug, absent device, stop.
    set({ freeze: 0 }); const live = () => window.tracks.filter(t => t.readyState === 'live').length;
    voice.stop(); r.afterStop = [voice.state, live(), voice.level];
    void voice.start(); voice.stop(); await sleep(500); r.stopWhileStarting = [voice.state, live()];
    await voice.start('not-a-device'); r.missingDevice = [voice.state, live()];
    const inputs = await voice.listInputs(); r.inputs = inputs.length; const other = inputs.find(i => i.id); await voice.start(other.id); r.switched = [voice.state, live()];
    window.tracks.at(-1).dispatchEvent(new Event('ended')); r.unplugged = [voice.state, live()];
    const real = navigator.mediaDevices.getUserMedia; navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('', 'NotFoundError')); await voice.start(); r.noMic = voice.state; navigator.mediaDevices.getUserMedia = real;
    // The processor offline: how late, how expensive.
    const n = ctx.sampleRate * 10, noise = new Float32Array(n), sung = new Float32Array(n); let s = 7; for (let i = 0; i < n; i++) { s = (s * 16807) % 2147483647; noise[i] = 0.1 * (s / 1073741823.5 - 1); sung[i] = 0.3 * Math.max(0, 1 - ((i * 180 / ctx.sampleRate) % 1) * 5) - 0.03; }
    const late = await offline(noise, {}); let best = -1; for (let lag = 0; lag < 3000; lag++) { let c = 0; for (let i = 100000; i < 104000; i++) c += noise[i] * late.l[i + lag]; if (c > best) { best = c; r.latencyMs = lag / ctx.sampleRate * 1000; } }
    r.load = (await offline(sung, { pitch: 5, formant: 0.4, tune: 1, vocoder: 0.5, freeze: 0.5, harmonyLevel: 1, h0: 4, h1: 7, h2: 12, h3: -12, c0: 45, c1: 52, c2: 57, c3: 60, c4: 64, c5: 67 })).load;
    return r;
  });
  if (label === 'dev') {
    for (const name of Object.keys(r.takes)) wav(`browser-${name}`, await page.evaluate(k => ({ l: [...window.audio[k].l], r: [...window.audio[k].r] }), name), r.sampleRate);
    await page.evaluate(() => window.bench.voice.start()); await page.waitForTimeout(600); await page.screenshot({ path: `${OUT}/bench.png` });
  }
  await page.close();
  const no = await open(refused, base); r.refused = await no.page.evaluate(async () => { await window.bench.voice.start(); return window.bench.voice.state; }); await no.page.close();
  console.log(label, JSON.stringify(r, null, 1), 'errors:', errors);
}

try {
  if (process.argv[2] !== 'build') { const dev = await createServer({ configFile }); await dev.listen(); await check('dev', 'http://127.0.0.1:5215'); await dev.close(); }
  if (process.argv[2] !== 'dev') { await build({ configFile, logLevel: 'warn' }); const p = await preview({ configFile, preview: { port: 5215, strictPort: true, host: '127.0.0.1' } }); await check('build', 'http://127.0.0.1:5215'); await p.close(); }
} finally { await accepted.close(); await refused.close(); }
