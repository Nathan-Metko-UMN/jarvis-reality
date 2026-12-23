// Screenshots of every instrument at rest and in action: npx vite --config dev/music.vite.config.ts, then
//   node dev/music-shots.mjs [scene,scene..]    env: W, H, VIEW=room|ar, FX=0..1, PHOTO=<file in tests/out/tracking/img>, TAG
import { chromium } from 'playwright-core';
import fs from 'node:fs';
const OUT = 'tests/out/music/', { W = 1280, H = 720, VIEW = 'ar', FX = '', PHOTO = 'portrait.jpg', TAG = '' } = process.env;
const REST = `m.set(m.hand('left',-.62,-.35,{curl:[.3,.4,.45,.5,.5]}),m.hand('right',.62,-.35,{curl:[.3,.4,.45,.5,.5]}))`;
const S = {
  strings: ['strings', [
    [1.6, ``, 'rest'],
    [.2, `m.set(null,m.hand('right',.62,.75,{curl:[.8,0,.9,.9,.9]}))`],
    [.42, `m.set(null,m.hand('right',.62,.75-t*3.4,{curl:[.8,0,.9,.9,.9]}))`, 'strum'],
    [.3, `m.set(null,null)`], [.5, `m.music.clearStrings();m.set(m.hand('left',-.08,-.2,{}),m.hand('right',.08,-.2,{}))`],
    [.8, `const d=.08+.42*Math.min(1,t*1.6);m.set(m.hand('left',-d,-.2,{pinch:1}),m.hand('right',d,-.12,{pinch:1}))`, 'pull'],
    [.3, `m.set(m.hand('left',-.56,-.3,{}),m.hand('right',.56,-.25,{}))`, 'hang'],
    [.3, `m.set(m.hand('left',-.5,-.2,{}),m.hand('right',.7,-.5,{}))`], [.6, `m.set(m.hand('left',-.5,-.2,{pinch:1}),null)`],
    [.7, `m.set(m.hand('left',-.5-.2*Math.min(1,t*2),-.2+.4*Math.min(1,t*2),{pinch:1}),null)`, 'retune'],
    [.5, `m.set(null,null)`], [.3, `m.set(null,m.hand('right',0,.02,{curl:[1,1,1,1,1]}))`], [.02, ``, 'fist'],
  ]],
  tunings: ['strings', [[.2, `m.music.loadTuning(2)`], [1.6, ``, 'minor'], [.2, `m.music.loadTuning(3)`], [1.6, ``, 'open'], [.2, `m.music.loadTuning(4)`], [1.6, ``, 'harp'], [.2, `m.music.loadTuning(5)`], [1.6, ``, 'bass']]],
  chords: ['chords', [[1.2, REST.replaceAll('.45,.5,.5', '1,1,1').replaceAll('.3,.4', '1,1'), 'rest'],
    [1, `m.set(m.hand('left',-.5,.05,{curl:[1,0,0,1,1]}),m.hand('right',.5,.3,{curl:[1,0,0,0,1]}))`, 'play'], [1, `m.set(m.hand('left',-.5,.3,{curl:[1,0,1,1,0]}),m.hand('right',.5,-.2,{curl:[0,0,0,0,0]}))`, 'rock']]],
  stretch: ['stretch', [[1, REST, 'rest'], [.3, `m.set(m.hand('left',-.3,0,{}),m.hand('right',.3,0,{}))`], [1.2, `const d=.3+.25*Math.min(1,t);m.set(m.hand('left',-d,-.05,{pinch:1}),m.hand('right',d,.12,{pinch:1}))`, 'play'],
    [1, `m.set(m.hand('left',-.24,-.2,{pinch:1,curl:[0,0,.9,.9,.9]}),m.hand('right',.2,-.1,{pinch:1,roll:.9,curl:[0,0,.9,.9,.9]}))`, 'low']]],
  voice: ['voice', [[.8, `m.fake.mic.level=0;m.set(null,null)`, 'empty'], [1.2, `m.fake.mic.level=.25;m.fake.mic.pitch=57.1;` + REST.replaceAll('.3,.4,.45,.5,.5', '0,.1,.1,.1,.1'), 'rest'],
    [1.4, `m.fake.mic.level=.5+.4*Math.sin(t*9);m.set(m.hand('left',-.5,.5,{}),m.hand('right',.55,.45,{curl:[.4,.5,.5,.5,.5]}))`, 'sing'], [1.2, `m.set(m.hand('left',-.6,-.1,{curl:[1,1,1,1,1]}),m.hand('right',.6,-.1,{}))`, 'freeze']]],
  time: ['time', [[1.5, REST, 'rest'], [.7, `m.set(m.hand('left',-.35,0,{curl:[1,1,1,1,1]}),m.hand('right',.35,0,{curl:[1,1,1,1,1]}))`, 'grab'], [1.5, `const d=.35+.25*Math.min(1,t);m.set(m.hand('left',-d,.15,{curl:[1,1,1,1,1]}),m.hand('right',d,.3,{spread:.9}))`, 'slow']]],
  beat: ['beat', [[1, REST, 'rest'], [1.6, `m.set(m.hand('left',-.55,.05,{}),m.hand('right',.55,-.1,{}))`, 'groove'], [1.02, `const p=(t*3|0)%2;m.set(m.hand('left',-.55,-.15,{curl:[.3,.4,.4,.4,.4]}),m.hand('right',.5,-.1,{pinch:p?1:2,curl:[0,.2,.2,.2,.2]}))`, 'hit']]],
  harmonics: ['harmonics', [[1, REST.replaceAll('.3,.4,.45,.5,.5', '1,1,1,1,1'), 'rest'], [1.5, `m.set(m.hand('left',-.45,.1,{roll:.05}),m.hand('right',.45,.1,{roll:-.05,curl:[.1,.9,.1,.9,.1]}))`, 'play'], [1.2, `m.set(m.hand('left',-.7,.3,{curl:[.1,.9,.1,.9,.1]}),m.hand('right',.7,.2,{}))`, 'wide']]],
  sculpt: ['sculpt', [[1.2, REST, 'rest'], [1.3, `const u=Math.min(1,t);m.fake.chord('left',{notes:[45,52,57,60],level:.8});m.set(m.hand('left',-.4,-.2+.3*u,{pinch:1}),null)`, 'pull'], [.4, REST], [1.2, `const u=Math.min(1,t)*.35;m.set(m.hand('left',-.3+u,.1-u*.4,{pinch:1}),m.hand('right',.3+u,.1+u*.4,{pinch:1}))`, 'shift']]],
  arms: ['stretch', [[.3, `m.set(m.hand('left',-.4,.4,{}),m.hand('right',.4,.4,{}))`], [5, `m.set(m.hand('left',-.4,.99,{}),m.hand('right',.4,.99,{}))`, 'build']]],
  sign: ['time', [[.2, ``], [.8, `m.set(null,m.hand('right',.3,.1,{curl:[1,0,1,1,0]}))`, 'a']]],
};
const names = (process.argv[2] || Object.keys(S).join(',')).split(',');
const b = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
await Promise.all(names.map(async n => {
  const p = await b.newPage({ viewport: { width: +W, height: +H } });
  p.on('console', m => { if (['error', 'warning'].includes(m.type())) console.log(n, m.type(), m.text().slice(0, 900)); });
  p.on('pageerror', e => console.log(n, 'PAGEERROR', e.message));
  await p.goto(`http://127.0.0.1:5216/dev/music.html?view=${VIEW}${FX && `&fx=${FX}`}${PHOTO && `&photo=/tests/out/tracking/img/${PHOTO}`}`);
  await p.waitForFunction(() => document.title === 'ready', null, { timeout: 40000 });
  const [inst, steps] = S[n];
  await p.evaluate(i => { window.__m.go(i); return window.__m.run(.6, ''); }, inst);
  for (const [sec, code, tag] of steps) {
    // The picture is taken in the same task as the last frame: the canvas is not preserved afterwards.
    const url = await p.evaluate(async ([s, c, t]) => { await window.__m.run(s, c); if (!t) return ''; window.__m.step(1 / 60); return document.getElementById('scene').toDataURL('image/jpeg', .93); }, [sec, code, tag]);
    if (tag) fs.writeFileSync(`${OUT}${n}-${tag}${TAG}.jpg`, Buffer.from(url.split(',')[1], 'base64'));
  }
  if (process.env.BENCH) console.log(n, JSON.stringify(await p.evaluate(() => window.__m.bench())));
  await p.close();
}));
await b.close();
