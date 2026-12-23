import * as THREE from 'three';
import { COMMON, HOLO_BLEND, STROKE, type Uniforms } from './shared';

// ───────────── shell: floor, ceiling, walls. Unit coordinates, sized to the screen in the vertex shader. ─────────────

function shellGeometry(): THREE.BufferGeometry {
  // face id: 0 floor, 1 ceiling, 2 left, 3 right, 4 back. (x, y) = ±1 of the half extents, z = depth 0..1
  const quads: number[][][] = [
    [[-1, -1, 0], [1, -1, 0], [1, -1, 1], [-1, -1, 1]],
    [[-1, 1, 0], [-1, 1, 1], [1, 1, 1], [1, 1, 0]],
    [[-1, -1, 0], [-1, -1, 1], [-1, 1, 1], [-1, 1, 0]],
    [[1, -1, 0], [1, 1, 0], [1, 1, 1], [1, -1, 1]],
    [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]],
  ];
  const pos: number[] = [], face: number[] = [], index: number[] = [];
  quads.forEach((q, f) => {
    const b = pos.length / 3;
    for (const v of q) { pos.push(...v); face.push(f); }
    index.push(b, b + 1, b + 2, b, b + 2, b + 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aFace', new THREE.Float32BufferAttribute(face, 1));
  g.setIndex(index);
  return g;
}

const SHELL_VERT = /* glsl */`
${COMMON}
attribute float aFace;
varying vec3 vP; varying float vFace;
void main() {
  vP = vec3(position.xy * uHalf, -position.z * DEPTH);
  vFace = aFace;
  gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.);
}`;

const SHELL_FRAG = /* glsl */`
${COMMON}${STROKE}
uniform vec4 uMark[2];
varying vec3 vP; varying float vFace;
/** repeating line at every integer of x; fades to its average once cells get smaller than ~3 px */
float gridLine(float x, float w) {
  float f = fwidth(x) + 1e-6;
  return strokeF(abs(fract(x - .5) - .5), w, f) * (1. - smoothstep(.2, .55, f));
}
void main() {
  bool isFloor = vFace < .5, side = vFace > 1.5 && vFace < 3.5, back = vFace > 3.5;
  float d = -vP.z, fog = exp(-d * .17), haze = 1. - exp(-d * .1);
  vec2 cells = max(vec2(2.), floor(2. * uHalf / .42 + .5)), size = 2. * uHalf / cells;
  vec2 across = (vP.xy + uHalf) / size;
  float lit = 1. + .9 * uBreath;

  // near black, a breath of blue toward the far end
  vec3 col = mix(vec3(.0016, .0040, .0075), vec3(.0030, .0105, .0190), haze) * lit;
  float lines, rib = 0.;
  if (back) lines = max(gridLine(across.x, .005), gridLine(across.y, .005));
  else {
    lines = max(gridLine(side ? across.y : across.x, .005), gridLine(d / .4, .005));
    rib = gridLine(d / 2., .0022);
  }
  col += CYAN * (lines * .065 + rib * .13) * fog * lit;

  // the edges of the box carry most of the depth
  vec2 e = uHalf - abs(vP.xy);
  float seam = back ? min(e.x, e.y) : side ? e.y : e.x;
  col += CYAN * strokeF(seam, .0035, fwidth(seam)) * (back ? 1.4 : 1.) * .25 * fog * lit;

  float behind = d - uWaveD;
  col += CYAN * uWave * step(0., behind) * exp(-behind * 1.4) * (lines * .8 + rib * 1.4 + .02) * mix(fog, 1., .4);

  if (isFloor) {
    float R = length(vP.xz + vec2(0., 2.6)), s = min(uHalf.x * .5, .95), f = fwidth(R);
    col += CYAN * (strokeF(abs(R - s), .004, f) * .30 + exp(-R * R / (s * s) * 1.8) * .010) * lit;
    for (int i = 0; i < 2; i++) {                 // where each hand is, straight below it
      vec4 m = uMark[i];
      float r = length(vP.xz - m.xy), g = fwidth(r);
      col *= 1. - .6 * m.z * exp(-r * r * 60.);
      col += CYAN * m.z * (strokeF(abs(r - .09 - .05 * m.w), .004, g) * .55 + strokeF(r, .012, g) * .8);
    }
  }
  gl_FragColor = vec4(col, 1.);
}`;

// ───────────── dust: a few slow specks, for depth between the walls ─────────────

const DUST_VERT = /* glsl */`
${COMMON}
attribute vec4 aSeed;
varying float vI;
void main() {
  // drifts toward the viewer, never past the glass
  float z = -mod(aSeed.z * DEPTH - uTime * (.03 + .05 * aSeed.w), DEPTH);
  vec4 mv = viewMatrix * vec4((aSeed.xy * 2. - 1.) * uHalf, z, 1.);
  gl_Position = projectionMatrix * mv;
  float px = (.006 + .008 * aSeed.w) * uPx * uEye.z / -mv.z;
  gl_PointSize = clamp(px, 1.5, 12. * uDpr);
  vI = smoothstep(0., 1.2, -z) * smoothstep(DEPTH, DEPTH - 1.5, -z) * (.22 + .3 * uBreath) * min(1., px * px / 2.25) * uRoom;
}`;
const DUST_FRAG = /* glsl */`
varying float vI;
void main() {
  float r = length(gl_PointCoord - .5) * 2.;
  gl_FragColor = vec4(vec3(.45, .85, 1.) * max(0., exp(-r * r * 4.) * (1. - r * r)) * vI, 0.);
}`;

export const MAX_DUST = 90;

/** The hologram room: a quiet box of lines whose only job is to make depth readable. */
export class Room {
  readonly group = new THREE.Group();
  private readonly dust: THREE.Points;
  private readonly owned: { dispose(): void }[] = [];

  constructor(u: Uniforms) {
    this.group.name = 'room';
    const add = <T extends THREE.Mesh | THREE.Points>(o: T, order: number): T => {
      o.frustumCulled = false; // vertices are placed by the shader
      o.renderOrder = order;
      o.matrixAutoUpdate = false;
      o.raycast = () => {};
      this.owned.push(o.geometry, o.material as THREE.Material);
      this.group.add(o);
      return o;
    };
    // The shell never writes or tests depth: it is a backdrop. A hand or model pushed "through" a wall stays visible.
    add(new THREE.Mesh(shellGeometry(), new THREE.ShaderMaterial({
      uniforms: u, depthTest: false, depthWrite: false, side: THREE.DoubleSide, vertexShader: SHELL_VERT, fragmentShader: SHELL_FRAG,
    })), -1000);

    const seeds = new Float32Array(MAX_DUST * 4);
    // Golden-ratio style low-discrepancy sequence: even cover, no clumps, any prefix is also evenly spread.
    const G = [0.8191725134, 0.6710436067, 0.5497004779, 0.7548776662];
    for (let i = 0; i < MAX_DUST; i++) for (let k = 0; k < 4; k++) seeds[i * 4 + k] = (0.5 + (i + 1) * G[k]) % 1;
    const dust = new THREE.BufferGeometry();
    dust.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_DUST * 3), 3));
    dust.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    this.dust = add(new THREE.Points(dust, new THREE.ShaderMaterial({
      ...HOLO_BLEND, uniforms: u, vertexShader: DUST_VERT, fragmentShader: DUST_FRAG,
    })), 500);
  }

  setDust(count: number): void { this.dust.geometry.setDrawRange(0, Math.min(count, MAX_DUST)); }

  dispose(): void { for (const o of this.owned) o.dispose(); }
}
