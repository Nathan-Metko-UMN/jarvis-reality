import type { Tracker } from '../core/types';
import type { Flat, LogHeader } from './format';

/** What electron/main.cjs tells about the machine (event 'jarvis:host'). */
export interface HostInfo { /** the window is on the screen of a laptop */ lid?: boolean; /** its diagonal, 0 = Windows does not know */ inches?: number; hz?: number; ratio?: number; processor?: string; memoryGB?: number; battery?: boolean; windows?: string; electron?: string; lastExit?: string }
export const host: HostInfo = {};
globalThis.addEventListener?.('jarvis:host', e => { Object.assign(host, (e as CustomEvent<HostInfo>).detail); });

let graphics = '';
export function describeMachine(gl: WebGL2RenderingContext | WebGLRenderingContext, tracker: Tracker, diagnostics: Readonly<{ delegate: string; cameraFps: number; width: number; height: number; tilt: number; aside: boolean }>): LogHeader {
  if (!graphics) { const x = gl.getExtension('WEBGL_debug_renderer_info'); graphics = String(gl.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? ''); }
  const { lid, inches, hz, ratio, processor, memoryGB, battery, windows, electron, lastExit } = host, k = devicePixelRatio;
  const app: Flat = { electron: electron ?? '' }, computer: Flat = { graphics, cores: navigator.hardwareConcurrency, memoryGB: memoryGB ?? (navigator as any).deviceMemory ?? 0 };
  if (lastExit) app.lastExit = lastExit;
  if (processor) computer.processor = processor;
  if (windows) computer.windows = windows;
  if (battery !== undefined) computer.battery = battery;
  return {
    app, computer,
    screen: { display: `${Math.round(screen.width * k)}x${Math.round(screen.height * k)}`, ratio: ratio ?? k, hz: hz ?? 0, laptop: lid ?? false, inches: inches ?? 0, window: `${innerWidth}x${innerHeight}`, fullscreen: !!document.fullscreenElement },
    camera: { width: diagnostics.width, height: diagnostics.height, fps: Math.round(diagnostics.cameraFps * 10) / 10, delegate: diagnostics.delegate, tilt: diagnostics.tilt, aside: diagnostics.aside, status: tracker.status.kind, format: pictureFormat(tracker.video) },
  };
}
let format = '', formatOf: HTMLVideoElement | null = null;
/** Pixel format after the browser's decoder, e.g. NV12 or I420. It tells whether pictures arrive on the graphics chip. */
function pictureFormat(v: HTMLVideoElement | null): string {
  if (!v || v.readyState < 2) return format;
  if (v !== formatOf) try { const f = new VideoFrame(v); format = f.format ?? 'opaque'; formatOf = v; f.close(); } catch { /* not ready yet */ }
  return format;
}
