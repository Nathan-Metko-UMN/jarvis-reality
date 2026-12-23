// The picture test: a real window, and the app's pictures on a laptop, both filmed in Blender by a camera that moves like the head.
// node tests/window/show.mjs <recording of play.mjs>=<built folder> ...   ->  tests/out/window/show/*.mp4
// then: python tests/window/compare.py <recording>=<caption> ...   says how far off things are
import { _electron } from 'playwright-core';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '../..'), out = path.join(root, 'tests/out/window'), dir = path.join(out, 'show'), blender = process.env.BLENDER ?? 'C:/Program Files/Blender Foundation/Blender 5.0/blender.exe';
const film = JSON.parse(readFileSync(path.join(out, 'head.json'))), { laptop: L, frames, parts, fps } = film, things = JSON.parse(readFileSync(path.join(import.meta.dirname, 'things.json')));
const W = 640, H = 400, part = n => parts.find(p => p.name === n), pick = [];
for (const [name, seconds] of [['sway', 5], ['up and down', 5], ['lean in and out', 6], ['peek left and stay', 3]]) { const p = part(name); for (let i = p.from; i < Math.min(p.to, p.from + seconds * fps); i++) pick.push(i); }
const run = (job, name) => new Promise((ok, bad) => { mkdirSync(dir, { recursive: true }); const f = path.join(dir, `${name}.json`); writeFileSync(f, JSON.stringify(job)); spawn(blender, ['-b', '--python-exit-code', '1', '--python', path.join(import.meta.dirname, 'window.py'), '--', f], { stdio: 'ignore' }).on('exit', c => (c ? bad(new Error(`Blender ${name}: ${c}`)) : ok())); });
async function render(name, pictures) {
  const to = path.join(dir, name), N = 2; mkdirSync(to, { recursive: true });
  await Promise.all(Array.from({ length: N }, (_, k) => { const mine = pick.map((n, i) => i).filter(i => i % N === k); return run({ out: to, width: W, height: H, laptop: L, eyes: mine.map(i => seen(pick[i])), names: mine, ...(pictures ? { pictures: mine.map(i => pictures[i]) } : {}) }, `${name}-${k}`); }));
}
/** All builds are looked at half a frame of film after the head got there: a fresh picture and one that is about to be replaced are equally far away. */
const HALF = 0.5 / fps, seen = n => { const a = frames[n].eye, b = (frames[n + 1] ?? frames[n]).eye; return a.map((v, i) => v + (b[i] - v) * HALF * fps); };
/** The app, drawing from where it believed the eyes to be at the time. */
async function shoot(name, dist) {
  const { how, rows } = JSON.parse(readFileSync(path.join(out, `${name}.json`))), at = new Map(); let last = -1, shown = 0;
  for (const r of rows) { if (r[1] < last - 100) break; if (r[1] !== last) shown = r[0]; last = r[1]; const off = Math.abs((r[0] - shown) / 1000 - HALF); if (!at.has(last) || off < at.get(last).off) at.set(last, { off, r }); }
  const to = path.join(dir, `${name}-app`); mkdirSync(to, { recursive: true });
  const app = await _electron.launch({ cwd: root, executablePath: createRequire(import.meta.url)('electron'), env: { ...process.env, JARVIS_DIST: path.resolve(root, dist) }, args: ['.', '--mute-audio', '--disable-features=CalculateNativeWinOcclusion', `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'jarvis-'))}`] });
  try {
    const page = await app.firstWindow(); await page.waitForFunction(() => window.__jarvis, null, { timeout: 30000 });
    const cdp = await page.context().newCDPSession(page); await cdp.send('Emulation.setDeviceMetricsOverride', { width: L.px[0], height: L.px[1], screenWidth: L.px[0], screenHeight: L.px[1], deviceScaleFactor: 1, mobile: false });
    await page.evaluate(([how, L]) => { __jarvis.settings.set({ seenIntro: true, quality: 'high', ...(how === 'set' ? { screenInches: L.inches } : {}) }); dispatchEvent(new Event('resize')); }, [how, L]);
    await page.getByText('Use mouse instead').click(); await page.waitForTimeout(1500);
    await page.evaluate(b => { window.__box = b; }, box);
    await page.evaluate(async ([b64, floor]) => {
      const w = __jarvis.workspace, bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
      for (const b of [...w.bodies]) { w.select(b.id); w.removeSelected(); }
      await w.loadFiles([new File([bytes], 'things.glb')]); const m = w.bodies.at(-1);
      // The model is centred and fitted; here it goes back to its real place and size, 10 cm = 1.
      const s = m.asset.size, k = Math.max(s.x, s.y, s.z), box = window.__box;
      m.place(m.position.clone().set(...box.map(v => v * 10)), m.quaternion.clone().identity(), (k * 10) / (2 * Math.max(m.half.x, m.half.y, m.half.z)));
      w.select(null); document.getElementById('ui').style.display = 'none';
    }, [readFileSync(path.join(dir, 'things.glb')).toString('base64'), things.floor]);
    await page.waitForTimeout(2500);
    let i = 0; for (const n of pick) {
      const { r } = at.get(n) ?? at.get(n - 1) ?? at.get(n - 2);
      await page.evaluate(([x, y, z]) => new Promise(ok => { __jarvis.sim.setHead({ x, y, z }); requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(ok))); }), r.slice(2, 5));
      // page.screenshot() may drop the size set above.
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 92 }); writeFileSync(path.join(to, `${String(i++).padStart(5, '0')}.jpg`), Buffer.from(data, 'base64'));
      if (i % 100 === 1 && (await page.evaluate(() => `${innerWidth}x${innerHeight}`)) !== L.px.join('x')) throw new Error('the window has another size than the laptop');
    }
  } finally { await app.close(); }
  return pick.map((_, i) => path.join(to, `${String(i).padStart(5, '0')}.jpg`));
}
// Middle of the box around all things, which is where the app puts their origin.
const lo = [1, 1, 1], hi = [-1, -1, -1]; const grow = (a, b) => { for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], a[i]); hi[i] = Math.max(hi[i], b[i]); } };
for (const b of things.balls) { grow(b.at.map(v => v - b.r), b.at.map(v => v + b.r)); grow([b.at[0], things.floor, b.at[2]], b.at); } for (const b of things.boxes) grow(b.lo, b.hi);
const box = lo.map((v, i) => (v + hi[i]) / 2);
mkdirSync(dir, { recursive: true }); await run({ glb: path.join(dir, 'things.glb') }, 'glb');
const jobs = process.argv.slice(2).map(a => a.split('='));
await Promise.all([render('real'), ...jobs.map(async ([name, dist]) => render(name, await shoot(name, dist)))]);
for (const n of ['real', ...jobs.map(j => j[0])]) execFileSync('ffmpeg', ['-y', '-v', 'error', '-r', String(fps), '-i', path.join(dir, n, '%05d.png'), '-c:v', 'libx264', '-crf', '16', '-pix_fmt', 'yuv420p', path.join(dir, `${n}.mp4`)]);
writeFileSync(path.join(dir, 'pick.json'), JSON.stringify({ pick, eyes: pick.map(seen), names: jobs.map(j => j[0]), w: W })); console.log(pick.length, 'pictures each');
