// End-to-end checks in a real browser: DOM hit tests, both input paths, keyboard, drop, download, frame cost.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--mute-audio', '--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, acceptDownloads: true });
let failed = 0;
async function check(name, query, fn) {
  const p = await ctx.newPage(), errs = [];
  p.on('pageerror', e => errs.push(String(e)));
  try {
    await p.goto('http://127.0.0.1:5217/dev/ui.html' + query);
    await p.evaluate(() => {
      const t = window.t;
      t.run = (n = 1) => { for (let i = 0; i < n; i++) t.tick(1 / 60); };
      t.at = (el, dx = 0, dy = 0) => { const r = (typeof el === 'string' ? document.querySelector(el) : el).getBoundingClientRect(); return [r.x + r.width / 2 + dx, r.y + r.height / 2 + dy]; };
      t.go = (side, xy, down, n = 12, f = 0) => { t.hand(side, xy[0], xy[1], down, f); t.run(n); };
      t.pinch = (side, xy) => { t.go(side, xy, false, 20); t.go(side, xy, true, 6); t.go(side, xy, false, 3); };
    });
    await p.evaluate(() => t.run(2));
    if (!query.includes('stay')) { await p.getByText('Start camera').click(); await p.waitForTimeout(120); await p.evaluate(() => t.run(2)); }
    await fn(p);
    assert.deepEqual(errs, []);
    console.log('ok   ' + name);
  } catch (e) { failed++; console.log(`FAIL ${name}\n     ${String(e.message ?? e).slice(0, 700)} ${errs}`); }
  await p.close();
}
const has = (p, s) => p.evaluate(s => t.log.filter(l => l.startsWith(s)).length, s);

await check('air pinch presses a real button once, from beside it', '?manual', async p => {
  await p.evaluate(() => { t.pinch('right', t.at('[title="Add a sample model"]')); t.run(20); t.pinch('right', t.at('[title="Add the gear sample"]')); });
  assert.equal(await has(p, 'sample gear'), 1); assert.ok(await p.locator('.samples').isHidden());
  await p.evaluate(() => t.pinch('left', t.at('.topbar .seg:last-child', 0, 32)));
  assert.equal(await has(p, 'mode music'), 1);
});
await check('pinch from outside passes over a control untouched and uncaptured', '?manual', async p => {
  const r = await p.evaluate(() => { const a = t.at('[title="Add a sample model"]'); t.go('right', [500, 400], false); t.go('right', [500, 400], true); t.go('right', a, true, 30); const c = t.ui.capture.right; t.go('right', a, false, 2); return c; });
  assert.equal(r, false); assert.ok(await p.locator('.samples').isHidden());
});
await check('capture: free in the middle, taken over a control', '?manual', async p => {
  assert.deepEqual(await p.evaluate(() => { t.go('right', [500, 400], false, 20); t.go('left', t.at('[title="Add a sample model"]'), false, 20); return { ...t.ui.capture }; }), { left: true, right: false });
});
await check('slider: air drag and mouse drag, far off the track', '?manual', async p => {
  await p.evaluate(() => { t.add('part'); t.run(30); t.pinch('right', t.at('[title^="Pull the parts"]')); t.run(30); });
  await p.evaluate(() => { const a = t.at('.explode .bar'); a[0] -= 95; t.go('right', a, false, 20); t.go('right', a, true, 2); a[0] += 95; a[1] += 200; t.go('right', a, true, 2); t.go('right', a, false, 2); });
  const v = await p.evaluate(() => +t.log.filter(l => l.startsWith('explode')).at(-1).split(' ')[1]);
  assert.ok(v > 0.4 && v < 0.6, 'air ' + v);
  const b = await p.locator('.explode .bar').boundingBox();
  await p.mouse.move(b.x + 10, b.y + 10); await p.mouse.down(); await p.mouse.move(b.x + 900, b.y + 90); await p.mouse.up();
  assert.equal(await p.evaluate(() => t.log.at(-1)), 'explode 1');
});
await check('loop cell: tap, hold and undo, volume drag, middle pinch, shift-click', '?manual&busy', async p => {
  await p.evaluate(() => { t.mode('music'); t.run(30); t.cell = i => t.at(document.querySelectorAll('.face')[i]); });
  await p.evaluate(() => t.pinch('left', t.cell(1))); assert.equal(await has(p, 'toggle 1'), 1);
  await p.evaluate(() => { const a = t.cell(5); t.go('right', a, false, 20); t.go('right', a, true, 2); }); assert.equal(await has(p, 'toggle 5'), 1, 'an empty cell reacts on the press');
  await p.evaluate(() => { t.go('right', t.cell(5), false, 3); const a = t.cell(0); t.go('left', a, false, 20); t.go('left', a, true, 3); a[0] -= 60; t.go('left', a, true, 3); a[0] -= 40; t.go('left', a, true, 3); t.go('left', a, false, 3); });
  const v = await p.evaluate(() => t.tracks[0].volume); assert.ok(v > 0.4 && v < 0.65, 'volume ' + v); assert.equal(await has(p, 'toggle 0'), 0);
  await p.evaluate(() => { t.tracks[3].state = 'playing'; const a = t.cell(3); t.go('right', a, false, 20); t.go('right', a, true, 3); });
  await p.waitForTimeout(1100); await p.evaluate(() => { t.run(3); t.go('right', t.cell(3), false, 3); });
  assert.equal(await has(p, 'clear 3'), 1); assert.equal(await has(p, 'toggle 3'), 0);
  await p.evaluate(() => { t.run(20); t.pinch('right', t.at(document.querySelectorAll('.undo')[3])); }); assert.equal(await has(p, 'undo 3'), 1);
  assert.equal(await p.locator('.undo:visible').count(), 0);
  await p.evaluate(() => { const a = t.cell(2); t.go('right', a, false, 20); t.go('right', a, true, 2, 1); }); assert.equal(await has(p, 'overdub 2'), 1);
  await p.evaluate(() => t.gone('right'));
  await p.locator('.face').nth(1).click({ modifiers: ['Shift'] }); assert.equal(await has(p, 'overdub 1'), 1); assert.equal(await has(p, 'toggle 1'), 1);
});
await check('undo of a clear is offered for five seconds', '?manual', async p => {
  await p.evaluate(() => { t.mode('music'); t.run(5); }); await p.locator('.face').first().hover();
  await p.mouse.down(); await p.waitForTimeout(1100); await p.evaluate(() => t.run(5)); await p.mouse.up();
  assert.equal(await has(p, 'clear 0'), 1); assert.ok(await p.locator('.undo').first().isVisible());
  await p.waitForTimeout(5100); await p.evaluate(() => t.run(5)); assert.ok(await p.locator('.undo').first().isHidden());
});
await check('panels close on Esc, an outside click, an outside pinch, and their own button', '?manual', async p => {
  await p.evaluate(() => { t.mode('music'); t.run(5); });
  const sound = p.locator('.sound'), open = () => p.locator('.pill').getByText('Sound').click();
  assert.ok(await sound.isHidden());
  await open(); assert.ok(await sound.isVisible()); await p.keyboard.press('Escape'); assert.ok(await sound.isHidden());
  await open(); await p.mouse.click(300, 300); assert.ok(await sound.isHidden());
  await open(); await open(); assert.ok(await sound.isHidden());
  await open(); await p.evaluate(() => { t.run(20); t.pinch('right', t.at('.sound .chips .btn')); }); assert.ok(await sound.isVisible()); assert.equal(await has(p, 'tuning 1'), 1);
  await p.evaluate(() => t.pinch('right', [300, 300])); assert.ok(await sound.isHidden());
  await p.evaluate(() => { t.run(20); t.pinch('right', t.at('.pill .btn:last-child')); t.run(20); }); assert.ok(await sound.isVisible());
  await p.evaluate(() => { t.run(20); t.pinch('right', t.at('.pill .btn:last-child')); }); assert.ok(await sound.isHidden());
});
await check('controls fade when left alone, live cells do not, and wake for a near hand', '?manual&busy', async p => {
  const see = () => p.evaluate(() => Object.fromEntries(['.dock', '.cell:nth-of-type(1)', '.cell.live', '.pill .rec'].map(s => [s, +getComputedStyle(document.querySelector(s)).opacity])));
  await p.evaluate(() => { t.mode('music'); t.hand('left', 640, 360); t.run(230); }); await p.waitForTimeout(400);
  assert.equal((await see())['.dock'], 1);
  await p.evaluate(() => t.run(30)); await p.waitForTimeout(1400);
  assert.deepEqual(await see(), { '.dock': .35, '.cell:nth-of-type(1)': .35, '.cell.live': 1, '.pill .rec': .35 });
  await p.evaluate(() => { t.go('left', [200, 360], false, 5); }); await p.waitForTimeout(500);
  assert.deepEqual(await see(), { '.dock': 1, '.cell:nth-of-type(1)': .35, '.cell.live': 1, '.pill .rec': .35 });
});
await check('the how-to line leaves once the instrument has been played, per instrument', '?manual', async p => {
  const gone = () => p.evaluate(() => document.querySelector('.for-music .how').classList.contains('gone'));
  await p.evaluate(() => { t.mode('music'); t.run(600); }); assert.equal(await gone(), false);
  await p.evaluate(() => { t.music.read = 'E3'; t.run(280); }); assert.equal(await gone(), true);
  await p.evaluate(() => { t.music.read = ''; t.run(600); }); assert.equal(await gone(), true);
  await p.evaluate(() => { t.music.instrument = 'voice'; t.run(20); }); assert.equal(await p.locator('.for-music .how').textContent(), 'Use headphones, or the speakers will feed back.');
  await p.evaluate(() => t.run(450)); assert.match(await p.locator('.for-music .how').textContent(), /^Sing/);
  await p.evaluate(() => { t.voice.state = 'denied'; t.run(20); }); assert.match(await p.locator('.for-music .how').textContent(), /blocking the microphone/);
});
await check('tempo: tap and drag on the same control; bars; AR per mode', '?manual', async p => {
  await p.evaluate(() => { t.mode('music'); t.run(10); });
  await p.click('.bpm'); await p.waitForTimeout(450); await p.click('.bpm');
  const v = await p.evaluate(() => t.settings.value.bpm); assert.ok(v > 90 && v < 140, 'tapped ' + v);
  await p.evaluate(() => { const a = t.at('.bpm'); t.go('right', a, false, 20); t.go('right', a, true, 2); a[0] += 80; t.go('right', a, true, 2); t.go('right', a, false, 2); });
  assert.equal(await p.evaluate(() => t.settings.value.bpm), v + 20);
  await p.click('.bars'); await p.evaluate(() => t.run(10)); assert.equal(await p.locator('.bars').innerText(), '8 bars');
  await p.keyboard.press('v'); assert.deepEqual(await p.evaluate(() => [t.settings.value.arMusic, t.settings.value.arWorkspace]), [false, false]);
  assert.ok(await p.locator('.preview').isVisible()); assert.ok(await p.locator('[title^="Recenter"]').isVisible());
  await p.keyboard.press('v'); assert.ok(await p.locator('.preview').isHidden()); assert.ok(await p.locator('[title^="Recenter"]').isHidden());
});
await check('picking a microphone stores it for the voice instrument', '?manual', async p => {
  await p.evaluate(() => { t.mode('music'); t.music.instrument = 'voice'; t.run(10); }); await p.locator('.pill').getByText('Sound').click(); await p.waitForTimeout(50);
  await p.locator('.sound').getByText('Headset').click();
  assert.equal(await p.evaluate(() => t.settings.value.micId), 'h');
});
await check('undo stays reachable after deleting the last model', '?manual', async p => {
  await p.evaluate(() => t.add('part')); assert.ok(await p.locator('.items').isHidden());
  await p.click('[title^="Delete the"]'); assert.ok(await p.locator('[title^="Undo the last change (C"]').isVisible()); assert.ok(await p.locator('[title^="Delete the"]').isHidden());
});
await check('settings scroll by pinch-drag; items inside do not fire', '?manual', async p => {
  await p.evaluate(() => { t.pinch('right', t.at('[title="Settings"]')); t.run(20); });
  await p.waitForTimeout(50);
  const y = await p.evaluate(() => { const e = document.querySelector('.drawer .devices .item:last-child'), list = document.querySelector('.drawer-body'); e.scrollIntoView({ block: 'center' }); const y0 = list.scrollTop, a = t.at(e); t.run(20); t.go('right', a, false, 20); t.go('right', a, true, 3); for (let i = 0; i < 6; i++) { a[1] -= 40; t.go('right', a, true, 2); } t.go('right', a, false, 2); return list.scrollTop - y0; });
  assert.ok(y > 120, 'scrollTop ' + y); assert.equal(await has(p, 'startCamera'), 1);
});
await check('mouse mode: the simulated hand never double-clicks', '?manual&stay', async p => {
  await p.getByText('Use mouse instead').click(); await p.evaluate(() => t.run(5));
  await p.click('[title="Add a sample model"]'); const b = await p.locator('[title="Add the cube sample"]').boundingBox();
  await p.mouse.move(b.x + 9, b.y + 9); await p.evaluate(b => t.go('right', [b.x + 9, b.y + 9], false, 20), b);
  await p.mouse.down(); await p.evaluate(b => t.go('right', [b.x + 9, b.y + 9], true, 5), b); await p.mouse.up();
  assert.equal(await has(p, 'sample cube'), 1); assert.equal(await p.evaluate(() => t.ui.capture.right), true);
});
await check('keyboard', '?manual', async p => {
  const press = async k => { await p.keyboard.press(k); await p.evaluate(() => t.run(3)); };
  await press('Tab'); assert.equal(await has(p, 'mode music'), 1);
  await press('8'); assert.equal(await p.evaluate(() => t.music.instrument), 'sculpt');
  await press('F2'); await press('Shift+Digit2'); assert.equal(await has(p, 'toggle 1'), 2);
  await press('Space'); assert.equal(await p.evaluate(() => t.drums.playing), true);
  await press('Space'); assert.equal(await p.evaluate(() => t.drums.playing), false);
  await press('r'); assert.equal(await has(p, 'recenter'), 1);
  await press('h'); assert.ok(await p.locator('.help').isVisible());
  assert.deepEqual(await p.evaluate(() => ({ ...t.ui.capture })), { left: true, right: true });
  await press('Space'); assert.equal(await p.evaluate(() => t.drums.playing), false, 'space behind help');
  await press('Escape'); assert.ok(await p.locator('.help').isHidden());
  await press('Tab'); await press('Control+z'); await press('Delete'); assert.equal(await has(p, 'undo'), 1); assert.equal(await has(p, 'remove'), 1);
  const [ch] = await Promise.all([p.waitForEvent('filechooser', { timeout: 3000 }), p.keyboard.press('Control+o')]);
  await ch.setFiles([{ name: 'gear.step', mimeType: '', buffer: Buffer.from('x') }, { name: 'notes.txt', mimeType: '', buffer: Buffer.from('x') }]);
  await p.waitForTimeout(50); assert.equal(await has(p, 'load gear.step'), 1);
});
await check('air pinch on Open files explains itself instead of failing silently', '?manual', async p => {
  // Playwright's evaluate() counts as a user gesture, so pinch from a timer once that has expired, as a real frame would.
  await p.evaluate(() => { setTimeout(() => { t.active = navigator.userActivation.isActive; t.pinch('right', t.at('[title^="Open 3D files"]')); }, 5600); });
  await p.waitForTimeout(5800); assert.equal(await p.evaluate(() => t.active), false);
  assert.ok(await p.getByText('press Ctrl+O, to choose files').isVisible());
});
await check('drop loads files and switches to the workspace', '?manual', async p => {
  await p.evaluate(() => { t.mode('music'); t.run(3); const d = new DataTransfer(); d.items.add(new File(['x'], 'a.obj')); d.items.add(new File(['x'], 'a.mtl')); dispatchEvent(new DragEvent('dragenter', { dataTransfer: d })); dispatchEvent(new DragEvent('drop', { dataTransfer: d, cancelable: true })); });
  await p.waitForTimeout(80);
  assert.equal(await has(p, 'load a.obj,a.mtl'), 1); assert.equal(await has(p, 'mode workspace'), 1); assert.ok(await p.locator('.drop').isHidden());
});
await check('recording downloads a stamped WAV', '?manual', async p => {
  await p.evaluate(() => { t.mode('music'); t.run(10); }); await p.click('.pill .rec'); await p.evaluate(() => t.run(20));
  const [d] = await Promise.all([p.waitForEvent('download'), p.click('.pill .rec')]);
  assert.match(d.suggestedFilename(), /^jarvis-reality_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.wav$/);
});
await check('intro: whole walk-through by hand', '?manual&intro', async p => {
  await p.evaluate(() => { t.hand('left', 400, 300); t.hand('right', 850, 300); t.run(90); });
  assert.equal(await p.locator('.intro h2').textContent(), 'Pinch to grab');
  await p.evaluate(() => { const o = t.at('.orb'), g = t.at('.goal'); t.go('left', o, false, 20); t.go('left', o, true, 3); t.go('left', g, true, 5); t.go('left', g, false, 3); });
  await p.waitForTimeout(750); assert.equal(await p.locator('.intro h2').textContent(), 'Where to?');
  await p.evaluate(() => { t.run(20); t.pinch('right', t.at('.pick')); });
  assert.equal(await has(p, 'mode music'), 1); assert.equal(await p.evaluate(() => t.settings.value.seenIntro), true);
});
await check('camera failure, retry, then a failure in mid-session', '?manual&stay', async p => {
  await p.evaluate(() => t.outcome({ kind: 'error', code: 'no-camera', message: 'none' })); await p.getByText('Start camera').click(); await p.waitForTimeout(120);
  assert.ok(await p.getByText('No camera found').isVisible());
  await p.evaluate(() => { t.outcome({ kind: 'running', fps: 30, latencyMs: 40 }); t.run(3); }); await p.locator('.start').getByText('Try again', { exact: true }).click(); await p.waitForTimeout(120); await p.evaluate(() => t.run(2));
  assert.ok(await p.locator('.topbar').isVisible());
  await p.evaluate(() => { t.status({ kind: 'error', code: 'busy', message: 'gone' }); t.run(3); });
  assert.ok(await p.getByText('Another app is using the camera').isVisible());
});
await check('calibration sets the screen size', '?manual', async p => {
  await p.click('[title="Settings"]'); await p.getByText('Measure with').click();
  const b = await p.locator('.card-handle').boundingBox(), before = await p.evaluate(() => t.settings.value.screenInches);
  await p.mouse.move(b.x + 20, b.y + 80); await p.mouse.down(); await p.mouse.move(b.x + 60, b.y + 80); await p.mouse.up(); await p.getByText('Save size').click();
  const after = await p.evaluate(() => t.settings.value.screenInches); assert.ok(after < before && after >= 10, `${before} -> ${after}`);
});
await check('frame cost with everything moving', '', async p => {
  await p.evaluate(() => { t.crowd(); t.mode('music'); t.drums.playing = true; t.audio.transport.running = true; let a = 0; setInterval(() => { a += .05; t.hand('left', 640 + 600 * Math.cos(a), 360 + 340 * Math.sin(a)); t.hand('right', 640 + 600 * Math.sin(a * .7), 600); }, 16); });
  await p.waitForTimeout(500); await p.evaluate(() => { t.stats.n = t.stats.ms = t.stats.max = 0; }); await p.waitForTimeout(4000);
  const s = await p.evaluate(() => t.stats); console.log(`     update(): ${(s.ms / s.n).toFixed(3)} ms average, ${s.max.toFixed(2)} ms worst, ${s.n} frames`);
  assert.ok(s.ms / s.n < 1);
});
await check('gesture check: tasks, skip, result, log, and everything as it was', '?manual', async p => {
  await p.evaluate(() => { t.mode('music'); t.music.instrument = 'voice'; t.add('part'); t.run(3); });
  await p.keyboard.press('h'); await p.locator('.help').getByText('Gesture check').click();
  const h2 = () => p.locator('.check-run h2').textContent(), next = () => p.evaluate(() => t.run(55));
  await p.locator('.check-card').getByText('Start', { exact: true }).click(); assert.equal(await h2(), 'Hold both open hands up');
  assert.equal(await p.evaluate(() => t.music.instrument), 'chords', 'no microphone during the check'); assert.equal(await has(p, 'mode workspace'), 1);
  await p.evaluate(() => { t.hand('left', 400, 300); t.hand('right', 850, 300); t.run(60); }); assert.equal(await has(p, 'end done'), 1); assert.equal(await p.locator('.check-live > b').textContent(), 'Recognised');
  await next(); assert.equal(await h2(), 'Pinch and hold');
  // A pinch on the skip button is a pinch for the task, nothing else.
  await p.evaluate(() => { const a = t.at('.check-run .btn'); t.go('right', a, false, 20); t.go('right', a, true, 30); }); assert.equal(await h2(), 'Pinch and hold'); assert.equal(await p.locator('.check-live > b').textContent(), 'Pinch seen');
  assert.deepEqual(await p.evaluate(() => ({ ...t.ui.capture })), { left: true, right: true });
  await p.evaluate(() => t.run(35)); assert.equal(await has(p, 'end done'), 2); await next(); assert.equal(await h2(), 'Let go');
  await p.evaluate(() => t.run(500)); assert.equal(await has(p, 'end missed'), 1); await next();
  for (let i = 0; i < 9; i++) { await p.keyboard.press('Space'); await next(); }
  assert.equal(await has(p, 'begin'), 12); assert.equal(await has(p, 'end skipped'), 9);
  assert.equal(await p.locator('.check-card:visible h2').textContent(), '2 of 12 recognised'); assert.match(await p.locator('.check-card:visible').innerText(), /\d+ fps, tracking \d+\/s/);
  assert.deepEqual(await p.evaluate(() => [t.music.instrument, t.items.length, t.log.filter(l => l.startsWith('mode')).at(-1)]), ['voice', 1, 'mode music']);
  await p.locator('.check').getByText('Save log').click(); await p.waitForTimeout(30); assert.match(await p.locator('.check .hint:visible').innerText(), /Saved to C:.*no picture and no sound/);
  await p.keyboard.press('Escape'); assert.ok(await p.locator('.topbar').isVisible());
});
await check('gesture check: stopping half-way restores the mode', '?manual', async p => {
  await p.evaluate(() => { t.mode('music'); t.run(3); }); await p.click('[title="Settings"]'); await p.locator('.drawer').getByText('Gesture check').click(); await p.keyboard.press('Enter'); await p.evaluate(() => t.run(10));
  await p.keyboard.press('Escape'); assert.equal(await has(p, 'end skipped'), 1); assert.equal(await p.evaluate(() => t.log.filter(l => l.startsWith('mode')).at(-1)), 'mode music'); assert.ok(await p.locator('.check').isHidden());
});
await check('the start screen suspends the app and leaving it resumes', '?manual&stay', async p => {
  await p.getByText('Start camera').click(); await p.waitForTimeout(120); await p.evaluate(() => t.run(2)); assert.equal(await has(p, 'resume'), 1); assert.equal(await has(p, 'suspend'), 0);
  await p.evaluate(() => { t.status({ kind: 'error', code: 'busy', message: 'gone' }); t.run(20); }); assert.equal(await has(p, 'suspend'), 1);
  await p.locator('.start').getByText('Try again', { exact: true }).click(); await p.waitForTimeout(120); await p.evaluate(() => t.run(2)); assert.equal(await has(p, 'resume'), 2);
});
await check('sound that goes on in the workspace can be seen and stopped there', '?manual', async p => {
  const chip = p.locator('.topbar').getByText('Sound on');
  await p.evaluate(() => { t.tracks[0].state = 'playing'; t.drums.playing = t.transport.running = true; t.run(30); }); assert.ok(await chip.isVisible());
  await chip.click(); assert.deepEqual(await p.evaluate(() => [t.drums.playing, t.transport.running]), [false, false]); assert.ok(await p.locator('.topbar').getByText('Sound off').isVisible());
  await p.keyboard.press('Space'); assert.deepEqual(await p.evaluate(() => [t.drums.playing, t.transport.running]), [true, true]);
  await p.keyboard.press('Space'); await p.keyboard.press('Tab'); await p.evaluate(() => t.run(30)); assert.deepEqual(await p.evaluate(() => [t.drums.playing, t.transport.running]), [true, true], 'music mode brings it back');
  await p.keyboard.press('Tab'); await p.evaluate(() => { t.drums.playing = false; t.transport.running = false; t.audio.capturing = true; t.run(30); }); assert.ok(await p.locator('.topbar .rec').isVisible());
  await p.click('.topbar .rec'); assert.equal(await has(p, 'captured'), 1);
});
await check('microphone, feedback and equaliser speak up', '?manual', async p => {
  const how = p.locator('.for-music .how');
  await p.evaluate(() => { t.mode('music'); t.music.instrument = 'voice'; t.run(600); t.voice.feedback = true; t.run(20); }); assert.match(await how.textContent(), /speakers feed back/);
  assert.ok(await p.getByText('EQ on').isHidden());
  await p.evaluate(() => { t.voice.feedback = false; t.voice.state = 'denied'; t.audio.bandGains[3] = 5; t.run(20); }); assert.ok(await p.getByText('EQ on').isVisible());
  await p.locator('.hintline').getByText('Try again').click(); assert.equal(await has(p, 'retryMicrophone'), 1);
  await p.keyboard.press('7'); await p.locator('.dock').getByText('Voice').click(); assert.ok(await has(p, 'retryMicrophone') >= 1);
  await p.locator('.pill').getByText('Sound').click(); await p.getByText('Flat EQ').click(); assert.deepEqual(await p.evaluate(() => Math.max(...t.audio.bandGains)), 0); assert.ok(await p.getByText('Flat EQ').isHidden());
});
await check('keys L and P, foreign files, Explode follows the model', '?manual', async p => {
  await p.keyboard.press('l'); await p.waitForTimeout(30); assert.ok(await p.getByText('Log saved to C:').isVisible());
  await p.keyboard.press('p'); await p.evaluate(() => t.run(60)); assert.match(await p.locator('.perf').innerText(), /^\d+ fps, tracking \d+\/s, 41 ms behind$/); await p.keyboard.press('p'); assert.ok(await p.locator('.perf').isHidden());
  await p.evaluate(() => { const d = new DataTransfer(); d.items.add(new File(['x'], 'a.fbx')); dispatchEvent(new DragEvent('drop', { dataTransfer: d, cancelable: true })); }); await p.waitForTimeout(80); assert.equal(await has(p, 'load a.fbx'), 1);
  await p.evaluate(() => { t.add('part'); t.items[0].explode = .5; t.run(3); }); await p.locator('.tools-col').getByText('Explode').click(); assert.match(await p.locator('.explode output').textContent(), /50/);
  await p.evaluate(() => { t.items[0].explode = 0; t.fire('change'); t.run(30); }); assert.match(await p.locator('.explode output').textContent(), /^0/);
});
await browser.close();
process.exit(failed ? 1 : 0);
