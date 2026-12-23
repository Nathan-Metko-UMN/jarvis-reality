/** Raw model output and the worker message protocol. Raw data is always in the UN-mirrored camera image. */
import type { Side } from '../core/types';

export interface RawHand {
  /** 21 x (x, y, z), normalised image coordinates */
  image: Float32Array;
  /** 21 x (x, y, z), metres, camera axes (x right, y down, z away from the camera) */
  world: Float32Array;
  /** the user's anatomical hand according to the model */
  label: Side;
  score: number;
}
export interface RawFace {
  /** normalised (x, y) of FACE_POINTS, in that order */
  image: Float32Array;
  /** column-major 4x4, canonical face (cm) -> camera (OpenGL axes, 63 deg vertical FOV) */
  matrix: Float32Array;
  jawOpen: number; smile: number; browRaise: number; blinkLeft: number; blinkRight: number;
}
export interface RawPose {
  /** (x, y, visibility) of POSE_POINTS, normalised image */
  image: Float32Array;
  /** (x, y, z) metres, camera axes */
  world: Float32Array;
}
/** Two eye corners per eye, then centre + 4 rim points of each iris. */
export const FACE_POINTS = [33, 133, 362, 263, 468, 469, 470, 471, 472, 473, 474, 475, 476, 477] as const;
/** left shoulder, right shoulder, left elbow, right elbow, left wrist, right wrist (anatomical) */
export const POSE_POINTS = [11, 12, 13, 14, 15, 16] as const;

export type Delegate = 'GPU' | 'CPU';
export type ToWorker =
  | { type: 'init'; wasmBase: string; modelBase: string; delegate: Delegate }
  /** forget: drop the hands being followed and look for new ones in this frame */
  | { type: 'frame'; frame: VideoFrame | ImageBitmap; ts: number; forget?: boolean };
export type FromWorker =
  | { type: 'progress'; message: string }
  | { type: 'ready'; delegate: Delegate }
  | { type: 'hands'; ts: number; hands: RawHand[]; width: number; height: number; ms: number }
  | { type: 'face'; ts: number; face: RawFace | null; width: number; height: number; ms: number }
  | { type: 'pose'; ts: number; pose: RawPose | null; width: number; height: number; ms: number }
  /** the worker can take the next frame */
  | { type: 'idle'; ts: number }
  | { type: 'error'; message: string };
