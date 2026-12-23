/** Raw model check: runs still images through the real worker. window.probe(url, delegate) -> messages */
import type { FromWorker, ModelName } from '../src/tracking/protocol';
let w: Worker | null = null;
let onMsg: (m: FromWorker) => void = () => {};
let ts = 1000;
const ALL: ModelName[] = ['hands', 'face', 'pose'];
const start = (delegate: 'GPU' | 'CPU') => new Promise<string[]>((res, rej) => {
  w?.terminate();
  const log: string[] = [];
  const t0 = performance.now();
  w = new Worker(new URL('../src/tracking/vision.worker.ts', import.meta.url), { type: 'module' });
  w.onerror = (e) => rej(new Error('worker error ' + e.message));
  w.onmessage = (e) => onMsg(e.data);
  onMsg = (m) => {
    log.push(`${Math.round(performance.now() - t0)} ${JSON.stringify(m)}`);
    if (m.type === 'ready') res(log);
    if (m.type === 'error') rej(new Error(m.message));
  };
  const root = new URL(import.meta.env.DEV ? '/' : './', document.baseURI).href;
  w.postMessage({ type: 'init', wasmBase: root + 'vendor/mediapipe', modelBase: root + 'models', delegate, models: ALL });
});
/** Pads the picture into a 1280x720 frame, as a webcam would deliver it, and feeds it `n` times. */
const probe = async (url: string, n = 6, scale = 1) => {
  const bmp = await createImageBitmap(await (await fetch(url)).blob());
  const c = new OffscreenCanvas(1280, 720), g = c.getContext('2d')!;
  const k = Math.min(1280 / bmp.width, 720 / bmp.height) * scale;
  const out: any = { ms: { hands: [], face: [], pose: [] } };
  for (let i = 0; i < n; i++) {
    g.fillStyle = '#777'; g.fillRect(0, 0, 1280, 720);
    g.drawImage(bmp, 640 - (bmp.width * k) / 2, 360 - (bmp.height * k) / 2, bmp.width * k, bmp.height * k);
    const frame = new VideoFrame(c, { timestamp: ts * 1000 });
    ts += 33;
    await new Promise<void>((res) => {
      onMsg = (m) => {
        if (m.type === 'hands') { out.hands = m.hands.map((h) => ({ ...h, image: [...h.image], world: [...h.world] })); out.ms.hands.push(+m.ms.toFixed(1)); }
        if (m.type === 'face') { out.face = m.face && { ...m.face, image: [...m.face.image], matrix: [...m.face.matrix] }; out.ms.face.push(+m.ms.toFixed(1)); }
        if (m.type === 'pose') { out.pose = m.pose && { image: [...m.pose.image], world: [...m.pose.world] }; out.ms.pose.push(+m.ms.toFixed(1)); }
        if (m.type === 'idle') res();
      };
      w!.postMessage({ type: 'frame', frame, ts, run: ALL }, [frame]);
    });
  }
  return out;
};
/** One already-composed camera frame at a given clip time; returns the raw messages. */
const feed = async (url: string, at: number, forget = false) => {
  const bmp = await createImageBitmap(await (await fetch(url)).blob());
  const frame = new VideoFrame(bmp, { timestamp: at * 1000 }), out: any = {};
  bmp.close();
  await new Promise<void>((res) => {
    onMsg = (m) => {
      if (m.type === 'hands') out.hands = m.hands.map((h) => ({ ...h, image: [...h.image], world: [...h.world] }));
      if (m.type === 'face') out.face = m.face && { ...m.face, image: [...m.face.image], matrix: [...m.face.matrix] };
      if (m.type === 'pose') out.pose = m.pose && { image: [...m.pose.image], world: [...m.pose.world] };
      if (m.type === 'idle') res();
    };
    w!.postMessage({ type: 'frame', frame, ts: at, run: ALL, forget }, [frame]);
  });
  return out;
};
Object.assign(window, { start, probe, feed, ready: true });
