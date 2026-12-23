// Runs the real Electron app with simulated hands and takes screenshots: node scripts/smoke.mjs [outDir] [exe]
import { _electron } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const out = process.argv[2] ?? 'tests/out/smoke', exe = process.argv[3]; mkdirSync(out, { recursive: true });
const app = await _electron.launch({ executablePath: exe ?? createRequire(import.meta.url)('electron'),
  args: [...(exe ? [] : ['.']), '--mute-audio', '--use-fake-device-for-media-stream', ...(process.env.CLIP ? [`--use-file-for-fake-video-capture=${process.env.CLIP}`] : []), `--user-data-dir=${process.cwd()}/${out}/profile`] });
const page = await app.firstWindow(); const errors = [];
page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`); });
page.on('pageerror', e => errors.push('pageerror: ' + e.message));
await page.waitForFunction(() => window.__jarvis, null, { timeout: 20000 }).catch(() => errors.push('app never started'));
const shot = n => page.screenshot({ path: `${out}/${n}.png` });
const wait = ms => page.waitForTimeout(ms);
const js = f => page.evaluate(f);
await wait(2000); await shot('01-start');
await js(() => { const j = __jarvis; j.settings.set({ seenIntro: true }); });
await page.getByText('Use mouse instead').click();
await wait(2500); await shot('02-workspace');
await js(() => { __jarvis.sim.setHead({ x: 3, y: 1.5, z: 6 }); }); await wait(1200); await shot('03-head-right');
await js(() => { __jarvis.sim.setHead({ x: -3, y: 0.5, z: 5 });
  __jarvis.sim.setHand('right', { palm: { x: 1.2, y: -0.4, z: -3 }, pinch: 1 }); }); await wait(1200); await shot('04-head-left-hand');
await js(() => { const j = __jarvis; j.sim.setHead({ x: 0, y: 0, z: 6 }); j.setMode('music'); }); await wait(1200);
for (const i of ['stretch', 'harmonics', 'time', 'sculpt', 'beat']) {
  await js(i => { __jarvis.music.instrument = i; }).catch(() => {});
  await page.evaluate(i => { const j = __jarvis; j.music.instrument = i;
    const pose = i === 'time' ? { curl: [1, 1, 1, 1, 1] } : ['stretch', 'sculpt'].includes(i) ? { pinch: 1 } : { curl: [0, 0, 0.1, 0.2, 0] };
    j.sim.setHand('left', { palm: { x: -1.6, y: 0.1, z: -2.5 }, ...pose }); j.sim.setHand('right', { palm: { x: 1.8, y: 0.5, z: -2.5 }, ...pose });
    if (i === 'beat') { j.audio.drums.generate(0.6, 0); j.audio.drums.playing = true; j.audio.transport.start(); } }, i);
  await wait(1500); await shot('1-' + i);
  await js(() => { __jarvis.sim.setHand('left', null); __jarvis.sim.setHand('right', null); }); await wait(500);
}
if (process.env.CLIP) {
  await js(() => { __jarvis.setMode('workspace'); void __jarvis.startCamera(); }); await wait(9000); await shot('9-camera');
  console.log('camera', JSON.stringify(await js(() => { const c = __jarvis.camera, f = c.frame; return { status: c.status, eye: f.head.eye, head: f.head.present, left: [f.hands.left.present, f.hands.left.gesture], right: [f.hands.right.present, f.hands.right.gesture] }; })));
}
console.log(JSON.stringify({ errors: [...new Set(errors)].slice(0, 30), info: await js(() => ({ audio: __jarvis.audio.ready, level: __jarvis.audio.analysis.level, calls: __jarvis.world.renderer.info.render })) }, null, 1));
await app.close();
