import type { ScreenInfo, Settings, Tracker, TrackerStatus, TrackingLoad } from '../core/types';
import { CameraError, listCameras, openCamera, stopStream } from './camera';
import { TrackingCore } from './core';
import type { HeadReading } from './headTracker';
import type { FromWorker, ModelName, RawMessage, ToWorker } from './protocol';

/** Give up on a camera that opens but never delivers a picture. */
const FIRST_FRAME_TIMEOUT = 8000;
/** The worker answers within milliseconds; if it is silent this long a frame was lost, so send another. */
const STALL_MS = 3000;
/** The camera counts as silent after this long without a picture, and is opened once more after RETRY_MS. */
const SILENT_MS = 2000, RETRY_MS = 6000;
/** Face and arms: shortest time between two looks. In AR nothing depends on the head's exact place. In the room the picture
 *  moves with the head, and late is worse than coarse there, so the face gets every picture its processor can manage. */
const FACE_MS = 12, FACE_AR_MS = 220, ARMS_MS = 45;
/** Hands count as starved when a picture takes longer than SLOW_HANDS_MS and less than ENOUGH_FPS get done, for STARVED_MS
 *  on end. On a busy graphics chip the processor is then often faster (and the other way round on a hot one). Each trial
 *  makes the next one wait three times as long, so this never goes back and forth. */
const SLOW_HANDS_MS = 34, ENOUGH_FPS = 25, STARVED_MS = 2500, TRIAL_GAP_MS = 20000;

export interface TrackerDiagnostics {
  /** what the hand model runs on; face and arms always use the processor */
  delegate: string; cameraFps: number; width: number; height: number;
  /** last inference times in ms */
  handsMs: number; faceMs: number; poseMs: number;
  /** face results per second, and how often the hand model has moved between graphics chip and processor */
  faceFps: number; switches: number;
}
/** A worker and the one picture it may be busy with. */
interface Lane { worker: Worker | null; ready: Promise<void> | null; inFlight: boolean; sentAt: number }

export interface CameraTracker extends Tracker {
  readonly diagnostics: Readonly<TrackerDiagnostics>;
  /** Live: the head as measured, how late the picture follows it, and how much of the effect is shown. For the settings and the log. */
  readonly head: Readonly<HeadReading>;
  /** Live, reused object: how tracking is doing, for World.setLoad. */
  load(): Readonly<TrackingLoad>;
  /** Set to false while nothing uses `frame.arms`: the arm model costs more than hands and face together. Default true. */
  arms: boolean;
  /** Every model result as it arrives, before anything touches it. Do not change the arrays. See replay.ts. */
  onRaw(cb: (m: RawMessage, now: number) => void): () => void;
  dispose(): void;
}

export function createTracker(): CameraTracker {
  const core = new TrackingCore(false);
  core.head.autoCenter = true;
  const listeners = new Set<(s: TrackerStatus) => void>();
  const taps = new Set<(m: RawMessage, now: number) => void>();
  const load: TrackingLoad = { loading: false, resultFps: 0, cameraFps: 0, latencyMs: 0 };
  const diagnostics: TrackerDiagnostics = { delegate: '', cameraFps: 0, width: 0, height: 0, handsMs: 0, faceMs: 0, poseMs: 0, faceFps: 0, switches: 0 };
  let status: TrackerStatus = { kind: 'idle' };
  const handLane: Lane = { worker: null, ready: null, inFlight: false, sentAt: 0 }, bodyLane: Lane = { ...handLane };
  let video: HTMLVideoElement | null = null;
  let stream: MediaStream | null = null;
  let wantedDevice: string | undefined;
  /** Bumped by every start/stop so that anything still awaiting from before gives up. */
  let session = 0;
  let lastForget = 0, fresh = false, freshBody = false, captureTime = 0;
  let fps = 0, resultGap = 0, cameraGap = 0, latency = 0, lastResult = 0, lastReport = 0;
  let lastPicture = 0, pictures = 0, pictureCount = 0, lastUpdate = 0, retried = false, healthySince = 0;
  let arms = true, faceAt = 0, armsAt = 0, faceSeen = 0, faceGap = 0;
  let starvedFor = 0, nextTrial = 0, trialGap = TRIAL_GAP_MS;
  let callback = 0;

  const setStatus = (s: TrackerStatus) => {
    status = s;
    for (const cb of [...listeners]) cb(s);
  };
  const fail = (code: 'no-camera' | 'denied' | 'busy' | 'model' | 'unknown', message: string) => {
    closeCamera();
    core.clear();
    setStatus({ kind: 'error', code, message });
  };

  // ───────── workers ─────────
  function openLane(lane: Lane, models: ModelName[], delegate: 'GPU' | 'CPU', lost: (message: string) => void): Promise<void> {
    if (lane.ready) return lane.ready;
    const w = lane.worker = new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module', name: models.join('+') });
    lane.ready = new Promise<void>((resolve, reject) => {
      const fatal = (message: string) => {
        if (lane.worker !== w) return;
        closeLane(lane);
        reject(new Error(message));
        lost(message);
      };
      w.onerror = (e) => { e.preventDefault(); fatal(`Hand tracking stopped: ${e.message || 'worker failed'}`); };
      w.onmessageerror = () => fatal('Hand tracking stopped: bad message');
      w.onmessage = (e: MessageEvent<FromWorker>) => {
        const m = e.data;
        if (m.type === 'ready') { if (lane === handLane) diagnostics.delegate = m.delegate; resolve(); }
        else if (m.type === 'error') fatal(`Tracking models could not run: ${m.message}`);
        else if (m.type === 'progress') { if (lane === handLane && status.kind === 'loading') setStatus({ kind: 'loading', message: m.message }); }
        else if (m.type === 'chosen') { if (m.delegate !== diagnostics.delegate) { diagnostics.delegate = m.delegate; diagnostics.switches++; } starvedFor = 0; }
        else if (m.type === 'idle') { lane.inFlight = false; if (lane === handLane ? fresh : freshBody) capture(lane); }
        else if (status.kind === 'running') onResult(m);
      };
    });
    const url = (p: string) => new URL(p, document.baseURI).href;
    send(lane, { type: 'init', wasmBase: url('vendor/mediapipe'), modelBase: url('models'), delegate, models });
    return lane.ready;
  }
  const send = (lane: Lane, m: ToWorker, transfer: Transferable[] = []) => lane.worker?.postMessage(m, transfer);
  function closeLane(lane: Lane) {
    lane.worker?.terminate();
    lane.worker = null; lane.ready = null; lane.inFlight = false;
  }
  // What a trial has found out holds for the next start as well.
  const openHands = () => openLane(handLane, ['hands'], diagnostics.delegate === 'CPU' ? 'CPU' : 'GPU', (message) => { if (status.kind === 'running') fail('model', message); });
  /** Hands work without face and arms, so losing those is no reason to stop. */
  const openBody = () => openLane(bodyLane, ['face', 'pose'], 'CPU', (message) => console.warn('Face and arm tracking is off:', message));

  function onResult(m: RawMessage) {
    const now = performance.now();
    // A result of a frame from before a camera change must not reach the new session.
    if (m.ts < sessionStart) return;
    for (const cb of taps) cb(m, now);
    if (m.type === 'hands') {
      core.pushHands(m.hands, m.width, m.height, m.ts, now);
      diagnostics.handsMs = m.ms; diagnostics.width = m.width; diagnostics.height = m.height;
      const gap = lastResult ? now - lastResult : 0;
      if (gap) { resultGap += (Math.min(500, gap) - resultGap) * (resultGap ? 0.08 : 1); fps = 1000 / Math.max(1, resultGap); }
      lastResult = now;
      latency += (now - m.ts - latency) * (latency ? 0.08 : 1);
      watchSpeed(m.ms, m.hands.length > 0, gap, now);
    } else if (m.type === 'face') {
      core.pushFace(m.face, m.width, m.height, m.ts);
      if (faceSeen) { faceGap += (now - faceSeen - faceGap) * (faceGap ? 0.1 : 1); diagnostics.faceFps = 1000 / Math.max(1, faceGap); }
      faceSeen = now;
      diagnostics.faceMs = m.ms;
    } else {
      core.pushPose(m.pose, m.width, m.height, m.ts);
      diagnostics.poseMs = m.ms;
    }
  }
  function watchSpeed(ms: number, hands: boolean, gap: number, now: number) {
    if (!hands) return;
    const slow = ms > SLOW_HANDS_MS && fps < Math.min(ENOUGH_FPS, 0.85 * diagnostics.cameraFps);
    starvedFor = slow ? starvedFor + Math.min(gap, 300) : Math.max(0, starvedFor - gap);
    if (starvedFor < STARVED_MS || now < nextTrial) return;
    nextTrial = now + trialGap; trialGap *= 3; starvedFor = 0;
    core.patientUntil = now + 1500;
    send(handLane, { type: 'trial' });
  }
  let sessionStart = 0;

  // ───────── camera ─────────
  function capture(lane: Lane) {
    if (!video || !lane.worker || video.readyState < 2) return;
    const now = performance.now(), hands = lane === handLane;
    let run: ModelName[] = ['hands'], forget = false;
    if (hands) {
      fresh = false;
      forget = core.strangers && now - lastForget > 700;
      if (forget) lastForget = now;
    } else {
      freshBody = false; run = [];
      if (now - faceAt >= (core.view === 'ar' ? Math.max(FACE_AR_MS, 2 * diagnostics.faceMs) : FACE_MS)) run.push('face');
      if (arms && now - armsAt >= Math.max(ARMS_MS, 2 * (diagnostics.poseMs + diagnostics.faceMs))) run.push('pose');
      if (!run.length) return;
    }
    let frame: VideoFrame;
    try { frame = new VideoFrame(video, { timestamp: Math.round(captureTime * 1000) }); } catch { return; }
    if (run.includes('face')) faceAt = now;
    if (run.includes('pose')) armsAt = now;
    lane.inFlight = true; lane.sentAt = now;
    send(lane, { type: 'frame', frame, ts: captureTime, run, forget }, [frame]);
  }
  function watchFrames(v: HTMLVideoElement) {
    callback = v.requestVideoFrameCallback((now, meta) => {
      if (v !== video) return;
      watchFrames(v);
      // Callbacks come at most once per drawn frame, so count what the camera delivered in between as well.
      const n = Math.max(1, meta.presentedFrames - pictureCount);
      if (pictures++) { cameraGap += ((now - lastPicture) / n - cameraGap) * (cameraGap ? 0.05 : 1); diagnostics.cameraFps = 1000 / Math.max(1, cameraGap); }
      else healthySince = now;
      pictureCount = meta.presentedFrames; lastPicture = now;
      if (retried && now - healthySince > 10000) retried = false;
      // captureTime is missing for some sources and in the future for some drivers.
      const t = meta.captureTime;
      captureTime = Math.max(captureTime + 1, t && t <= now && t > now - 250 ? t : now);
      fresh = freshBody = true;
      // One frame in flight per worker; when it returns, the newest picture goes next and older ones are never queued.
      for (const lane of [handLane, bodyLane]) if (!lane.inFlight || performance.now() - lane.sentAt > STALL_MS) capture(lane);
    });
  }
  /** Some cameras go silent without ending the stream: a privacy key, sleep, another app. */
  function watchCamera(now: number) {
    const paused = now - lastUpdate > 1000;
    lastUpdate = now;
    // After sleep or a long stall of our own the pictures need a moment to come back.
    if (paused) lastPicture = Math.max(lastPicture, now);
    const silent = now - lastPicture;
    if (silent < SILENT_MS) return;
    diagnostics.cameraFps = cameraGap = 0; pictures = 0;
    if (silent < RETRY_MS) return;
    if (retried) return fail('busy', 'The camera stopped sending pictures. Check its privacy shutter or key, and close other apps that use it.');
    void start(wantedDevice);
    retried = true;
  }
  function closeCamera() {
    if (video) { video.cancelVideoFrameCallback(callback); video.pause(); video.srcObject = null; }
    video = null;
    if (stream) for (const t of stream.getVideoTracks()) t.onended = null;
    stopStream(stream);
    stream = null;
    fresh = freshBody = false;
  }

  let lastDevice = '';
  async function start(deviceId?: string) {
    const mine = ++session;
    wantedDevice = deviceId || undefined;
    closeCamera();
    core.clear();
    setStatus({ kind: 'loading', message: 'Starting camera' });
    let opened: MediaStream | null = null;
    try {
      const models = openHands();
      models.catch(() => {});
      openBody().catch(() => {});
      opened = await openCamera(wantedDevice);
      if (mine !== session) return stopStream(opened);
      stream = opened;
      // Another camera looks from another place. It can be another one without anybody asking for it, when one is unplugged.
      const id = opened.getVideoTracks()[0]?.getSettings?.().deviceId ?? '';
      if (id !== lastDevice) { core.head.forgetOrigin(); core.reach.reset(); lastDevice = id; }
      const v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.autoplay = true;
      v.srcObject = stream;
      video = v;
      for (const t of stream.getVideoTracks()) t.onended = () => {
        if (mine === session) fail('no-camera', 'The camera was disconnected.');
      };
      await withTimeout(Promise.all([v.play(), firstPicture(v)]), FIRST_FRAME_TIMEOUT,
        () => new CameraError('busy', 'The camera is on but sends no picture. Close other apps that use it, or check its privacy shutter.'));
      if (mine !== session) return;
      await models;
      if (mine !== session) return;
      fps = resultGap = cameraGap = latency = lastResult = pictures = pictureCount = faceSeen = faceGap = starvedFor = 0;
      diagnostics.cameraFps = diagnostics.faceFps = 0;
      sessionStart = captureTime = lastPicture = lastUpdate = performance.now();
      lastReport = 0;
      setStatus({ kind: 'running', fps: 0, latencyMs: 0 });
      watchFrames(v);
    } catch (e) {
      if (mine !== session) return stopStream(opened);
      if (e instanceof CameraError) fail(e.code, e.message);
      else fail(handLane.ready ? 'unknown' : 'model', String((e as Error)?.message ?? e));
    }
  }

  function stop() {
    session++;
    closeCamera();
    closeLane(handLane); closeLane(bodyLane);
    retried = false;
    core.clear();
    if (status.kind !== 'idle') setStatus({ kind: 'idle' });
  }

  // Plugging a camera in while there is none starts tracking without another click.
  const onDevices = async () => {
    if (status.kind !== 'error' || status.code !== 'no-camera') return;
    const mine = session;
    if ((await listCameras()).length && mine === session) void start(wantedDevice);
  };
  globalThis.navigator?.mediaDevices?.addEventListener?.('devicechange', onDevices);

  return {
    get status() { return status; },
    get frame() { return core.frame; },
    get view() { return core.view; },
    set view(v) { core.view = v; },
    get video() { return video; },
    diagnostics,
    head: core.head.reading,
    load() {
      load.loading = status.kind === 'loading';
      load.resultFps = fps; load.cameraFps = diagnostics.cameraFps; load.latencyMs = latency;
      return load;
    },
    onRaw(cb) { taps.add(cb); return () => { taps.delete(cb); }; },
    start, stop, listCameras,
    update(dt, nowMs) {
      core.update(dt, nowMs);
      if (status.kind === 'running') {
        watchCamera(performance.now());
        if (status.kind !== 'running') return;
        // The average only moves when results arrive; show a standstill as one.
        const waiting = lastResult ? performance.now() - lastResult : 0;
        if (waiting > SILENT_MS / 2) fps = Math.min(fps, 1000 / waiting < 1 ? 0 : 1000 / waiting);
        status.fps = fps; status.latencyMs = latency;
        if (nowMs - lastReport > 1000) { lastReport = nowMs; setStatus({ kind: 'running', fps: Math.round(fps), latencyMs: Math.round(latency) }); }
      }
    },
    get arms() { return arms; },
    set arms(on) { arms = on; },
    recenter() { return core.head.recenter(); },
    configure(s: Settings, screen: ScreenInfo) { core.configure(s, screen); },
    onStatus(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    dispose() {
      stop();
      listeners.clear();
      taps.clear();
      globalThis.navigator?.mediaDevices?.removeEventListener?.('devicechange', onDevices);
    },
  };
}

const firstPicture = (v: HTMLVideoElement) =>
  new Promise<void>((res) => (v.readyState >= 2 ? res() : v.addEventListener('loadeddata', () => res(), { once: true })));

function withTimeout<T>(p: Promise<T>, ms: number, error: () => Error): Promise<T> {
  return new Promise((res, rej) => {
    const id = setTimeout(() => rej(error()), ms);
    p.then((v) => { clearTimeout(id); res(v); }, (e) => { clearTimeout(id); rej(e); });
  });
}
