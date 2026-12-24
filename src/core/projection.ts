import type { ScreenInfo, Vec3 } from './types';
import { clamp } from './math';
/** Where a user sits by default: 60 cm straight in front of the screen. */
export const NEUTRAL_EYE: Readonly<Vec3> = { x: 0, y: 0, z: 6 };
/** The hologram room is an open box behind the glass, from z = 0 to z = -ROOM_DEPTH. */
export const ROOM_DEPTH = 8;
/** Comfortable hand distance maps here; objects are placed around this depth. */
export const HAND_Z_NEUTRAL = -2.5;
export const HAND_Z_MIN = -8;
export const HAND_Z_MAX = 1.5;

/** Eye position actually used for rendering. The World camera AND the tracker's cursor must both use this. */
export function effectiveEye(eye: Vec3, parallax: number, out: Vec3 = { x: 0, y: 0, z: 0 }): Vec3 {
  const k = Math.min(1, parallax); // more than 1 exaggerates movements only, which the tracker does: it knows where the user sits
  out.x = clamp(eye.x * k, -8, 8);
  out.y = clamp(eye.y * k, -6, 6);
  out.z = clamp(NEUTRAL_EYE.z + (eye.z - NEUTRAL_EYE.z) * k, 2.8, 18); // as far as a face is measured
  return out;
}
/** World point -> normalised screen position (0..1, origin top-left), seen from `eye`. */
export function projectToScreen(p: Vec3, eye: Vec3, s: ScreenInfo): { x: number; y: number } {
  const k = eye.z / Math.max(0.05, eye.z - p.z);
  return { x: 0.5 + (eye.x + (p.x - eye.x) * k) / s.width, y: 0.5 - (eye.y + (p.y - eye.y) * k) / s.height };
}
/** Place a point at depth z so that, from the NEUTRAL eye, it covers screen-plane point (sx, sy) in world units. */
export function unprojectNeutral(sx: number, sy: number, z: number, out: Vec3 = { x: 0, y: 0, z: 0 }): Vec3 {
  const k = (NEUTRAL_EYE.z - z) / NEUTRAL_EYE.z;
  out.x = sx * k; out.y = sy * k; out.z = z;
  return out;
}
/** The same, seen from another place. */
export function unprojectFrom(eye: Readonly<Vec3>, sx: number, sy: number, z: number, out: Vec3): Vec3 {
  const k = (eye.z - z) / eye.z;
  out.x = eye.x + (sx - eye.x) * k; out.y = eye.y + (sy - eye.y) * k; out.z = z;
  return out;
}
/** Size in world units (on z = 0) of a camera picture that covers the whole screen without distortion, enlarged by s.zoom. */
export function coverSize(videoW: number, videoH: number, s: ScreenInfo): { width: number; height: number } {
  const k = Math.max(s.width / videoW, s.height / videoH) * (s.zoom ?? 1);
  return { width: videoW * k, height: videoH * k };
}
/** Raw (un-mirrored) image position 0..1, origin top-left -> screen-plane world units in the mirrored AR picture. */
export function imageToScreen(u: number, v: number, cover: { width: number; height: number }): { x: number; y: number } {
  return { x: (0.5 - u) * cover.width, y: (0.5 - v) * cover.height };
}
