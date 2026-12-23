/**
 * Browser checks for the workspace, on the real GPU path. Usage:
 *   node tests/workspace-drive.mjs <base url> <scenario ...>
 * Screenshots go to tests/out/workspace.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import * as F from './workspace-fixtures.ts';

const [base = 'http://127.0.0.1:5203/dev/workspace.html', ...wanted] = process.argv.slice(2);
const out = 'tests/out/workspace'; mkdirSync(out, { recursive: true });
const occt = 'node_modules/occt-import-js/test/testfiles/';
const browser = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const errors = [];
let page;
async function fresh(size = { width: 1600, height: 900 }) {
  await page?.context().close();
  page = await (await browser.newContext({ viewport: size })).newPage();
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/GPU stall|ReadPixels/.test(m.text())) errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  await page.goto(base); await page.waitForFunction(() => window.hx);
}
const shot = async (n) => { await page.screenshot({ path: `${out}/${n}.png` }); };
const ev = (f, a) => page.evaluate(f, a);
const step = (n = 1) => ev((n) => hx.step(n), n);
const count = (n) => page.waitForFunction((n) => { hx.step(1); return hx.ws.items().length >= n; }, n, { timeout: 40000 });
const enc = (d) => Buffer.from(d instanceof ArrayBuffer ? new Uint8Array(d) : d).toString('base64');
/** [name, bytes, path?][] -> result of ws.loadFiles */
const load = (files) => ev(async (files) => {
  const t = performance.now(), from = hx.log.length;
  const done = hx.ws.loadFiles(files.map(([name, b64, path]) => { const f = new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], name); if (path) Object.defineProperty(f, 'webkitRelativePath', { value: path }); return f; }));
  let frames = 0, worst = 0, last = performance.now(), on = true;
  const tick = () => { const n = performance.now(); worst = Math.max(worst, n - last); last = n; frames++; if (on) requestAnimationFrame(tick); }; requestAnimationFrame(tick);
  await done; on = false;
  return { ms: Math.round(performance.now() - t), frames, worstFrame: Math.round(worst), items: hx.ws.items(), log: hx.log.slice(from).filter((l) => !l.startsWith('progress')), stages: [...new Set(hx.log.slice(from).filter((l) => l.startsWith('progress')).map((l) => JSON.parse(l.slice(9)).stage))] };
}, files.map(([n, d, p]) => [n, enc(d), p]));

const S = {
  async samples() {
    for (const k of ['reactor', 'gear', 'drone', 'cube']) {
      await fresh(); await ev((k) => { hx.ws.root.visible = true; hx.ws.addSample(k); }, k); await count(1);
      await step(24); await shot(`${k}-appear`); await step(80); await shot(k);
      await ev(() => hx.ws.setExplode(1)); await step(70); await shot(`${k}-explode`);
      await ev(() => { hx.ws.setExplode(0); hx.ws.cycleStyle(); }); await page.waitForTimeout(600); await step(70); await shot(`${k}-holo`);
      await ev(() => hx.ws.cycleStyle()); await step(20); await shot(`${k}-wire`);
      console.log(k, JSON.stringify(await ev(() => ({ i: hx.ws.items(), ...hx.info() }))));
    }
  },
  async close() {
    for (const k of ['reactor', 'gear', 'drone', 'cube']) {
      await fresh(); await ev((k) => { hx.ws.root.visible = true; hx.ws.addSample(k); }, k); await count(1); await step(80);
      await ev(() => { const b = hx.ws.bodies[0]; b.position.set(0, 0, -0.6); hx.ws.select(null); hx.step(30); }); await shot(`close-${k}`);
    }
  },
  async cad() {
    await fresh(); await ev(() => { hx.ws.root.visible = true; });
    const set = [['as1-oc-214.stp', 'cax-if/as1-oc-214.stp'], ['io1.STEP', 'cax-if/io1-cm-214.stp'], ['cube3.step', 'cube-fcstd/cube3.step'], ['inch.stp', 'cube-units/cube-in.step'], ['Cube 10x10.igs', 'cube-10x10mm/Cube 10x10.igs']];
    for (const [i, [name, path]] of set.entries()) {
      const r = await load([[name, readFileSync(occt + path)]]); console.log(name, JSON.stringify(r));
      await step(100); await shot(`cad-${i}`);
      await ev(() => hx.ws.setExplode(1)); await step(60); await shot(`cad-${i}-explode`);
      await ev(() => hx.ws.removeSelected()); await step(60);
    }
    console.log('bad', JSON.stringify(await load([['bad.step', Buffer.from('ISO-10303-21;\nHEADER;\ngarbage')], ['no.stp', Buffer.from('nope')], ['bad.igs', Buffer.from('nope')], ['ok.stp', readFileSync(occt + 'simple-basic-cube/cube.stp')]])));
  },
  async formats() {
    await fresh(); await ev(() => { hx.ws.root.visible = true; });
    const g = F.gltfParts('Tex/Wood%20A.png', 'Data.bin'), o = F.objFiles(), tex = F.png([230, 150, 60], [90, 45, 20]);
    const ktx = F.gltfParts('solid.ktx2', 'k.bin'); ktx.json.extensionsUsed = ktx.json.extensionsRequired = ['KHR_texture_basisu']; ktx.json.textures = [{ extensions: { KHR_texture_basisu: { source: 0 } } }];
    const cases = {
      gltf: [['scene.gltf', Buffer.from(JSON.stringify(g.json)), 'P/scene.gltf'], ['data.BIN', g.data, 'P/data.BIN'], ['wood a.PNG', tex, 'P/tex/wood a.PNG']],
      obj: [['scene.obj', Buffer.from(o.obj), 'O/scene.obj'], ['my scene.MTL', Buffer.from(o.mtl), 'O/my scene.MTL'], ['checker tex.png', F.png([53, 224, 255], [10, 40, 60]), 'O/textures/checker tex.png']],
      draco: [['draco.glb', F.dracoGlb()]], meshopt: [['meshopt.glb', F.meshoptGlb()]], skinned: [['skinned.glb', F.skinnedGlb()]],
      ktx2: [['ktx.gltf', Buffer.from(JSON.stringify(ktx.json))], ['k.bin', ktx.data], ['solid.ktx2', F.uastcKtx2(20, 200, 90)]],
      stlcolor: [['color.stl', F.binaryStl([F.boxMesh(1, 1, 1), F.boxMesh(0.4, 0.4, 0.4, 0, 0, 1)], 0x7c00 | 0x1e0)]],
      noTexture: [['lost.gltf', Buffer.from(JSON.stringify({ ...g.json, buffers: [{ ...g.json.buffers[0], uri: 'data:application/octet-stream;base64,' + enc(g.data) }] }))]],
    };
    for (const [k, files] of Object.entries(cases)) {
      console.log(k, JSON.stringify(await load(files)));
      await step(90); await ev(() => { hx.ws.bodies.at(-1)?.quaternion.setFromEuler(new hx.THREE.Euler(0.4, -0.6, 0)); }); await step(2); await shot(`fmt-${k}`);
      if (k === 'skinned') { await ev(() => hx.ws.cycleStyle()); await step(30); await shot('fmt-skinned-holo'); }
      await ev(() => hx.ws.removeSelected()); await step(60);
    }
  },
  async hands() {
    await fresh(); await ev(() => hx.ws.enter()); await count(1); await step(80);
    await ev(() => { hx.user.right.show().at(0.5, 0.1, -3); hx.user.eye.x = 0.8; hx.user.eye.y = 0.5; }); await step(30); await shot('hands-hover');
    await ev(() => { hx.user.right.pinch(); }); await step(3); await ev(() => { for (let i = 0; i < 50; i++) { hx.user.right.move(0.012, 0.004, 0.01).rotate(0, i * 0.012, i * 0.01); hx.step(1); } }); await shot('hands-grab');
    await ev(() => { hx.user.left.show().at(-0.1, 0, -2.6); hx.step(4); hx.user.left.pinch(); hx.step(3); for (let i = 0; i < 50; i++) { hx.user.left.move(-0.012, -0.006); hx.step(1); } }); await shot('hands-two');
    await ev(() => { hx.user.left.pinch(false); hx.user.right.pinch(false); hx.step(5); hx.user.left.show(false); hx.user.right.at(0.3, 0, -3).gesture('thumbsDown'); hx.step(42); }); await shot('hands-delete');
    await ev(() => hx.step(30)); await shot('hands-dissolve'); await step(40); console.log(JSON.stringify(await ev(() => hx.log)));
    await ev(() => { hx.user.right.show(false); hx.ws.undo(); hx.step(90); hx.ws.addSample('drone'); }); await count(2); await ev(() => { hx.ws.addSample('cube'); }); await count(3); await step(80); await shot('hands-three');
  },
  async big() {
    await fresh(); await ev(() => { hx.ws.root.visible = true; });
    const boxes = []; for (let i = 0; i < 80000; i++) { const a = i * 0.05, r = 5 + i * 0.0012; boxes.push(F.boxMesh(0.4, 0.4, 0.4, Math.cos(a) * r, Math.sin(a) * r, Math.sin(i * 0.01) * 8)); }
    writeFileSync(`${out}/big.stl`, Buffer.from(F.binaryStl(boxes)));
    const pick = async (path) => {
      await ev(() => { document.getElementById('f')?.remove(); const i = document.createElement('input'); i.type = 'file'; i.id = 'f'; i.multiple = true; document.body.append(i); });
      await page.setInputFiles('#f', path);
    };
    await pick(`${out}/big.stl`);
    const timed = () => ev(async () => { let worst = 0, last = performance.now(), on = true; const tick = () => { const n = performance.now(); worst = Math.max(worst, n - last); last = n; hx.step(1); if (on) requestAnimationFrame(tick); }; requestAnimationFrame(tick); const t = performance.now(); await hx.ws.loadFiles([...document.getElementById('f').files]); on = false; return { ms: Math.round(performance.now() - t), worstFrame: Math.round(worst), items: hx.ws.items(), errors: hx.log.filter((l) => l.startsWith('error')) }; });
    console.log('960k-triangle stl', JSON.stringify(await timed())); await step(80); console.log(JSON.stringify(await ev(() => hx.measure(60)))); await shot('big');
    await ev(() => hx.ws.cycleStyle()); await page.waitForFunction(() => { hx.step(1); return hx.ws.bodies[0].surfaces.some((s) => s.lines); }, null, { timeout: 30000 }); await step(5); await shot('big-holo');
    await ev(() => { hx.ws.cycleStyle(); hx.step(5); }); await shot('big-wire');
    // a CAD load that is cancelled while OpenCascade is busy must not block the next one
    await pick([occt + 'cax-if/as1-oc-214.stp', occt + 'cax-if/dm1-oc-214.stp']);
    console.log('cancel', JSON.stringify(await ev(async () => { const n = hx.ws.items().length, p = hx.ws.loadFiles([...document.getElementById('f').files]); await new Promise((r) => setTimeout(r, 350)); const t = performance.now(); hx.ws.cancelLoading(); await p; return { stoppedInMs: Math.round(performance.now() - t), added: hx.ws.items().length - n }; })));
    console.log('after cancel', JSON.stringify(await timed()));
  },
  async perf() {
    await fresh({ width: 1920, height: 1200 }); await ev(() => { hx.ws.root.visible = true; });
    for (const k of ['reactor', 'gear', 'drone', 'cube']) { await ev((k) => hx.ws.addSample(k), k); await page.waitForFunction((k) => { hx.step(1); return !hx.ws.loading; }, k); }
    await step(80); console.log('4 samples', JSON.stringify(await ev(() => hx.measure(200))));
    await ev(async () => { for (const i of hx.ws.items()) { hx.ws.select(i.id); hx.ws.cycleStyle(); } }); await page.waitForTimeout(1500); await step(10);
    console.log('4 holograms', JSON.stringify(await ev(() => hx.measure(200)))); await shot('perf-holo');
    const before = await ev(() => hx.info());
    await ev(() => { for (const i of [...hx.ws.items()]) { hx.ws.select(i.id); hx.ws.removeSelected(); } hx.step(60); }); console.log('memory', JSON.stringify(before), '->', JSON.stringify(await ev(() => hx.info())));
    await ev(() => { hx.ws.dispose(); hx.step(2); }); console.log('disposed', JSON.stringify(await ev(() => hx.info())));
  },
};
let failed = 0;
for (const s of wanted.length ? wanted : Object.keys(S)) { try { await S[s](); } catch (e) { failed++; console.log('FAILED', s, e.message.slice(0, 600)); } }
if (errors.length) console.log('PAGE MESSAGES\n' + [...new Set(errors)].join('\n').slice(0, 5000));
writeFileSync(`${out}/last-run.txt`, new Date().toISOString());
await browser.close(); process.exit(failed);
