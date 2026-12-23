// Where the buttons of the app are: node tests/rig/capture.mjs [built folder]   writes layout.json for the rig.
// Run it after the layout of the interface changed. No camera and no sound is used.
import { _electron } from 'playwright-core';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url)), W = 1440, H = 820, dist = process.argv[2] && path.resolve(process.argv[2]);
const app = await _electron.launch({ cwd: path.resolve(here, '../..'), executablePath: createRequire(import.meta.url)('electron'), env: { ...process.env, ...(dist ? { JARVIS_DIST: dist } : {}) },
  args: ['.', '--mute-audio', '--use-fake-device-for-media-stream', '--force-device-scale-factor=1', `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'jarvis-'))}`] });
try {
  const page = await app.firstWindow(), out = { width: W, height: H };
  await page.waitForFunction(() => window.__jarvis, null, { timeout: 20000 });
  await page.evaluate(() => __jarvis.settings.set({ seenIntro: true })); await page.waitForTimeout(800);
  await app.evaluate(({ BrowserWindow }, [w, h]) => { const b = BrowserWindow.getAllWindows()[0]; b.setFullScreen(false); b.unmaximize(); b.setContentSize(w, h); }, [W, H]);
  await page.getByText('Use mouse instead').click(); await page.waitForTimeout(600);
  for (const mode of ['music', 'workspace']) {
    await page.evaluate((m) => __jarvis.setMode(m), mode); await page.waitForTimeout(1200);
    const [w, h, list] = await page.evaluate(() => [innerWidth, innerHeight, [...document.querySelectorAll('.hud [data-air]')].filter((e) => e.checkVisibility({ visibilityProperty: true })).map((e) => {
      const r = e.getBoundingClientRect(), n = Math.round;
      return { name: (e.getAttribute('aria-label') || e.title || e.textContent || '').trim().replace(/^(Loop \d).*/, '$1').slice(0, 60), kind: e.dataset.air || 'button', x: n(r.x), y: n(r.y), w: n(r.width), h: n(r.height), edge: e.closest('[data-edge]')?.dataset.edge ?? '' };
    }).filter((t) => t.w && t.h)]);
    if (w !== W || h !== H) throw new Error(`The window is ${w}x${h}, not ${W}x${H}: the screen is too small for this.`);
    out[mode] = list; console.log(mode); for (const t of list) console.log(' ', t.edge.padEnd(7), t.kind.padEnd(7), [t.x, t.y, t.w, t.h].join(' ').padEnd(18), t.name);
  }
  writeFileSync(process.argv[3] ?? path.join(here, 'layout.json'), JSON.stringify(out, null, 1));
} finally { await app.close(); }
