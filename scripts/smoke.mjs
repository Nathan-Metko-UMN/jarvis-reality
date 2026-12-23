// Drives the real Electron app and takes screenshots.
//   node scripts/smoke.mjs sim|camera [outDir] [exe]     camera needs CLIP=<fake camera .mjpeg/.y4m>
import { _electron } from 'playwright-core';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLog } from '../src/diag/format.ts';
const [kind = 'sim', out = 'tests/out/smoke', exe] = process.argv.slice(2); mkdirSync(out, { recursive: true });
const clip = process.env.CLIP, errors = new Set();
const saves = mkdtempSync(join(tmpdir(), 'jarvis-saves-'));
const app = await _electron.launch({ env: { ...process.env, JARVIS_SAVE_DIR: saves }, executablePath: exe ?? createRequire(import.meta.url)('electron'), args: [...(exe ? [] : ['.']), '--mute-audio',
  '--use-fake-device-for-media-stream', ...(clip ? [`--use-file-for-fake-video-capture=${clip}`] : []), `--user-data-dir=${mkdtempSync(join(tmpdir(), 'jarvis-'))}`] });
const page = await app.firstWindow();
page.on('console', m => { if (/error|warn/.test(m.type()) && !/XNNPACK/.test(m.text())) errors.add(`${m.type()}: ${m.text().slice(0, 300)}`); });
page.on('pageerror', e => errors.add('pageerror: ' + e.message));
await page.waitForFunction(() => window.__jarvis, null, { timeout: 20000 });
const shot = n => page.screenshot({ path: `${out}/${kind}-${n}.png` }), wait = ms => page.waitForTimeout(ms);
const hands = (l, r) => page.evaluate(([l, r]) => { __jarvis.sim.setHand('left', l); __jarvis.sim.setHand('right', r); }, [l, r]);
const instrument = i => page.evaluate(i => { __jarvis.music.instrument = i; }, i);
const level = () => page.evaluate(() => +__jarvis.audio.analysis.level.toFixed(3));
const P = (x, y, o = {}) => ({ palm: { x, y, z: -2.5 }, ...o });
const FLAT = [0, 0, 0, 0, 0], FIST = [1, 1, 1, 1, 1], TWO = [1, 0, 0, 1, 1], THREE = [1, 0, 0, 0, 1];
await page.evaluate(() => __jarvis.settings.set({ seenIntro: true }));
if (kind === 'sim') {
  await wait(1200); await shot('01-start');
  await page.getByText('Use mouse instead').click(); await wait(1800); await shot('02-workspace');
  await page.evaluate(() => __jarvis.sim.setHead({ x: 2, y: 1, z: 6 })); await wait(900); await shot('03-head');
  await page.evaluate(() => __jarvis.sim.setHead({ x: 0, y: 0, z: 6 }));
  await page.evaluate(() => __jarvis.setMode('music')); await wait(1200); await shot('10-strings-rest');
  await hands(null, P(1.6, 1.2, { curl: [1, 0, 1, 1, 1] })); await wait(300);
  for (let y = 1.2; y > -1.6; y -= 0.13) { await hands(null, P(1.6, y, { curl: [1, 0, 1, 1, 1] })); await wait(16); }
  await shot('11-strings-strum'); console.log('strum level', await level());
  await hands(P(-0.35, 0.9, { pinch: 1 }), P(0.35, 0.9, { pinch: 1 })); await wait(250);
  for (let d = 0.35; d < 1.3; d += 0.06) { await hands(P(-d, 0.9, { pinch: 1 }), P(d, 0.9, { pinch: 1 })); await wait(16); }
  await shot('12-strings-create');
  for (const [i, l, r] of [['chords', P(-1.2, 0, { curl: TWO }), P(1.2, 0.3, { curl: THREE })], ['stretch', P(-1.1, 0, { pinch: 1 }), P(1.1, 0.3, { pinch: 1 })],
    ['voice', P(-1.1, 0, { curl: FLAT }), P(1.1, 0.3, { curl: FLAT })], ['time', P(-0.9, 0, { curl: FIST }), P(0.9, 0.1, { curl: FIST })],
    ['beat', P(-1.1, 0, { curl: FLAT }), P(1.1, 0, { pinch: 1 })], ['harmonics', P(-1, 0, { curl: FLAT }), P(1, 0, { curl: FLAT })], ['sculpt', P(-1, 0, { pinch: 1 }), P(1, 0.2, { curl: FLAT })]]) {
    await hands(null, null); await instrument(i); await wait(350); await hands(l, r); await wait(1300); await shot('2-' + i); console.log(i, 'level', await level(), await page.evaluate(() => __jarvis.music.readout()));
  }
} else {
  await page.getByText('Start camera').click();
  await page.waitForFunction(() => __jarvis.camera.status.kind === 'running', null, { timeout: 20000 });
  await wait(2500); await shot('01-workspace');
  await page.evaluate(() => __jarvis.setMode('music'));
  for (const i of ['strings', 'chords', 'stretch', 'voice', 'beat']) { await instrument(i); await wait(2300); await shot('1-' + i); console.log(i, 'level', await level()); }
  console.log(JSON.stringify(await page.evaluate(() => ({ s: __jarvis.camera.status, d: __jarvis.camera.diagnostics, voice: __jarvis.audio.voice.state }))));
  await page.evaluate(() => { __jarvis.settings.set({ arWorkspace: true }); __jarvis.setMode('workspace'); }); await wait(1500); await shot('2-workspace-ar');
}
if (!exe) { // the packaged app would write into the real folders
  await page.evaluate(() => __jarvis.diag.save());
  const log = await readLog(readFileSync(join(saves, readdirSync(saves).find(f => f.endsWith('.json'))), 'utf8'));
  console.log(log.summary.join('\n') + `\n${log.records.length} records, ${log.events.length} events`);
}
console.log('errors', JSON.stringify([...errors], null, 1));
await app.close();
