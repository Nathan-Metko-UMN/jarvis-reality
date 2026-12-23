/**
 * Settings.cameraMirrored: the camera or its driver already flips the picture. The models then report a mirrored user, with
 * hands under the wrong name. Turn the results back once, where they enter, and nothing behind has to know. The arrays that
 * came in stay as they are, because the raw tap has handed them out.
 */
import { FACE_POINTS, POSE_POINTS, type RawFace, type RawHand, type RawPose } from './protocol';

/** x -> 1 - x for pictures, x -> -x for metres; `from[i]` says which point becomes point i. */
function flip(src: Float32Array, stride: number, picture: boolean, from?: readonly number[]): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i * stride < src.length; i++) {
    const k = (from ? from[i] : i) * stride;
    out[i * stride] = picture ? 1 - src[k] : -src[k];
    for (let j = 1; j < stride; j++) out[i * stride + j] = src[k + j];
  }
  return out;
}
const at = (p: number) => (FACE_POINTS as readonly number[]).indexOf(p);
/** The same place on the other side of the face; the rims of the irises run right, top, left, bottom of the picture. */
const FACE_FROM = [263, 362, 133, 33, 473, 476, 475, 474, 477, 468, 471, 470, 469, 472].map(at);
const POSE_FROM = POSE_POINTS.map((_, i) => i ^ 1);

export const unmirrorHand = (h: RawHand): RawHand =>
  ({ ...h, label: h.label === 'left' ? 'right' : 'left', image: flip(h.image, 3, true), world: flip(h.world, 3, false) });

export function unmirrorFace(f: RawFace): RawFace {
  // S M S with S = diag(-1, 1, 1): the canonical face is symmetrical, so its mirror image is a turned face again.
  const matrix = Float32Array.from(f.matrix);
  for (const i of [1, 2, 4, 8, 12]) matrix[i] = -matrix[i];
  return { ...f, image: flip(f.image, 2, true, FACE_FROM), matrix, blinkLeft: f.blinkRight, blinkRight: f.blinkLeft };
}
export const unmirrorPose = (p: RawPose): RawPose => ({ image: flip(p.image, 3, true, POSE_FROM), world: flip(p.world, 3, false, POSE_FROM) });
