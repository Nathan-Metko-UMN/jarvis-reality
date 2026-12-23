// Proves the worklet, clock worker and drums in a real (muted, headless) browser: dev server, then production build.
// node dev/rhythm-check.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, build, preview } from 'vite';
import { chromium } from 'playwright-core';

const PORT = 5205, OUT = 'tests/out/rhythm', DIST = `${OUT}/dist`;
mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream'] });

async function check(label, base) {
  const page = await browser.newPage({ viewport: { width: 950, height: 760 } });
  const errors = [];
  page.on('response', x => { if (x.status() >= 400) errors.push(x.url()); });
  page.on('pageerror', e => errors.push(String(e))); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(`${base}/dev/rhythm.html`);
  await page.waitForFunction(() => window.rhythm, null, { timeout: 30000 });
  const result = await page.evaluate(async () => {
    const { ctx, transport, drums, looper, voice, log, hits, beat } = window.rhythm;
    await ctx.resume();
    const sr = ctx.sampleRate, sleep = ms => new Promise(r => setTimeout(r, ms));
    const until = async (f, ms = 15000) => { const t = performance.now(); while (!f()) { if (performance.now() - t > ms) throw new Error('timeout ' + f); await sleep(5); } };
    const r = { sampleRate: sr };
    transport.bpm = 150; // 1 bar = 1.6 s
    looper.bars = 1; drums.generate(0.7, 2);
    log.on = true;
    looper.toggle(0); drums.playing = true; voice.gain.value = 0.2;
    await until(() => looper.tracks[0].state === 'recording'); r.armedToRecording = transport.positionBars();
    drums.hit('kick', 1); await sleep(300); drums.hit('snare', 0.8, true); drums.hit('hat', 0.5); await sleep(300); drums.hit('clap', 0.9);
    await until(() => looper.tracks[0].state === 'playing');
    voice.gain.value = 0;
    r.peaks = Math.max(...looper.tracks[0].peaks);
    await sleep(3400);
    const bar = 1.6 * sr, t0 = transport.map.t[0] * sr;
    const at = (f, ch) => { const i = f - log.first; return log.blocks[Math.floor(i / 128)][i % 128 + 128 * ch]; };
    const s = Math.round(t0 + bar); let worst = 0, energy = 0;
    for (let c = 1; c < 3; c++) { const p = Math.round(t0 + bar * (1 + c)); for (let i = 0; i < bar - 400; i++) { const a = at(s + i, 0), b = at(p + i, 1); if (Math.abs(a - b) > 1e-6 && !r.firstBad) r.firstBad = [c, i, a, b]; worst = Math.max(worst, Math.abs(a - b)); energy += a * a; } }
    r.worstDifference = worst; r.rms = Math.sqrt(energy / bar / 2); r.gaps = log.gaps;
    log.on = false; log.blocks.length = 0; log.first = -1;
    // Tempo change, overdub, mute, undo, clear.
    for (let i = 0; i < 40; i++) { transport.bpm = 150 - i; await sleep(16); }
    looper.overdub(0); await until(() => looper.tracks[0].state === 'overdub'); drums.hit('tom', 1, true); await sleep(300);
    looper.overdub(0); await until(() => looper.tracks[0].state === 'playing');
    looper.toggle(0); await until(() => looper.tracks[0].state === 'muted'); looper.toggle(0); await until(() => looper.tracks[0].state === 'playing');
    looper.undo(0); looper.clear(0); await until(() => looper.tracks[0].state === 'empty'); looper.undo(0); await until(() => looper.tracks[0].state === 'playing');
    r.progress = looper.tracks[0].progress; r.level = looper.tracks[0].level;
    looper.bars = 2; looper.toggle(1); looper.toggle(3); looper.toggle(3); await until(() => looper.tracks[1].state === 'recording'); drums.hit('kick', 1);
    // Announced hits against the grid.
    hits.length = 0; await sleep(1200);
    const seq = hits.map(h => { const b = transport.map.beatAt(h.at - (ctx.outputLatency || 0)) * 4; return (b - Math.round(b)) * 15 / transport.bpm * 1000; });
    r.hits = seq.length; r.hitErrorMs = Math.max(...seq.map(Math.abs));
    r.step = drums.step; r.states = looper.tracks.map(t => t.state).join();
    return r;
  });
  result.drums = await page.evaluate(async () => {
    const { offlineDrums } = window.rhythm;
    const first = (x, from) => { for (let i = from; i < x.length; i++) if (Math.abs(x[i]) > 1e-5) return i; return -1; };
    const peak = (x, a, b) => { let m = 0; for (let i = a; i < b; i++) m = Math.max(m, Math.abs(x[i])); return m; };
    const diff = (x, a, b) => { let d = 0, e = 0; for (let i = a + 1; i < b; i++) { d += (x[i] - x[i - 1]) ** 2; e += x[i] ** 2; } return d / e; };
    const r = {};
    const [live, beat] = await offlineDrums([[0.25, 0, 1], [1, 2, 1]], 2, [['rim', 1]]);
    r.kickStart = first(beat, 100) - 12000; r.hatStart = first(beat, 47990) - 48000; r.livePeak = peak(live, 0, 4800); r.kickPeak = peak(beat, 12000, 30000);
    const [, open] = await offlineDrums([[0.1, 3, 1]], 1), [, cut] = await offlineDrums([[0.1, 3, 1], [0.2, 2, 0.02]], 1);
    r.openTail = peak(open, 12000, 14000); r.chokedTail = peak(cut, 12000, 14000);
    const [, soft] = await offlineDrums([[0, 1, 0.3]], 1), [, hard] = await offlineDrums([[0, 1, 1]], 1);
    r.softPeak = peak(soft, 0, 9000); r.hardPeak = peak(hard, 0, 9000); r.softBright = diff(soft, 0, 9000); r.hardBright = diff(hard, 0, 9000);
    r.ok = Math.abs(r.kickStart) < 4 && Math.abs(r.hatStart) < 4 && r.livePeak > 0.1 && r.kickPeak > 0.7 && r.chokedTail < r.openTail * 0.1 && r.softPeak < r.hardPeak * 0.4 && r.softBright < r.hardBright * 0.7;
    return r;
  });
  await page.screenshot({ path: `${OUT}/${label}.png` });
  result.afterDispose = await page.evaluate(async () => {
    const { drums, looper, transport } = window.rhythm;
    transport.stop(); await new Promise(r => setTimeout(r, 100)); looper.dispose(); drums.dispose(); transport.dispose();
    return 'ok';
  });
  await page.close();
  console.log(label, JSON.stringify(result, null, 1), 'errors:', JSON.stringify(errors));
  const ok = !errors.length && result.worstDifference < 1e-6 && result.rms > 0.01 && result.gaps.length < 40 && result.peaks > 0.1 && result.hitErrorMs < 60 && result.drums.ok;
  console.log(label, ok ? 'PASS' : 'FAIL');
  return { label, ok, result, errors };
}

const all = [];
const dev = await createServer({ server: { port: PORT, strictPort: true, host: '127.0.0.1' }, cacheDir: `${OUT}/.vite`, logLevel: 'warn' });
await dev.listen();
try { all.push(await check('dev', `http://127.0.0.1:${PORT}`)); } catch (e) { console.log('dev FAILED', e); all.push({ ok: false }); }
await dev.close();
await build({ logLevel: 'warn', build: { outDir: DIST, emptyOutDir: true, copyPublicDir: false, rollupOptions: { input: 'dev/rhythm.html' } } });
const prod = await preview({ build: { outDir: DIST }, preview: { port: PORT, strictPort: true, host: '127.0.0.1' }, logLevel: 'warn' });
try { all.push(await check('production', `http://127.0.0.1:${PORT}`)); } catch (e) { console.log('production FAILED', e); all.push({ ok: false }); }
await new Promise(r => prod.httpServer.close(r) || setTimeout(r, 500)).catch(() => {});
await browser.close();
writeFileSync(`${OUT}/check.json`, JSON.stringify(all, null, 1));
process.exit(all.every(x => x.ok) ? 0 : 1);
