// Measures real tracking speed in the Electron app on a fake camera clip: node scripts/camera-check.mjs clip.mjpeg [exe] [extra switches]
import { _electron } from 'playwright-core';
import { createRequire } from 'node:module';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const [clip, exe, ...extra] = process.argv.slice(2);
const app = await _electron.launch({ executablePath: exe || createRequire(import.meta.url)('electron'),
  args: [...(exe ? [] : ['.']), '--mute-audio', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${clip}`, `--user-data-dir=${mkdtempSync(join(tmpdir(), 'jarvis-'))}`, ...extra] });
const page = await app.firstWindow(); page.on('console', m => { if (/warn|error/.test(m.type())) console.log(m.type(), m.text().slice(0, 300)); });
await page.waitForFunction(() => window.__jarvis);
await page.evaluate(() => { __jarvis.settings.set({ seenIntro: true }); void __jarvis.startCamera(); });
for (let i = 0; i < 5; i++) {
  await page.waitForTimeout(4000);
  console.log(await page.evaluate(async () => {
    const j = __jarvis, f0 = j.world.renderer.info.render.frame, id0 = j.camera.frame.frameId, t = performance.now();
    await new Promise(r => setTimeout(r, 1000)); const s = (performance.now() - t) / 1000;
    return JSON.stringify({ results: Math.round((j.camera.frame.frameId - id0) / s), latency: j.camera.status.latencyMs | 0, kind: j.camera.status.kind, d: j.camera.diagnostics });
  }));
}
console.log(await app.evaluate(({ app }) => JSON.stringify(app.getGPUFeatureStatus())));
console.log(await page.evaluate(() => { const g = new OffscreenCanvas(1, 1).getContext('webgl2'); const e = g.getExtension('WEBGL_debug_renderer_info'); return g.getParameter(e.UNMASKED_RENDERER_WEBGL); }));
await app.close();
