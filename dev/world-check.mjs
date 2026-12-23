// Camera view checks against a running harness server: npx vite --config dev/world.vite.config.ts, then node dev/world-check.mjs
import { chromium } from 'playwright-core';
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--mute-audio', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const page = await browser.newPage();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !m.text().includes('404')) errors.push(m.text()); });
await page.goto('http://127.0.0.1:5212/dev/world.html');
await page.waitForFunction(() => window.H?.stats().frames > 5);
let failed = 0;
const report = (ok, text) => { if (!ok) failed++; console.log(ok ? 'ok  ' : 'FAIL', text); };

await page.evaluate(() => {
  document.querySelector('#ui').style.display = 'none';
  Object.assign(H.state, { mouse: false, hands: false, view: 'ar', paused: true }); H.models.visible = false;
  // The harness steps by hand here, so that a frame can be read back right after it was drawn.
  window.settle = async () => { for (let i = 0; i < 12; i++) { await new Promise(r => setTimeout(r, 40)); H.step(.06); } };
  window.grab = () => {
    H.step(0);
    const c = document.querySelector('#c'), o = new OffscreenCanvas(c.width, c.height), g = o.getContext('2d', { willReadFrequently: true });
    g.drawImage(c, 0, 0); return g.getImageData(0, 0, c.width, c.height);
  };
  /** centroid of the pixels near (x, y), weighted by `weight(r, g, b)` */
  window.centroid = (img, x, y, reach, weight) => {
    let sx = 0, sy = 0, n = 0;
    for (let j = Math.max(0, Math.round(y - reach)); j < Math.min(img.height, y + reach); j++) for (let i = Math.max(0, Math.round(x - reach)); i < Math.min(img.width, x + reach); i++) {
      const o = (j * img.width + i) * 4, w = weight(img.data[o], img.data[o + 1], img.data[o + 2]);
      sx += w * (i + .5); sy += w * (j + .5); n += w;
    }
    return n > 0 ? [sx / n, sy / n] : null;
  };
});

for (const [w, h] of [[1280, 720], [1920, 1080], [1024, 768], [700, 900], [1900, 700]]) for (const [cw, ch] of [[1280, 720], [640, 480]]) {
  await page.setViewportSize({ width: w, height: h });
  const worst = await page.evaluate(async ([cw, ch]) => {
    const { left } = H.tracking.hands, size = c => Math.max(...c);
    const seen = [], W = innerWidth, HH = innerHeight, k = Math.max(W / cw, HH / ch);
    H.set({ cameraDim: 0, bloom: 0 });
    await H.feed('dots', cw, ch); await settle();
    let img = grab();
    for (const [u, v] of H.DOTS) {
      const x = W / 2 + (.5 - u) * cw * k, y = HH / 2 - (.5 - v) * ch * k;
      seen.push(x > 25 && x < W - 25 && y > 25 && y < HH - 25 ? centroid(img, x, y, ch * k * .03, (r, g, b) => size([r, g, b]) > 60 ? 1 : 0) : null);
    }
    // the same image positions as hand landmarks at several depths, over a black picture
    H.set({ cameraDim: 1 }); left.present = true; H.state.hands = true;
    let worst = 0, count = 0;
    for (const z of [-6, -2.5, 1]) for (let i = 0; i < seen.length; i++) {
      if (!seen[i]) continue;
      const [u, v] = H.DOTS[i];
      H.state.landmarks = { left: Array.from({ length: 21 }, () => [u, v, 0]).flat() }; H.state.handZ = z;
      for (let n = 0; n < 10; n++) H.step(.05);
      img = grab();
      const at = centroid(img, seen[i][0], seen[i][1], 14, (r, g, b) => Math.max(0, g - 90));
      worst = Math.max(worst, at ? Math.hypot(at[0] - seen[i][0], at[1] - seen[i][1]) : 1e3); count++;
    }
    H.state.hands = false; H.state.landmarks = { }; for (let n = 0; n < 20; n++) H.step(.1);
    return { worst, count };
  }, [cw, ch]);
  report(worst.worst < 1 && worst.count >= 9, `window ${w}x${h}, camera ${cw}x${ch}: landmark to picture ${worst.worst.toFixed(2)} px (${worst.count} points)`);
}

await page.setViewportSize({ width: 1280, height: 720 });
const colour = await page.evaluate(async () => {
  const px = (img, x, y) => [...img.data.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 3)];
  H.set({ cameraDim: 0, bloom: 1 });
  await H.feed('dots'); await settle(); let img = grab();
  const dots = H.DOTS.map(([u, v, c]) => [c, px(img, Math.round((1 - u) * 1280), Math.round(v * 720))]);
  const halo = Math.max(...px(img, 640 + 24, 360));
  const white = {};
  await H.feed('white');
  for (const bloom of [0, 1]) for (const dim of [0, .45, 1]) { H.set({ cameraDim: dim, bloom }); await settle(); white[`dim ${dim} bloom ${bloom}`] = px(grab(), 640, 360); }
  return { dots, halo, white };
});
console.log(JSON.stringify(colour));
report(colour.halo <= 3, `no glow around a bright spot of the picture (${colour.halo}/255)`);
for (const d of [0, .45, 1]) report(colour.white[`dim ${d} bloom 0`].every((v, i) => Math.abs(v - colour.white[`dim ${d} bloom 1`][i]) <= 1), `bloom leaves the picture alone at dim ${d}`);

const life = await page.evaluate(async () => {
  const at = () => { const d = grab().data, o = (360 * 1280 + 640) * 4; return d[o + 1]; };
  const run = async (n, dt) => { const out = []; for (let i = 0; i < n; i++) { await new Promise(r => setTimeout(r, 30)); H.step(dt); out.push(at()); } return out; };
  H.set({ cameraDim: 0, bloom: .35 });
  H.state.view = 'room'; await run(10, .1); const room = at();
  H.state.view = 'ar'; const fadeIn = await run(8, .05), full = at();
  const old = H.video(); const p = H.feed('white', 640, 480); const swap = await run(12, .05); await p;
  await H.feed(null); const gone = await run(10, .05);
  return { room, fadeIn, full, restarted: H.video() !== old, swap, gone };
});
console.log(JSON.stringify(life));
report(life.fadeIn.every((v, i, a) => !i || v >= a[i - 1]) && life.full > 200, 'room to camera is a monotonous fade');
report(Math.abs(life.swap.at(-1) - life.full) < 3, 'picture comes back after a camera restart at another resolution');
report(life.gone.at(-1) < 25 && life.gone[0] > 100, 'picture fades to the dark ground when the camera goes away');
report(errors.length === 0, `no errors ${errors.join('\n').slice(0, 600)}`);
await browser.close();
process.exitCode = failed ? 1 : 0;
