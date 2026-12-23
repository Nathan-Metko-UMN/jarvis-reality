// Pictures of the workspace from given eye positions: node tests/window/look.mjs <out folder> [built folder] x,y,z ...
import { _electron } from 'playwright-core';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { LAPTOP as L } from './paths.mjs';
const [out, dist = 'dist', ...eyes] = process.argv.slice(2), root = path.resolve(import.meta.dirname, '../..'); mkdirSync(out, { recursive: true });
const app = await _electron.launch({ cwd: root, executablePath: createRequire(import.meta.url)('electron'), env: { ...process.env, JARVIS_DIST: path.resolve(root, dist) }, args: ['.', '--mute-audio', `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'jarvis-'))}`] });
try {
  const page = await app.firstWindow(); page.on('console', m => { if (m.type() === 'error') console.log(m.text().slice(0, 600)); });
  await page.waitForFunction(() => window.__jarvis, null, { timeout: 20000 });
  await (await page.context().newCDPSession(page)).send('Emulation.setDeviceMetricsOverride', { width: L.px[0], height: L.px[1], screenWidth: L.px[0], screenHeight: L.px[1], deviceScaleFactor: 1, mobile: false });
  await page.evaluate(L => { __jarvis.settings.set({ seenIntro: true, screenInches: L.inches }); dispatchEvent(new Event('resize')); }, L); await page.getByText('Use mouse instead').click(); await page.waitForTimeout(1800);
  for (const e of eyes) { const [x, y, z] = e.split(',').map(Number); await page.evaluate(p => __jarvis.sim.setHead(p), { x, y, z }); await page.waitForTimeout(700); await page.screenshot({ path: path.join(out, `${e}.png`) }); }
} finally { await app.close(); }
