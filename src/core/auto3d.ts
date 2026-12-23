import type { Settings, SettingsStore } from './types';
import { DEFAULT_SETTINGS } from './settings';

/** Id of the camera a picture really comes from: with nothing chosen, or the chosen one unplugged, it can be any. */
export const openedCamera = (video: HTMLVideoElement | null): string =>
  (video?.srcObject as MediaStream | null)?.getVideoTracks?.()[0]?.getSettings().deviceId ?? '';

/** Usual diagonals, for a screen nobody knows the size of. */
const LAPTOP = 15, MONITOR = 24;

/** Sets the 3D view up without asking: the screen is as big as Windows says, and the effect as strong as through a real window.
 *  Where the user sits, and whether the camera stands on another screen, the head tracker finds out.
 *  `opened`: id of the running camera, '' when none runs. */
export function createAuto3d(settings: SettingsStore, opened: () => string) {
  /** The screen the window is on; inches 0 = Windows does not know; null = nobody has told yet. */
  let on: { inches: number; lid: boolean } | null = null, busy = false;
  const put = (patch: Partial<Settings>) => { busy = true; try { settings.set(patch); } finally { busy = false; } };
  function fit() {
    const s = settings.value, p: Partial<Settings> = {};
    if (!s.auto3d) return;
    // Switched off is a choice.
    if (s.parallax !== 1 && s.parallax !== 0) p.parallax = 1;
    if (on?.inches) { if (s.screenInches !== on.inches || !s.sizeKnown) { p.screenInches = on.inches; p.sizeKnown = true; } }
    // The size of another screen, or of none, is worse than a guess; one that the user has set is not.
    else if (on && (s.sizeKnown || s.screenInches === DEFAULT_SETTINGS.screenInches)) { p.screenInches = on.lid ? LAPTOP : MONITOR; p.sizeKnown = false; }
    if (Object.keys(p).some(k => p[k as keyof Settings] !== s[k as keyof Settings])) put(p);
  }
  settings.subscribe((_s, c) => {
    if (busy) return;
    if (c.screenInches !== undefined && c.sizeKnown === undefined && settings.value.sizeKnown) put({ sizeKnown: false });
    if (c.auto3d !== undefined || c.parallax !== undefined || c.screenInches !== undefined) fit();
    // How wide a camera sees belongs to that camera.
    const id = c.cameraFov !== undefined && c.scaleCamera === undefined ? opened() : '';
    if (id && id !== settings.value.scaleCamera) put({ scaleCamera: id });
  });
  fit();
  return {
    /** The window is on a screen with this diagonal. 0: Windows does not know it. */
    screen(inches: number | undefined, lid: boolean) { if (inches !== undefined) { on = { inches, lid }; fit(); } },
    /** Call it whenever a camera has started. */
    camera() {
      const id = opened(), { scaleCamera, cameraFov, cameraAngles } = settings.value;
      if (!id || id === scaleCamera) return;
      if (!scaleCamera) { put({ scaleCamera: id }); return; }
      const all = { ...cameraAngles }; delete all[scaleCamera];
      if (cameraFov !== DEFAULT_SETTINGS.cameraFov) all[scaleCamera] = cameraFov;
      put({ scaleCamera: id, cameraFov: all[id] ?? DEFAULT_SETTINGS.cameraFov, cameraAngles: all });
    },
  };
}
