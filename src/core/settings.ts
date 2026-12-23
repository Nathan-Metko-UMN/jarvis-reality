import { clamp } from './math';
import type { Settings, SettingsStore, ScreenInfo } from './types';
export const DEFAULT_SETTINGS: Settings = {
  cameraId: '', screenInches: 15, cameraFov: 70, parallax: 1, smoothing: 0.45, reach: 1,
  bloom: 0.35, quality: 'auto', cameraMirrored: false, headFlip: false, auto3d: true, sizeKnown: false, scaleCamera: '', cameraAngles: {}, centred: false, eyes: 'both', swipes: true, showCamera: true, masterVolume: 0.8, bpm: 100, key: 9,
  scale: 'minorPentatonic', pitchSnap: 0.7, armFx: true, seenIntro: false,
  arMusic: true, arWorkspace: false, cameraDim: 0.45, effects: 0.35, micId: '',
};
const KEY = 'jarvis-reality.settings.v1';
export function createSettings(storage: Pick<Storage, 'getItem' | 'setItem'> | null = globalThis.localStorage ?? null): SettingsStore {
  let value: Settings = { ...DEFAULT_SETTINGS };
  try {
    const saved = JSON.parse(storage?.getItem(KEY) ?? '{}');
    // Files from the first two previews hold every default of their time; those are not the user's choices.
    if (!('cameraMirrored' in saved)) { delete saved.quality; if (!('effects' in saved)) delete saved.bloom; }
    // Up to preview 5 the 3D view had to be set up by hand; now the app does. An effect that was switched off stays off.
    if (!('auto3d' in saved)) { if (saved.parallax !== 0) delete saved.parallax; delete saved.headFlip; }
    const angles = saved.cameraAngles; if (!angles || Array.isArray(angles) || Object.values(angles).some(v => typeof v !== 'number')) delete saved.cameraAngles;
    for (const k of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[])
      if (typeof saved[k] === typeof DEFAULT_SETTINGS[k]) (value as any)[k] = saved[k];
  } catch { /* corrupt settings: use defaults */ }
  const subs = new Set<(s: Readonly<Settings>, c: Partial<Settings>) => void>();
  return {
    get value() { return value; },
    set(patch) {
      value = { ...value, ...patch };
      try { storage?.setItem(KEY, JSON.stringify(value)); } catch { /* private mode */ }
      for (const s of subs) s(value, patch);
    },
    subscribe(cb) { subs.add(cb); return () => subs.delete(cb); },
  };
}
/** How far the lens sits above the visible picture, units of 10 cm. */
export const LENS = 0.06;
/** Window size in world units, from the display diagonal and how much of the display the window covers. `at`: where on the
 *  display the picture begins, in the same pixels; lid: it is the screen of a laptop, with the camera in its frame. */
export function screenInfo(inches: number, pxW: number, pxH: number, dispW: number, dispH: number, at: { left: number; top: number; lid?: boolean; elsewhere?: boolean } = { left: 0, top: 0 }): ScreenInfo {
  const unitsPerPx = (inches * 0.254) / Math.hypot(dispW || pxW, dispH || pxH);
  // A window inside the display; one that covers it has no place to be wrong about.
  const left = pxW >= dispW - 2 ? 0 : clamp(at.left, 0, dispW - pxW), top = pxH >= dispH - 2 ? 0 : clamp(at.top, 0, dispH - pxH);
  return { width: pxW * unitsPerPx, height: pxH * unitsPerPx, pxWidth: pxW, pxHeight: pxH, lid: at.lid, elsewhere: at.elsewhere, display: (dispH || pxH) * unitsPerPx, displayWidth: (dispW || pxW) * unitsPerPx,
    cameraX: ((dispW || pxW) / 2 - left - pxW / 2) * unitsPerPx, cameraY: (pxH / 2 + top) * unitsPerPx + LENS };
}
