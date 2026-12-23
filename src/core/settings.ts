import type { Settings, SettingsStore, ScreenInfo } from './types';
export const DEFAULT_SETTINGS: Settings = {
  cameraId: '', screenInches: 15, cameraFov: 70, parallax: 1, smoothing: 0.45, reach: 1,
  bloom: 0.35, quality: 'auto', cameraMirrored: false, headFlip: false, scaleLocked: false, scaleCamera: '', swipes: true, showCamera: true, masterVolume: 0.8, bpm: 100, key: 9,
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
/** Window size in world units, from the display diagonal and how much of the display the window covers. */
export function screenInfo(inches: number, pxW: number, pxH: number, dispW: number, dispH: number): ScreenInfo {
  const unitsPerPx = (inches * 0.254) / Math.hypot(dispW || pxW, dispH || pxH);
  return { width: pxW * unitsPerPx, height: pxH * unitsPerPx, pxWidth: pxW, pxHeight: pxH };
}
