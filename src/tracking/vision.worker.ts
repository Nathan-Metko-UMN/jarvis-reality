/// <reference lib="webworker" />
import { FaceLandmarker, HandLandmarker, PoseLandmarker } from '@mediapipe/tasks-vision';
import type { Category, FaceLandmarkerResult, HandLandmarkerResult, PoseLandmarkerResult } from '@mediapipe/tasks-vision';
import { cpuCanvas } from './cpuCanvas';
import { PictureReader } from './picture';
import testHand from './selftest.jpg?url';
import { FACE_POINTS, POSE_POINTS, type Delegate, type FromWorker, type ModelName, type RawFace, type RawHand, type RawPose, type ToWorker } from './protocol';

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

interface Models { hands?: HandLandmarker; face?: FaceLandmarker; pose?: PoseLandmarker }
let models: Models | null = null;
let config: Extract<ToWorker, { type: 'init' }>;
let delegate: Delegate = 'GPU';
let busy = false;
let lastTs = 0;

const blank = new OffscreenCanvas(320, 240);
blank.getContext('2d')!.fillRect(0, 0, 320, 240);

const fileset = () => ({
  wasmLoaderPath: `${config.wasmBase}/vision_wasm_module_internal.js`,
  wasmBinaryPath: `${config.wasmBase}/vision_wasm_module_internal.wasm`,
});
const base = (file: string, d: Delegate) => ({ baseOptions: { modelAssetPath: `${config.modelBase}/${file}`, delegate: d }, canvas: glCanvas(d), runningMode: 'VIDEO' as const });

async function createHands(d: Delegate): Promise<HandLandmarker> {
  const hands = await HandLandmarker.createFromOptions(fileset(), {
    ...base('hand_landmarker.task', d), numHands: 2, minHandDetectionConfidence: 0.35, minHandPresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  });
  try {
    // The first inference compiles shaders and can take seconds: do it before reporting ready.
    await selfTest(hands, d);
    hands.detectForVideo(blank, ++lastTs); // forget the test hand
  } catch (e) { closeModels({ hands }); throw e; }
  return hands;
}

async function createModels(d: Delegate): Promise<Models> {
  const made: Models = {}, want = config.models;
  try {
    if (want.includes('hands')) {
      post({ type: 'progress', message: d === 'GPU' ? 'Preparing the hand model (slower the first time)' : 'Preparing the hand model on the processor' });
      made.hands = await createHands(d);
    }
    if (want.includes('face')) {
      made.face = await FaceLandmarker.createFromOptions(fileset(), { ...base('face_landmarker.task', d), numFaces: 1, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true });
      made.face.detectForVideo(blank, ++lastTs);
    }
    if (want.includes('pose')) {
      made.pose = await PoseLandmarker.createFromOptions(fileset(), { ...base('pose_landmarker_lite.task', d), numPoses: 1 });
      made.pose.detectForVideo(blank, ++lastTs, () => {});
    }
    return made;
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
  if (d === 'CPU') return cpuCanvas();
  const c = new OffscreenCanvas(1, 1);
  c.addEventListener('webglcontextlost', () => { if (delegate === 'GPU') void fallBack(new Error('GPU context lost')); });
  return c;
}

function closeModels(m: Models | null) {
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
  post({ type: 'ready', delegate });
}

let rebuilding = false;
/** Detection broke at run time: rebuild on the CPU, or give up if already there. */
async function fallBack(e: unknown) {
  if (rebuilding || !models) return;
  if (delegate === 'CPU') return post({ type: 'error', message: String((e as Error)?.message ?? e) });
  rebuilding = true;
  closeModels(models);
  closeModels({ hands: spare?.hands });
  spare = null;
  models = null;
  delegate = 'CPU';
  await init();
  rebuilding = false;
}

// ───────── trying the other processor for the hands ─────────
/** Pictures with a hand in them that a trial lasts; the first few still search for the hands and do not count. */
const TRIAL_SKIP = 4, TRIAL_FRAMES = 14;
/** Average time per picture and hand. */
let handsMs = 0;
/** While a trial runs: the model that was in use before. */
let spare: { hands: HandLandmarker; delegate: Delegate; before: number; ms: number[] } | null = null;
async function trial() {
  if (spare || !models?.hands || rebuilding) return;
  const other: Delegate = delegate === 'GPU' ? 'CPU' : 'GPU', before = handsMs;
  let hands: HandLandmarker;
  try { hands = await createHands(other); } catch { return post({ type: 'chosen', delegate, before, trial: Infinity }); }
  if (!models?.hands) return closeModels({ hands });
  spare = { hands: models.hands, delegate, before, ms: [] };
  models.hands = hands;
  delegate = other;
}
function judge(ms: number) {
  if (!spare) return;
  spare.ms.push(ms);
  if (spare.ms.length < TRIAL_FRAMES) return;
  const s = spare, seen = s.ms.slice(TRIAL_SKIP).sort((a, b) => a - b), mid = seen[seen.length >> 1];
  spare = null;
  let loser = s.hands;
  // Only a clear win is worth the change.
  if (mid > s.before * 0.8) { loser = models!.hands!; models!.hands = s.hands; delegate = s.delegate; handsMs = s.before; } else handsMs = mid;
  closeModels({ hands: loser });
  post({ type: 'chosen', delegate, before: s.before, trial: mid });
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
 * The hand model shrinks pictures to its palm detector's 192 px without any anti-aliasing on the GPU, and then misses hands
 * that the CPU path finds. Shrinking with proper averaging first restores most of them. Tracked hands keep a resolution
 * that is sharp enough for fingertips; while a hand is missing, an occasional smaller picture looks for it.
 */
const TRACK_WIDTH = 576, SEARCH_WIDTH = 256;
/** One picture serves face and arms. */
const BODY_WIDTH = 640;
const reader = new PictureReader();
let handCount = 0, sinceSearch = 0;
/** x, y of every joint in the last picture: the next one is exposed for them. */
let joints: number[] = [];
function handWidth(): number {
  sinceSearch++;
  // The processor shrinks properly by itself, but only the small picture averages the noise of a dark room away.
  const search = handCount < 2 && sinceSearch >= (handCount === 0 ? 2 : 6);
  if (search) sinceSearch = 0;
  return search ? SEARCH_WIDTH : TRACK_WIDTH;
}

async function detect(frame: VideoFrame | ImageBitmap, ts: number, run: readonly ModelName[], forget: boolean) {
  const width = 'displayWidth' in frame ? frame.displayWidth : frame.width;
  const height = 'displayHeight' in frame ? frame.displayHeight : frame.height;
  const start = performance.now(), picture = await reader.read(frame, run.includes('hands') ? handWidth() : BODY_WIDTH, run.includes('hands') ? joints : undefined);
  // The models may have been replaced while the picture was being copied.
  const m = models;
  if (!m) return;
  // MediaPipe needs strictly increasing integer-ish timestamps, also after a camera restart.
  let mpTs = lastTs = Math.max(lastTs + 1, Math.round(ts));

  if (m.hands && run.includes('hands')) {
    if (forget) { m.hands.detectForVideo(blank, mpTs); lastTs = ++mpTs; }
    const hands = packHands(m.hands.detectForVideo(picture, mpTs)), ms = performance.now() - start;
    handCount = hands.length;
    joints = hands.flatMap((h) => Array.from({ length: 42 }, (_, i) => h.image[(i >> 1) * 3 + (i & 1)]));
    // Without a hand there is less to do; that says nothing about the speed.
    if (handCount) handsMs = handsMs ? handsMs + (ms / handCount - handsMs) * 0.1 : ms / handCount;
    post({ type: 'hands', ts, hands, width, height, ms }, hands.flatMap((h) => [h.image.buffer, h.world.buffer]));
    if (handCount) judge(ms / handCount);
  }
  const face = m.face && run.includes('face'), arms = m.pose && run.includes('pose');
  if (!face && !arms) return;
  let t = start;
  if (face) {
    const seen = packFace(m.face!.detectForVideo(picture, mpTs));
    post({ type: 'face', ts, face: seen, width, height, ms: performance.now() - t });
    t = performance.now();
  }
  if (arms) {
    let pose: RawPose | null = null;
    m.pose!.detectForVideo(picture, mpTs, (r) => { pose = packPose(r); });
    post({ type: 'pose', ts, pose, width, height, ms: performance.now() - t });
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
  if (m.type === 'trial') return trial();
  if (busy || !models) { m.frame.close(); post({ type: 'idle', ts: m.ts }); return; }
  busy = true;
  try {
    await detect(m.frame, m.ts, m.run, !!m.forget);
  } catch (e) {
    await fallBack(e);
  } finally {
    m.frame.close();
    busy = false;
    post({ type: 'idle', ts: m.ts });
  }
};
