// node dev/ui-shots.mjs [size ...]   sizes: 720 1080 1600x2 1800x2 960 2160
import { chromium } from 'playwright-core';
const OUT = 'tests/out/ui/', BASE = 'http://127.0.0.1:5217/dev/ui.html';
const SIZES = { 720: [1280, 720, 1], 1080: [1920, 1080, 1], '1600x2': [2560, 1600, 2], 960: [960, 600, 1], 2160: [3840, 2160, 1], 900: [1440, 900, 1], '1800x2': [2880, 1800, 2] };
const want = process.argv.slice(2).filter(a => SIZES[a]), only = process.argv.slice(2).filter(a => !SIZES[a]);
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const errors = [];
const music = async (p, name = 'strings') => { await enter(p); await p.evaluate(n => { t.crowd(); t.mode('music'); t.music.instrument = n; }, name); await p.waitForTimeout(150); };
const model = async p => { await enter(p); await p.evaluate(() => { t.crowd(); t.add('gearbox-assembly-v3.step', 184320); }); };
const SCREENS = {
  start: ['', async () => {}],
  loading: ['?hang', async p => { await p.getByText('Start camera').click(); }],
  denied: ['', async p => { await p.evaluate(() => t.outcome({ kind: 'error', code: 'denied', message: 'Permission denied' })); await p.getByText('Start camera').click(); }],
  busy: ['', async p => { await p.evaluate(() => t.outcome({ kind: 'error', code: 'busy', message: 'NotReadableError: Could not start video source' })); await p.getByText('Start camera').click(); }],
  intro1: ['?intro', async p => { await enter(p); await p.evaluate(() => { t.frame.hands.right.present = true; }); }],
  intro2: ['?intro', async p => { await enter(p); await p.keyboard.press('Enter'); await p.evaluate(() => { const b = document.querySelector('.orb').getBoundingClientRect(); t.hand('left', b.x + 60, b.y + 60); }); }],
  intro3: ['?intro', async p => { await enter(p); for (let i = 0; i < 2; i++) await p.keyboard.press('Enter'); }],
  musicFirst: ['?empty', p => music(p)],
  music: ['?still&busy', async p => { await music(p); await p.keyboard.press('Space'); await p.evaluate(() => { t.music.read = 'E3  165 Hz'; const b = document.querySelectorAll('.face')[1].getBoundingClientRect(); t.hand('right', b.x - 10, b.y + 40); }); }],
  musicIdle: ['?still&busy', async p => { await music(p); await p.keyboard.press('Space'); await p.evaluate(() => { t.music.read = 'E3  165 Hz'; }); await p.waitForTimeout(6500); }],
  musicBright: ['?photo=img/pose.jpg', async p => { await music(p, 'sculpt'); await p.waitForTimeout(5200); }],
  musicMore: ['', async p => { await music(p); await p.getByText('More', { exact: true }).click(); await p.click('.loops .face >> nth=0', { delay: 1100 }); await p.evaluate(() => { t.fire('error', 'Something went wrong with that file.'); }); }],
  musicRoom: ['', async p => { await music(p); await p.keyboard.press('v'); }],
  soundStrings: ['', async p => { await music(p); await p.locator('.pill').getByText('Sound').click(); }],
  soundVoice: ['', async p => { await music(p, 'voice'); await p.locator('.pill').getByText('Sound').click(); }],
  voiceFirst: ['', p => music(p, 'voice')],
  wsEmpty: ['', async p => { await enter(p); await p.evaluate(() => t.crowd()); }],
  wsAdd: ['', async p => { await enter(p); await p.getByText('Add', { exact: true }).click(); }],
  wsExplode: ['', async p => { await model(p); await p.getByText('Explode', { exact: true }).click(); }],
  ws: ['', async p => { await model(p); await p.keyboard.press('v'); await p.evaluate(() => { t.add('turbine blade.stl', 52100); t.add('drone', 9410); t.fire('progress', { name: 'chassis.step', progress: .43, cancel() {} }); t.fire('error', 'broken.obj has no faces'); const b = [...document.querySelectorAll('.tile')].find(b => b.textContent === 'Copy').getBoundingClientRect(); t.hand('right', b.x - 8, b.y + 30); }); }],
  settings: ['', async p => { await enter(p); await p.click('[title="Settings"]'); }],
  settingsMusic: ['', async p => { await music(p); await p.click('[title="Settings"]'); await p.waitForTimeout(100); await p.evaluate(() => { document.querySelector('.drawer-body').scrollTop = 620; }); }],
  calib: ['', async p => { await enter(p); await p.click('[title="Settings"]'); await p.getByText('Measure with').click(); }],
  helpWs: ['', async p => { await enter(p); await p.keyboard.press('h'); }],
  helpMu: ['', async p => { await music(p); await p.keyboard.press('h'); }],
  helpLoops: ['', async p => { await music(p); await p.keyboard.press('h'); await p.locator('.help').getByText('Loops and moves').click(); }],
  helpKeys: ['', async p => { await enter(p); await p.keyboard.press('h'); await p.getByText('Mouse and keyboard').click(); }],
  wsSound: ['?busy', async p => { await model(p); await p.evaluate(() => { t.transport.running = t.drums.playing = t.audio.capturing = true; }); await p.keyboard.press('p'); await p.keyboard.press('l'); }],
  musicEq: ['', async p => { await music(p, 'voice'); await p.evaluate(() => { t.audio.bandGains[2] = 6; t.voice.state = 'denied'; }); await p.keyboard.press('p'); }],
  soundEq: ['', async p => { await music(p, 'voice'); await p.evaluate(() => { t.audio.bandGains[2] = 6; t.voice.feedback = true; }); await p.locator('.pill').getByText('Sound').click(); }],
  checkCard: ['', async p => { await enter(p); await p.keyboard.press('h'); await p.locator('.help').getByText('Gesture check').click(); }],
  checkOpen: ['', async p => { await checkAt(p, 0); }],
  checkMove: ['', async p => { await checkAt(p, 3); await p.evaluate(() => { const h = t.frame.hands.right; t.hand('right', innerWidth / 2, innerHeight / 2); h.pinchPoint.z = -2.5; }); await p.waitForTimeout(80); await p.evaluate(() => t.hand('right', innerWidth / 2, innerHeight / 2, true)); await p.waitForTimeout(80); await p.evaluate(() => { const h = t.frame.hands.right; h.pinchPoint.x = -.6; h.rotation = { x: 0, y: .3, z: .1, w: .95 }; }); }],
  checkBig: ['', async p => { await checkAt(p, 7); }],
  checkCount: ['', async p => { await checkAt(p, 10); }],
  checkDone: ['', async p => { await checkAt(p, 0); for (let i = 0; i < 12; i++) { await p.keyboard.press('Space'); await p.waitForTimeout(870); } await p.locator('.check').getByText('Save log', { exact: true }).click(); }],
  drop: ['', async p => { await enter(p); await p.evaluate(() => { const d = new DataTransfer(); d.items.add(new File(['x'], 'a.glb')); dispatchEvent(new DragEvent('dragenter', { dataTransfer: d })); }); }],
};
const checkAt = async (p, n) => { await enter(p); await p.evaluate(() => { t.crowd(); t.ui; }); await p.keyboard.press('h'); await p.locator('.help').getByText('Gesture check').click(); await p.keyboard.press('Enter'); for (let i = 0; i < n; i++) { await p.keyboard.press('Space'); await p.waitForTimeout(870); } };
/** Every visible piece of text and every control: pairs that cover each other, text under 13 px, or anything off the screen. */
const audit = () => {
  const bad = [], seen = [], W = innerWidth, H = innerHeight;
  const layer = ['.check', '.calib', '.help', '.intro', '.start'].map(s => document.querySelector(s)).find(e => e?.checkVisibility()) ?? document.querySelector('.hud');
  const w = document.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) {
    const e = n.parentElement;
    if (!n.data.trim() || !e.checkVisibility({ visibilityProperty: true }) || getComputedStyle(e).opacity === '0' || e.closest('svg')) continue;
    const g = document.createRange(); g.selectNodeContents(n);
    const r = g.getBoundingClientRect(), box = e.closest('[data-air="scroll"]')?.getBoundingClientRect();
    if (box && (r.bottom > box.bottom || r.top < box.top)) continue;
    if (parseFloat(getComputedStyle(e).fontSize) < 13) bad.push(`small: ${n.data}`);
    if (r.left < 0 || r.top < 0 || r.right > W || r.bottom > H) bad.push(`off screen: ${n.data}`);
    if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === 'hidden' && !e.closest('.item')) bad.push(`cut: ${n.data}`);
    const panel = e.closest('.panel');
    for (const o of seen) if (o.panel === panel && r.left < o.r.right - 1 && o.r.left < r.right - 1 && r.top < o.r.bottom - 1 && o.r.top < r.bottom - 1) bad.push(`overlap: "${n.data}" and "${o.t}"`);
    seen.push({ r, t: n.data, panel });
  }
  const groups = ['.topbar', '.dock', '.loops', '.tools-col', '.items', '.pill', '.preview', '.drawer', '.base', '.perf'].map(s => [s, document.querySelector('.hud ' + s)]).filter(([, e]) => e?.checkVisibility({ visibilityProperty: true })).map(([s, e]) => [s, e.getBoundingClientRect()]);
  if (layer.classList.contains('hud')) for (const [i, [a, r]] of groups.entries()) for (const [b, o] of groups.slice(i + 1))
    if (!(a === '.pill' && b === '.base') && r.left < o.right && o.left < r.right && r.top < o.bottom && o.top < r.bottom) bad.push(`groups touch: ${a} ${b}`);
  return [...new Set(bad)];
};
async function enter(p) { await p.getByText('Start camera').click(); await p.waitForSelector('.start', { state: 'hidden' }); }
await Promise.all((want.length ? want : ['720']).map(async s => {
  const [width, height, k] = SIZES[s];
  // 2560x1600 @2x means 1280x800 CSS px on a 200% display.
  const c = await browser.newContext({ viewport: { width: width / k, height: height / k }, deviceScaleFactor: k });
  for (const [name, [query, act]] of Object.entries(SCREENS)) {
    if (only.length && !only.includes(name)) continue;
    const p = await c.newPage();
    p.on('pageerror', e => errors.push(`${s} ${name}: ${e}`)); p.on('console', m => { if (m.type() === 'error') errors.push(`${s} ${name}: ${m.text()}`); });
    try { await p.goto(BASE + query); await act(p); await p.waitForTimeout(650); await p.screenshot({ path: `${OUT}${name}-${s}.png` });
      for (const b of await p.evaluate(audit)) errors.push(`${s} ${name}: ${b}`); }
    catch (e) { errors.push(`${s} ${name}: ${String(e).slice(0, 400)}`); }
    await p.close();
  }
}));
await browser.close();
console.log(errors.length ? errors.join('\n') : 'no errors');
