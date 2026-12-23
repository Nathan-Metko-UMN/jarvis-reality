import type { Settings, SettingsStore } from './types';
import { DEFAULT_SETTINGS } from './settings';

/** Id of the camera a picture really comes from: with nothing chosen, or the chosen one unplugged, it can be any. */
export const openedCamera = (video: HTMLVideoElement | null): string =>
  (video?.srcObject as MediaStream | null)?.getVideoTracks?.()[0]?.getSettings().deviceId ?? '';

/** The real scale holds for the camera it was measured with. Notes which one that is, and unlocks when another one runs.
 *  `opened`: id of the running camera, '' when none runs. Call the result whenever a camera has started. */
export function guardScale(settings: SettingsStore, opened: () => string, say: (text: string) => void): () => void {
  settings.subscribe((s, c) => {
    if (c.scaleLocked === undefined || c.scaleCamera !== undefined) return;
    const scaleCamera = s.scaleLocked ? opened() || s.scaleCamera : '';
    if (scaleCamera !== s.scaleCamera) settings.set({ scaleCamera });
  });
  return () => {
    const { scaleLocked, scaleCamera } = settings.value as Settings, id = opened();
    if (!scaleLocked || !id || id === scaleCamera) return;
    if (!scaleCamera) { settings.set({ scaleCamera: id }); return; }
    settings.set({ scaleLocked: false, scaleCamera: '', cameraFov: DEFAULT_SETTINGS.cameraFov });
    say('Another camera sees distances differently, so the real scale is unlocked. Press C to set it up again.');
  };
}
