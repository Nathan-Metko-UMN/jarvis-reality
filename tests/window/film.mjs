// Films the drawn head with Blender: node tests/window/film.mjs   ->  tests/out/window/head.mjpeg + head.json   (FILM and TILT: see paths.mjs)
// Every picture carries its number as a row of black and white blocks, so that the test knows what the app was looking at.
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BITS, BLOCK, CAMERA, FILM, FPS, LAPTOP, script, TILT } from './paths.mjs';
const root = path.resolve(import.meta.dirname, '../..'), out = path.join(root, 'tests/out/window'), blender = process.env.BLENDER ?? 'C:/Program Files/Blender Foundation/Blender 5.0/blender.exe';
const { frames, parts } = script(), W = 1280, H = 720;
// The same pose is rendered once.
const key = f => JSON.stringify(f), poses = [...new Map(frames.map(f => [key(f), f])).values()], N = Number(process.env.WORKERS ?? 4);
const stamp = createHash('sha1').update(JSON.stringify([poses, LAPTOP, CAMERA, TILT, W, H, N]) + readFileSync(path.join(import.meta.dirname, 'webcam.py')) + readFileSync(path.join(import.meta.dirname, 'face.json'))).digest('hex').slice(0, 10), dir = path.join(out, `cam-${stamp}`);
mkdirSync(dir, { recursive: true }); console.log(`${frames.length} pictures, ${poses.length} different ones -> ${dir}`);
await Promise.all(Array.from({ length: N }, (_, n) => new Promise((ok, bad) => {
  const mine = poses.filter((_, i) => i % N === n), to = path.join(dir, String(n)); mkdirSync(to, { recursive: true });
  if (existsSync(path.join(to, `${String(mine.length - 1).padStart(5, '0')}.jpg`))) return ok();
  const job = path.join(to, 'job.json'); writeFileSync(job, JSON.stringify({ out: to, width: W, height: H, fov: LAPTOP.fov, camera: CAMERA, tilt: TILT, frames: mine }));
  spawn(blender, ['-b', '--python-exit-code', '1', '--python', path.join(import.meta.dirname, 'webcam.py'), '--', job], { stdio: 'ignore' }).on('exit', c => (c ? bad(new Error(`Blender: ${c}`)) : ok()));
})));
const where = new Map(poses.map((p, i) => [key(p), path.join(dir, String(i % N), `${String(Math.floor(i / N)).padStart(5, '0')}.jpg`)]));
// Numbers as a grey strip, 1 pixel per block, blown up by ffmpeg.
const strip = Buffer.alloc(frames.length * BITS); frames.forEach((_, i) => { for (let b = 0; b < BITS; b++) strip[i * BITS + b] = (i >> b) & 1 ? 255 : 0; });
writeFileSync(path.join(dir, 'strip.gray'), strip); writeFileSync(path.join(dir, 'list.txt'), frames.map(f => `file '${where.get(key(f)).replaceAll('\\', '/')}'\nduration ${1 / FPS}`).join('\n'));
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-r', String(FPS), '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'list.txt'), '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${BITS}x1`, '-r', String(FPS), '-i', path.join(dir, 'strip.gray'),
  '-filter_complex', `[0:v]noise=alls=6:allf=t[a];[1:v]scale=${BITS * BLOCK}:${BLOCK}:flags=neighbor[b];[a][b]overlay=0:0`, '-frames:v', String(frames.length), '-c:v', 'mjpeg', '-q:v', '3', '-f', 'mjpeg', path.join(out, `${FILM}.mjpeg`)], { stdio: 'inherit' });
writeFileSync(path.join(out, `${FILM}.json`), JSON.stringify({ fps: FPS, laptop: LAPTOP, camera: CAMERA, tilt: TILT, frames, parts })); console.log('done');
