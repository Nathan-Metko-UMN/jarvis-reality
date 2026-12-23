/** Ready-made sets of strings, hung around the face and not across it. Their ends stay clear of the columns the UI has at both
 *  sides, and of the zone beside them where a pinch still goes to a button. */
import type { ScaleName } from '../core/types';
import { SCALES, snapMidi } from '../core/scales';
import { HAND_Z_NEUTRAL } from '../core/projection';
import { lengthMidi } from './mapping';
import type { Hung } from './instruments/strings';

export const REST_Z = HAND_Z_NEUTRAL;
export const TUNINGS: readonly string[] = ['Empty', 'Five strings', 'Minor pentatonic', 'Open E', 'Harp', 'Bass + lead'];

/** window shape the angles are drawn for; other shapes only tilt them a little */
const ASPECT = 16 / 9;
/** note, length (fraction of the window width), centre (stage -1..1), slope in degrees */
type Spec = readonly [midi: number, length: number, x: number, y: number, angle: number];
function hang([midi, length, x, y, angle]: Spec, chromatic = false): Hung {
  const t = (angle * Math.PI) / 180, dx = length * Math.cos(t), dy = length * Math.sin(t) * ASPECT;
  return { ax: x - dx, ay: y - dy, az: REST_Z, bx: x + dx, by: y + dy, bz: REST_Z, offset: midi - lengthMidi(length), chromatic };
}

export function layout(i: number, key: number, scale: ScaleName): Hung[] {
  const root = 40 + ((key - 4 + 12) % 12); // the key note between E2 and D#3
  const at = (semi: number) => snapMidi(root + semi, key, scale);
  if (i === 1) return [ // a wide chord that cannot go wrong: root and fifth on the left, a triad on the right
    hang([at(0), 0.235, -0.475, 0.06, 8]), hang([at(7), 0.215, -0.475, 0.32, 8]),
    hang([at(12), 0.235, 0.485, 0.02, -8]), hang([at(15), 0.21, 0.485, 0.26, -8]), hang([at(19), 0.18, 0.485, 0.5, -8]),
  ];
  if (i === 2) return Array.from({ length: 8 }, (_, k) => { // low half left, high half right, both rising upwards
    const row = k % 4, right = k > 3;
    return hang([root + 12 + [0, 3, 5, 7, 10][k % 5] + 12 * Math.floor(k / 5), 0.235 - 0.02 * row, right ? 0.485 : -0.475, -0.06 + row * 0.2, right ? -6 : 6], true);
  });
  if (i === 3) return [40, 47, 52, 56, 59, 64].map((midi, k) => hang([midi, 0.24 - 0.013 * k, 0.485 + 0.004 * k, -0.2 + 0.16 * k, -5], true));
  if (i === 4) { // eight upright strings, long to short, four on each side of the face
    const steps = SCALES[scale === 'chromatic' ? 'minorPentatonic' : scale], x = [-0.7, -0.59, -0.48, -0.37, 0.37, 0.48, 0.59, 0.7];
    return x.map((cx, k) => hang([at(12 + steps[k % steps.length] + 12 * Math.floor(k / steps.length)), 0.33 - 0.021 * k, cx, 0.62 - (0.33 - 0.021 * k) * ASPECT, -90]));
  }
  if (i === 5) return [
    hang([at(0), 0.56, 0, -0.5, 0]), hang([at(7), 0.46, 0, -0.32, 0]),
    ...[12, 15, 17, 19, 24].map((semi, k) => hang([at(semi), 0.22 - 0.014 * k, 0.485, 0.17 * k, -6])),
  ];
  return [];
}
