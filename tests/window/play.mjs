// Plays the filmed head to the real app and writes down from where it draws the room.
// node tests/window/play.mjs <name> [fresh|set] [built folder] [best|weak] [lid|desk]     weak = the integrated graphics chip. fresh = as downloaded, set = with the true view angle of the camera as well
// lid = the camera in a laptop, desk = a camera on a monitor, whose tilt the app has to guess. Only a full-screen window is measured, at a laptop's size.
import { _electron } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BITS, BLOCK, FILM } from './paths.mjs';
const [name, how = 'fresh', dist = 'dist', gpu = 'best', where = 'lid'] = process.argv.slice(2), root = path.resolve(import.meta.dirname, '../..'), out = path.join(root, 'tests/out/window');
const film = JSON.parse(readFileSync(path.join(out, `${FILM}.json`))), { laptop: L } = film;
// Chromium takes the chip by its adapter number; the app itself asks for the strong one, which has to be dropped here.
let main = '.';
if (gpu === 'weak') {
  const list = JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command', "ConvertTo-Json @(Get-ChildItem 'HKLM:/SOFTWARE/Microsoft/DirectX' | Get-ItemProperty | Where-Object AdapterLuid | Select-Object AdapterLuid,VendorId)"], { encoding: 'utf8' })), l = BigInt(list.find(x => x.VendorId === 0x8086).AdapterLuid);
  main = mkdtempSync(path.join(tmpdir(), 'jarvis-main-')); writeFileSync(path.join(main, 'package.json'), '{"main":"main.cjs"}');
  writeFileSync(path.join(main, 'main.cjs'), `const { app } = require('electron'), add = app.commandLine.appendSwitch.bind(app.commandLine); app.commandLine.appendSwitch = (k, ...v) => { if (k !== 'force_high_performance_gpu') add(k, ...v); }; add('use-adapter-luid', '${l >> 32n},${l & 0xffffffffn}'); add('force_low_power_gpu'); require(${JSON.stringify(path.join(root, 'electron/main.cjs'))});`);
}
const app = await _electron.launch({ cwd: root, executablePath: createRequire(import.meta.url)('electron'), env: { ...process.env, JARVIS_DIST: path.resolve(root, dist) },
  args: [main, '--mute-audio', '--disable-features=CalculateNativeWinOcclusion', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${path.join(out, `${FILM}.mjpeg`)}`, `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'jarvis-'))}`] });
try {
  const page = await app.firstWindow(), errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error' && !/XNNPACK/.test(m.text())) errors.push(m.text().slice(0, 200)); });
  await page.waitForFunction(() => window.__jarvis, null, { timeout: 30000 });
  await (await page.context().newCDPSession(page)).send('Emulation.setDeviceMetricsOverride', { width: L.px[0], height: L.px[1], screenWidth: L.px[0], screenHeight: L.px[1], deviceScaleFactor: 1, mobile: false });
  // The app asks Windows whether this is the screen of a laptop, and asks again whenever the window moves.
  await app.evaluate(({ screen, BrowserWindow }, lid) => { const real = screen.getDisplayMatching.bind(screen); let id = 0; screen.getDisplayMatching = b => ({ ...real(b), id: ++id, internal: lid, label: 'the laptop of the film', size: { width: 1, height: 1 } }); BrowserWindow.getAllWindows()[0].emit('move'); }, where === 'lid');
  await page.evaluate(([how, L, lid]) => {
    // Windows does not know the laptop of the film: what it says about this computer must not come through.
    addEventListener('jarvis:host', e => { if (e.detail?.film) return; e.stopImmediatePropagation(); }, { capture: true });
    __jarvis.settings.set({ seenIntro: true, ...(how === 'set' ? { screenInches: L.inches, cameraFov: L.fov } : {}) }); dispatchEvent(new CustomEvent('jarvis:host', { detail: { film: true, lid, inches: L.inches } })); dispatchEvent(new Event('resize')); }, [how, L, where === 'lid']);
  await page.getByText('Start camera').click(); await page.waitForFunction(() => __jarvis.camera.status.kind === 'running', null, { timeout: 60000 });
  // The clip begins when the camera opens, and loading the models takes longer than its quiet start: begin again with everything loaded.
  await page.waitForTimeout(2000); await page.evaluate(async () => { __jarvis.camera.stop(); await new Promise(r => setTimeout(r, 500)); await __jarvis.camera.start(); });
  await page.waitForFunction(() => __jarvis.camera.status.kind === 'running', null, { timeout: 60000 });
  if (how === 'fresh' && (await page.evaluate(() => __jarvis.settings.value.auto3d && __jarvis.settings.value.screenInches)) !== L.inches) console.log('NOTE: this version does not know the size of the screen');
  if ((await page.evaluate(() => __jarvis.ctx.screen.lid)) !== (where === 'lid')) throw new Error('the app does not know which screen it is on');
  await page.evaluate(([bits, block]) => {
    const c = new OffscreenCanvas(bits, 1), g = c.getContext('2d', { willReadFrequently: true }), rows = window.__rows = []; let end = 0;
    const tick = () => {
      const v = __jarvis.camera.video, J = __jarvis, h = J.camera.head;
      g.imageSmoothingEnabled = false; if (v?.videoWidth) for (let b = 0; b < bits; b++) g.drawImage(v, b * block + block / 2 - 1, block / 2 - 1, 2, 2, b, 0, 1, 1);
      const d = g.getImageData(0, 0, bits, 1).data; let n = 0; for (let b = 0; b < bits; b++) if (d[b * 4] > 127) n |= 1 << b;
      const e = J.world.diagnostics.eye, a = h.absolute, s = J.ctx.screen;
      rows.push([+performance.now().toFixed(1), n, e.x, e.y, e.z, a.x, a.y, a.z, h.strength, h.lagMs, h.fps, s.width, s.height]);
      requestAnimationFrame(tick);
    }; requestAnimationFrame(tick);
  }, [BITS, BLOCK]);
  // The clip repeats. A full pass that begins at its start is needed, and the calibration belongs into the first quiet seconds.
  const now = () => page.evaluate(() => __rows.at(-1)?.[1] ?? -1), last = film.frames.length - 1;
  const quiet = film.parts[0].to - 90;
  if ((await now()) > quiet) while ((await now()) > quiet) await page.waitForTimeout(200);
  await page.waitForTimeout(1500);
  if (how === 'set') { await page.keyboard.press('r'); }
  await page.evaluate(() => { __rows.length = 0; });
  while ((await now()) < last - 5) await page.waitForTimeout(400);
  const rows = await page.evaluate(() => __rows), info = await page.evaluate(() => ({ gpu: __jarvis.world.diagnostics.gpu, status: __jarvis.camera.status }));
  writeFileSync(path.join(out, `${name}.json`), JSON.stringify({ how, where, film: FILM, info, rows })); console.log(name, rows.length, 'pictures', info.gpu, info.status.fps?.toFixed(1), 'results/s', errors.slice(0, 3));
} finally { await app.close(); }
