/// <reference lib="webworker" />
import { FaceLandmarker, HandLandmarker, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { Category, FaceLandmarkerResult, HandLandmarkerResult, PoseLandmarkerResult } from '@mediapipe/tasks-vision';
import testHand from './selftest.jpg?url';
import { FACE_POINTS, POSE_POINTS, type Delegate, type FromWorker, type RawFace, type RawHand, type RawPose, type ToWorker } from './protocol';

const scope = self as unknown as DedicatedWorkerGlobalScope & { import?: (url: string) => Promise<unknown>; ModuleFactory?: unknown };
// MediaPipe's loader tries importScripts, which module workers reject, then calls self.import if it exists.
// The script sets self.ModuleFactory, which every landmarker consumes and clears; a second import() of the same
// URL is cached and would not run it again, so keep the factory and hand it out each time.
let factory: unknown;
scope.import = async (url) => {
  if (!factory) { await import(/* @vite-ignore */ url); factory = scope.ModuleFactory; }
  scope.ModuleFactory = factory;
};

const post = (m: FromWorker, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

interface Models { hands: HandLandmarker; face: FaceLandmarker; pose: PoseLandmarker }
let models: Models | null = null;
let config: Extract<ToWorker, { type: 'init' }>;
let delegate: Delegate = 'GPU';
let busy = false;
let lastTs = 0;

const blank = new OffscreenCanvas(320, 240);
blank.getContext('2d')!.fillRect(0, 0, 320, 240);

async function createModels(d: Delegate): Promise<Models> {
  const fileset = {
    wasmLoaderPath: `${config.wasmBase}/vision_wasm_module_internal.js`,
    wasmBinaryPath: `${config.wasmBase}/vision_wasm_module_internal.wasm`,
  };
  const base = (file: string) => ({ modelAssetPath: `${config.modelBase}/${file}`, delegate: d });
  const made: Partial<Models> = {};
  try {
    post({ type: 'progress', message: `Loading hand model (${d})` });
    made.hands = await HandLandmarker.createFromOptions(fileset, {
      baseOptions: base('hand_landmarker.task'), canvas: glCanvas(d), runningMode: 'VIDEO', numHands: 2,
      minHandDetectionConfidence: 0.35, minHandPresenceConfidence: 0.35, minTrackingConfidence: 0.5,
    });
    post({ type: 'progress', message: `Loading face model (${d})` });
    made.face = await FaceLandmarker.createFromOptions(fileset, {
      baseOptions: base('face_landmarker.task'), canvas: glCanvas(d), runningMode: 'VIDEO', numFaces: 1,
      outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
    });
    post({ type: 'progress', message: `Loading arm model (${d})` });
    made.pose = await PoseLandmarker.createFromOptions(fileset, {
      baseOptions: base('pose_landmarker_lite.task'), canvas: glCanvas(d), runningMode: 'VIDEO', numPoses: 1,
    });
    // The first inference compiles shaders and can take seconds: do it before reporting ready.
    post({ type: 'progress', message: 'Preparing the graphics chip (slower the first time)' });
    await selfTest(made.hands, d);
    made.hands.detectForVideo(blank, ++lastTs); // forget the test hand
    made.face.detectForVideo(blank, lastTs);
    made.pose.detectForVideo(blank, lastTs, () => {});
    return made as Models;
  } catch (e) {
    closeModels(made);
    throw e;
  }
}

/** Some graphics drivers run the models without any error and return nonsense or nothing. Show the hand model a
 *  known hand, so that such a machine falls back to the CPU instead of silently never seeing the user. */
async function selfTest(hands: HandLandmarker, d: Delegate) {
  let picture: ImageBitmap;
  try { picture = await createImageBitmap(await (await fetch(testHand)).blob()); } catch { return; }
  let seen = false;
  for (let i = 0; i < 3 && !seen; i++) {
    const tip = hands.detectForVideo(picture, ++lastTs).landmarks[0]?.[8];
    seen = !!tip && Math.hypot(tip.x - 0.72, tip.y - 0.197) < 0.08;
  }
  picture.close();
  if (!seen && d === 'GPU') throw new Error('The graphics chip gives wrong results');
}

function glCanvas(d: Delegate): OffscreenCanvas {
  const c = new OffscreenCanvas(1, 1);
  if (d === 'GPU') c.addEventListener('webglcontextlost', () => void fallBack(new Error('GPU context lost')));
  return c;
}

function closeModels(m: Partial<Models> | null) {
  for (const t of [m?.hands, m?.face, m?.pose]) try { t?.close(); } catch { /* already broken */ }
}

async function init() {
  try {
    models = await createModels(delegate);
  } catch (e) {
    if (delegate === 'CPU') return post({ type: 'error', message: String((e as Error)?.message ?? e) });
    delegate = 'CPU';
    return init();
  }
  resetSchedule();
  post({ type: 'ready', delegate });
}

let rebuilding = false;
/** Detection broke at run time: rebuild on the CPU, or give up if already there. */
async function fallBack(e: unknown) {
  if (rebuilding || !models) return;
  if (delegate === 'CPU') return post({ type: 'error', message: String((e as Error)?.message ?? e) });
  rebuilding = true;
  closeModels(models);
  models = null;
  delegate = 'CPU';
  await init();
  rebuilding = false;
}

// ───────── scheduling: hands always, face and pose as often as the camera interval allows ─────────
const cost = { hands: 0, face: 0, pose: 0 };
let interval = 33, sinceFace = 0, sincePose = 0;
function resetSchedule() { cost.hands = cost.face = cost.pose = 0; sinceFace = sincePose = 99; }
const ema = (old: number, v: number) => (old ? old + (v - old) * 0.1 : v);

function plan(): { face: boolean; pose: boolean } {
  const budget = Math.min(interval, 40) * 0.8;
  const { hands: h, face: f, pose: p } = cost;
  const faceEvery = h + f + p / 3 < budget ? 1 : h + f < budget * 1.5 ? 2 : 3;
  const poseEvery = h + f / faceEvery + p / 2 < budget ? 2 : h + (f + p) / 3 < budget ? 3 : 5;
  sinceFace++; sincePose++;
  let pose = sincePose >= poseEvery;
  const face = sinceFace >= faceEvery;
  // When time is short never stack all three on one frame.
  if (pose && face && h + f + p > budget && sincePose < poseEvery + 2) pose = false;
  if (face) sinceFace = 0;
  if (pose) sincePose = 0;
  return { face, pose };
}

function packPoints(src: ArrayLike<{ x: number; y: number; z: number }>): Float32Array {
  const out = new Float32Array(src.length * 3);
  for (let i = 0; i < src.length; i++) { out[i * 3] = src[i].x; out[i * 3 + 1] = src[i].y; out[i * 3 + 2] = src[i].z; }
  return out;
}
function packHands(r: HandLandmarkerResult): RawHand[] {
  return r.landmarks.map((lm, i) => {
    const c = r.handedness[i][0];
    return { image: packPoints(lm), world: packPoints(r.worldLandmarks[i]), label: c.categoryName === 'Left' ? 'left' : 'right', score: c.score };
  });
}
function packFace(r: FaceLandmarkerResult): RawFace | null {
  const lm = r.faceLandmarks[0], m = r.facialTransformationMatrixes[0];
  if (!lm || !m) return null;
  const image = new Float32Array(FACE_POINTS.length * 2);
  FACE_POINTS.forEach((p, i) => { image[i * 2] = lm[p].x; image[i * 2 + 1] = lm[p].y; });
  const face: RawFace = { image, matrix: Float32Array.from(m.data), jawOpen: 0, smile: 0, browRaise: 0, blinkLeft: 0, blinkRight: 0 };
  for (const c of (r.faceBlendshapes[0]?.categories ?? []) as Category[]) {
    if (c.categoryName === 'jawOpen') face.jawOpen = c.score;
    else if (c.categoryName === 'mouthSmileLeft' || c.categoryName === 'mouthSmileRight') face.smile += c.score / 2;
    else if (c.categoryName === 'browInnerUp') face.browRaise += c.score * 0.5;
    else if (c.categoryName === 'browOuterUpLeft' || c.categoryName === 'browOuterUpRight') face.browRaise += c.score * 0.25;
    else if (c.categoryName === 'eyeBlinkLeft') face.blinkLeft = c.score;
    else if (c.categoryName === 'eyeBlinkRight') face.blinkRight = c.score;
  }
  return face;
}
function packPose(r: PoseLandmarkerResult): RawPose | null {
  const lm = r.landmarks[0], w = r.worldLandmarks[0];
  if (!lm || !w) return null;
  const image = new Float32Array(POSE_POINTS.length * 3), world = new Float32Array(POSE_POINTS.length * 3);
  POSE_POINTS.forEach((p, i) => {
    image.set([lm[p].x, lm[p].y, lm[p].visibility ?? 0], i * 3);
    world.set([w[p].x, w[p].y, w[p].z], i * 3);
  });
  return { image, world };
}

/**
 * The GPU path shrinks pictures to the palm detector's 192 px without any anti-aliasing, and then misses hands that
 * the CPU path finds. Shrinking with proper filtering first restores most of them. Tracked hands keep a resolution
 * that is sharp enough for fingertips; while a hand is missing, an occasional smaller picture looks for it.
 */
const TRACK_WIDTH = 576, SEARCH_WIDTH = 256;
let canvas: OffscreenCanvas | null = null, pen: OffscreenCanvasRenderingContext2D | null = null;
let handCount = 0, sinceSearch = 0;
function handImage(frame: VideoFrame | ImageBitmap, width: number, height: number): TexImageSource {
  sinceSearch++;
  const search = delegate === 'GPU' && handCount < 2 && sinceSearch >= (handCount === 0 ? 2 : 6);
  if (search) sinceSearch = 0;
  const w = Math.min(width, search ? SEARCH_WIDTH : TRACK_WIDTH), h = Math.round((w * height) / width);
  if (w === width) return frame;
  canvas ??= new OffscreenCanvas(w, h);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; pen = null; }
  pen ??= canvas.getContext('2d', { alpha: false })!;
  pen.imageSmoothingEnabled = true;
  pen.imageSmoothingQuality = 'medium'; // mipmaps
  pen.drawImage(frame, 0, 0, w, h);
  return canvas;
}

function detect(frame: VideoFrame | ImageBitmap, ts: number, forget: boolean) {
  const m = models!;
  const width = 'displayWidth' in frame ? frame.displayWidth : frame.width;
  const height = 'displayHeight' in frame ? frame.displayHeight : frame.height;
  // MediaPipe needs strictly increasing integer-ish timestamps, also after a camera restart.
  let mpTs = Math.max(lastTs + 1, Math.round(ts));
  if (lastTs > 1) interval += (Math.min(200, mpTs - lastTs) - interval) * 0.1;
  lastTs = mpTs;
  const todo = plan();

  let t = performance.now();
  const small = handImage(frame, width, height);
  if (forget) { m.hands.detectForVideo(blank, mpTs); lastTs = ++mpTs; }
  // The CPU path reads every picture back from the GPU, so there a small one serves all models.
  const full = delegate === 'CPU' ? small : frame;
  const hands = packHands(m.hands.detectForVideo(small, mpTs));
  handCount = hands.length;
  let ms = performance.now() - t;
  cost.hands = ema(cost.hands, ms);
  post({ type: 'hands', ts, hands, width, height, ms }, hands.flatMap((h) => [h.image.buffer, h.world.buffer]));

  if (todo.face) {
    t = performance.now();
    const face = packFace(m.face.detectForVideo(full, mpTs));
    ms = performance.now() - t;
    cost.face = ema(cost.face, ms);
    post({ type: 'face', ts, face, width, height, ms });
  }
  if (todo.pose) {
    t = performance.now();
    let pose: RawPose | null = null;
    m.pose.detectForVideo(full, mpTs, (r) => { pose = packPose(r); });
    ms = performance.now() - t;
    cost.pose = ema(cost.pose, ms);
    post({ type: 'pose', ts, pose, width, height, ms });
  }
}

scope.onmessage = async (ev: MessageEvent<ToWorker>) => {
  const m = ev.data;
  if (m.type === 'init') {
    config = m;
    delegate = m.delegate;
    await init();
    return;
  }
  if (busy || !models) { m.frame.close(); post({ type: 'idle', ts: m.ts }); return; }
  busy = true;
  try {
    detect(m.frame, m.ts, !!m.forget);
  } catch (e) {
    await fallBack(e);
  } finally {
    m.frame.close();
    busy = false;
    post({ type: 'idle', ts: m.ts });
  }
};
