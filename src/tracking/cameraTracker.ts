import type { ScreenInfo, Settings, Tracker, TrackerStatus } from '../core/types';
import { CameraError, listCameras, openCamera, stopStream } from './camera';
import { TrackingCore } from './core';
import type { FromWorker, ToWorker } from './protocol';

/** Give up on a camera that opens but never delivers a picture. */
const FIRST_FRAME_TIMEOUT = 8000;
/** The worker answers within milliseconds; if it is silent this long a frame was lost, so send another. */
const STALL_MS = 3000;

export interface TrackerDiagnostics {
  delegate: string; cameraFps: number; width: number; height: number;
  /** last inference times in ms */
  handsMs: number; faceMs: number; poseMs: number;
}

export function createTracker(): Tracker & { readonly diagnostics: Readonly<TrackerDiagnostics>; dispose(): void } {
  const core = new TrackingCore(false);
  core.head.autoCenter = true;
  const listeners = new Set<(s: TrackerStatus) => void>();
  const diagnostics: TrackerDiagnostics = { delegate: '', cameraFps: 0, width: 0, height: 0, handsMs: 0, faceMs: 0, poseMs: 0 };
  let status: TrackerStatus = { kind: 'idle' };
  let worker: Worker | null = null;
  let workerReady: Promise<void> | null = null;
  let video: HTMLVideoElement | null = null;
  let stream: MediaStream | null = null;
  let wantedDevice: string | undefined;
  /** Bumped by every start/stop so that anything still awaiting from before gives up. */
  let session = 0;
  let inFlight = false, sentAt = 0, lastForget = 0, fresh = false, captureTime = 0;
  let fps = 0, resultGap = 0, cameraGap = 0, latency = 0, lastResult = 0, lastPresented = 0, lastReport = 0;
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

  // ───────── worker ─────────
  function ensureWorker(): Promise<void> {
    if (workerReady) return workerReady;
    const w = new Worker(new URL('./vision.worker.ts', import.meta.url), { type: 'module', name: 'vision' });
    worker = w;
    workerReady = new Promise<void>((resolve, reject) => {
      const lost = (message: string) => {
        if (worker !== w) return;
        closeWorker();
        reject(new Error(message));
        if (status.kind === 'running') fail('model', message);
      };
      w.onerror = (e) => { e.preventDefault(); lost(`Hand tracking stopped: ${e.message || 'worker failed'}`); };
      w.onmessageerror = () => lost('Hand tracking stopped: bad message');
      w.onmessage = (e: MessageEvent<FromWorker>) => {
        const m = e.data;
        if (m.type === 'ready') { diagnostics.delegate = m.delegate; resolve(); }
        else if (m.type === 'error') lost(`Tracking models could not run: ${m.message}`);
        else if (m.type === 'progress') { if (status.kind === 'loading') setStatus({ kind: 'loading', message: m.message }); }
        else if (status.kind === 'running' || m.type === 'idle') onResult(m);
      };
    });
    const url = (p: string) => new URL(p, document.baseURI).href;
    send({ type: 'init', wasmBase: url('vendor/mediapipe'), modelBase: url('models'), delegate: 'GPU' });
    return workerReady;
  }
  const send = (m: ToWorker, transfer: Transferable[] = []) => worker?.postMessage(m, transfer);
  function closeWorker() {
    worker?.terminate();
    worker = null; workerReady = null; inFlight = false;
  }

  function onResult(m: Exclude<FromWorker, { type: 'progress' | 'ready' | 'error' }>) {
    const now = performance.now();
    // A result of a frame from before a camera change must not reach the new session.
    const stale = m.ts < sessionStart;
    if (m.type === 'idle') { inFlight = false; if (fresh) capture(); return; }
    if (stale) return;
    if (m.type === 'hands') {
      core.pushHands(m.hands, m.width, m.height, m.ts, now);
      diagnostics.handsMs = m.ms; diagnostics.width = m.width; diagnostics.height = m.height;
      if (lastResult) { resultGap += (now - lastResult - resultGap) * (resultGap ? 0.08 : 1); fps = 1000 / Math.max(1, resultGap); }
      lastResult = now;
      latency += (now - m.ts - latency) * (latency ? 0.08 : 1);
    } else if (m.type === 'face') {
      core.pushFace(m.face, m.width, m.height, m.ts);
      diagnostics.faceMs = m.ms;
    } else {
      core.pushPose(m.pose, m.width, m.height, m.ts);
      diagnostics.poseMs = m.ms;
    }
  }
  let sessionStart = 0;

  // ───────── camera ─────────
  function capture() {
    if (!video || !worker || video.readyState < 2) return;
    fresh = false;
    let frame: VideoFrame;
    try { frame = new VideoFrame(video, { timestamp: Math.round(captureTime * 1000) }); } catch { return; }
    inFlight = true; sentAt = performance.now();
    const forget = core.strangers && sentAt - lastForget > 700;
    if (forget) lastForget = sentAt;
    send({ type: 'frame', frame, ts: captureTime, forget }, [frame]);
  }
  function watchFrames(v: HTMLVideoElement) {
    callback = v.requestVideoFrameCallback((now, meta) => {
      if (v !== video) return;
      watchFrames(v);
      if (lastPresented) { cameraGap += (now - lastPresented - cameraGap) * (cameraGap ? 0.05 : 1); diagnostics.cameraFps = 1000 / Math.max(1, cameraGap); }
      lastPresented = now;
      // captureTime is missing for some sources and in the future for some drivers.
      const t = meta.captureTime;
      captureTime = Math.max(captureTime + 1, t && t <= now && t > now - 250 ? t : now);
      fresh = true;
      // One frame in flight; when it returns, the newest picture goes next and older ones are never queued.
      if (!inFlight || performance.now() - sentAt > STALL_MS) capture();
    });
  }
  function closeCamera() {
    if (video) { video.cancelVideoFrameCallback(callback); video.pause(); video.srcObject = null; }
    video = null;
    if (stream) for (const t of stream.getVideoTracks()) t.onended = null;
    stopStream(stream);
    stream = null;
    fresh = false;
  }

  async function start(deviceId?: string) {
    const mine = ++session;
    if ((deviceId || undefined) !== wantedDevice) core.head.forgetOrigin();
    wantedDevice = deviceId || undefined;
    closeCamera();
    core.clear();
    setStatus({ kind: 'loading', message: 'Starting camera' });
    let opened: MediaStream | null = null;
    try {
      const models = ensureWorker();
      models.catch(() => {});
      opened = await openCamera(wantedDevice);
      if (mine !== session) return stopStream(opened);
      stream = opened;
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
      fps = resultGap = cameraGap = latency = lastResult = lastPresented = 0;
      sessionStart = captureTime = performance.now();
      lastReport = 0;
      setStatus({ kind: 'running', fps: 0, latencyMs: 0 });
      watchFrames(v);
    } catch (e) {
      if (mine !== session) return stopStream(opened);
      if (e instanceof CameraError) fail(e.code, e.message);
      else fail(workerReady ? 'unknown' : 'model', String((e as Error)?.message ?? e));
    }
  }

  function stop() {
    session++;
    closeCamera();
    closeWorker();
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
    start, stop, listCameras,
    update(dt, nowMs) {
      core.update(dt, nowMs);
      if (status.kind === 'running') {
        status.fps = fps; status.latencyMs = latency;
        if (nowMs - lastReport > 1000) { lastReport = nowMs; setStatus({ kind: 'running', fps: Math.round(fps), latencyMs: Math.round(latency) }); }
      }
    },
    recenter() { core.head.recenter(); },
    configure(s: Settings, screen: ScreenInfo) { core.configure(s, screen); },
    onStatus(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    dispose() {
      stop();
      listeners.clear();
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
