// Writes tests/out/tracking/fake.mjpeg, a 20 s 1280x720 30 fps webcam clip, and its ground truth fake-truth.json.
//   npx vite --port 5201 --strictPort   (in another terminal)
//   node dev/tracking-clip.mjs [portrait.jpg]
// Use it with Edge/Chromium/Electron: --use-fake-ui-for-media-stream --use-fake-device-for-media-stream
//   --use-file-for-fake-video-capture=<absolute path to fake.mjpeg>
import { chromium } from 'playwright-core'; import fs from 'node:fs'; import { spawn } from 'node:child_process';
const photo = process.argv[2] ?? 'tests/out/tracking/img/portrait.jpg', out = 'tests/out/tracking';
fs.mkdirSync(out, { recursive: true });
const b = await chromium.launch({ channel: 'msedge', headless: true, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio'] });
const p = await b.newPage({ viewport: { width: 1280, height: 720 } });
p.on('pageerror', (e) => console.log(e.message));
await p.goto('http://127.0.0.1:5201/dev/tracking-clip.html');
await p.waitForFunction(() => window.ready);
if (fs.existsSync(photo)) await p.evaluate((u) => window.setPortrait(u), 'data:image/jpeg;base64,' + fs.readFileSync(photo).toString('base64'));
else console.log('No portrait photo: the clip will have hands but no face.');
const ff = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'mjpeg', '-framerate', '30', '-i', '-', '-c:v', 'copy', '-f', 'mjpeg', `${out}/fake.mjpeg`], { stdio: ['pipe', 'inherit', 'inherit'] });
const truth = [], n = await p.evaluate(() => window.frames);
for (let i = 0; i < n; i++) {
  const [t, u] = await p.evaluate((i) => [window.draw(i), document.getElementById('c').toDataURL('image/jpeg', 0.92)], i);
  truth.push(t);
  if (!ff.stdin.write(Buffer.from(u.split(',')[1], 'base64'))) await new Promise((r) => ff.stdin.once('drain', r));
}
ff.stdin.end();
await new Promise((r) => ff.on('close', r));
fs.writeFileSync(`${out}/fake-truth.json`, JSON.stringify(truth));
console.log(n, 'frames');
await b.close();
