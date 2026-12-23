import * as THREE from 'three';
import { COMMON, HOLO_BLEND, SHADES, STROKE, type Uniforms } from './shared';

// ───────────── shell: floor, ceiling, walls. Unit coordinates, sized to the screen in the vertex shader. ─────────────

/** It fills the screen in every frame, so whatever changes slowly along the depth is worked out per vertex, in this many slices. */
const SLICES = 24;

function shellGeometry(): THREE.BufferGeometry {
  // face id: 0 floor, 1 ceiling, 2 left, 3 right, 4 back. (x, y) = ±1 of the half extents, z = depth 0..1
  const pos: number[] = [], face: number[] = [], index: number[] = [];
  const quad = (f: number, ...corners: number[][]) => {
    const b = pos.length / 3;
    for (const v of corners) { pos.push(...v); face.push(f); }
    index.push(b, b + 1, b + 2, b, b + 2, b + 3);
  };
  for (let i = 0; i < SLICES; i++) {
    const n = (i / SLICES) ** 2, m = ((i + 1) / SLICES) ** 2; // finer near the glass, where a slice covers more of the screen
    quad(0, [-1, -1, n], [1, -1, n], [1, -1, m], [-1, -1, m]);
    quad(1, [-1, 1, n], [-1, 1, m], [1, 1, m], [1, 1, n]);
    quad(2, [-1, -1, n], [-1, -1, m], [-1, 1, m], [-1, 1, n]);
    quad(3, [1, -1, n], [1, 1, n], [1, 1, m], [1, -1, m]);
  }
  quad(4, [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aFace', new THREE.Float32BufferAttribute(face, 1));
  g.setIndex(index);
  return g;
}

const SHELL_VERT = /* glsl */`
${COMMON}
attribute float aFace;
varying vec3 vP, vG, vBase; varying vec4 vE; varying vec2 vI; varying float vFloor;
void main() {
  bool side = aFace > 1.5 && aFace < 3.5, back = aFace > 3.5;
  vec3 p = vec3(position.xy * uHalf, -position.z * DEPTH);
  float d = -p.z, fog = exp(-d * .17), haze = 1. - exp(-d * .1), lit = 1. + .9 * uBreath;
  vec2 cells = max(vec2(2.), floor(2. * uHalf / .5 + .5)), across = (p.xy + uHalf) / (2. * uHalf) * cells;
  vP = p;
  // grid coordinates: a line at every integer. z = the heavier ribs, one every 2 units of depth
  vG = back ? vec3(across, .5) : vec3(side ? across.y : across.x, d / .5, d / 2.);
  // distance to the edges of the face = zw - abs(xy)
  vE = back ? vec4(p.xy, uHalf) : side ? vec4(p.y, 0., uHalf.y, 99.) : vec4(p.x, 0., uHalf.x, 99.);
  // Lit from above the glass: a light floor, darker walls, a dark ceiling, and less of it toward the far end.
  float face = back ? 1.05 : side ? mix(1.05, .55, position.y * .5 + .5) : aFace > .5 ? .3 : 1.5;
  vBase = vec3(.0150, .0345, .0540) * face * mix(1., .5, haze) * lit;
  vI = vec2(fog * lit, (back ? 1.4 : 1.) * .25 * fog * lit);
  vFloor = 1. - min(1., aFace);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
  gl_Position.z = gl_Position.w * .999999; // behind everything, so that a model saves the pixels it covers
}`;

const SHELL_FRAG = /* glsl */`
${COMMON}${STROKE}
uniform vec4 uMark[2], uShade[${SHADES}], uDark;
varying vec3 vP, vG, vBase; varying vec4 vE; varying vec2 vI; varying float vFloor;
void main() {
  // repeating lines at every integer; they fade to their average once cells get smaller than ~3 px
  const vec3 W = vec3(.005, .005, .0022);
  vec3 f = fwidth(vG) + 1e-6, w = max(W, f * .55);
  vec3 line = clamp((w - abs(fract(vG - .5) - .5)) / f + .5, 0., 1.) * min(vec3(1.), W / w * 1.35) * clamp((.5 - f) * 3.3, 0., 1.);
  float lines = max(line.x, line.y);
  // the edges of the box carry most of the depth
  vec2 e = vE.zw - abs(vE.xy); float seam = min(e.x, e.y);
  vec3 col = vBase + CYAN * ((lines * .17 + line.z * .20) * vI.x + strokeF(seam, .0035, fwidth(seam)) * vI.y);
  // the reveal of the window: its near edge catches the light, so that the eye finds where the glass is
  col += vec3(.022, .052, .078) * (1. - smoothstep(.10, .10 + fwidth(vP.z), -vP.z));

  if (uWave > 0.) {
    float behind = -vP.z - uWaveD;
    col += CYAN * uWave * step(0., behind) * exp(-behind * 1.4) * (lines * .8 + line.z * 1.4 + .02) * mix(vI.x, 1., .4);
  }
  vec2 px = fwidth(vP.xz); // out here: a derivative inside the branch would make the compiler run it for every wall too
  if (vFloor > .5) {
    float shade = 1.;
    for (int i = 0; i < ${SHADES}; i++) { vec2 s = (vP.xz - uShade[i].xy) / max(uShade[i].zw, vec2(.01)); shade *= 1. - uDark[i] * exp(-dot(s, s) * 1.2); }
    col *= shade;
    vec2 q = vP.xz + vec2(0., 2.6);
    float R = length(q), s = min(uHalf.x * .5, .95);
    col += CYAN * (strokeF(abs(R - s), .004, dot(abs(q), px) / max(R, .01)) * .30 + exp(-R * R / (s * s) * 1.8) * .010) * (1. + .9 * uBreath);
    for (int i = 0; i < 2; i++) {                 // where each hand is, straight below it
      vec4 m = uMark[i]; q = vP.xz - m.xy;
      float r2 = dot(q, q), r = sqrt(r2);
      if (m.z > 0. && r2 < .1) {
        float g = dot(abs(q), px) / max(r, .01) + 1e-4;
        col *= 1. - .6 * m.z * exp(-r2 * 60.);
        col += CYAN * m.z * (strokeF(abs(r - .09 - .05 * m.w), .004, g) * .55 + strokeF(r, .012, g) * .8);
      }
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

// ───────────── posts: ribs on the walls at known depths that hide and show the wall behind them when the head moves ─────────────
// Like the shell they are behind every model and hand: nothing in the user's hands may be cut by a rib.

/** depth of each pair, far ones first: the nearer ones are drawn over them */
const POSTS = [7, 4.6, 2.2] as const, POST_W = .13;
const POST_VERT = /* glsl */`
${COMMON}
attribute vec4 aPost;
varying vec2 vUv2; varying float vLight, vFog;
void main() {
  vec3 p = vec3(aPost.x * (uHalf.x - POST_W * .5) + position.x * POST_W, position.y * uHalf.y * 2., -aPost.z + position.z * POST_W);
  vUv2 = uv; vFog = exp(aPost.z * -.12);
  vLight = abs(normal.z) > .5 ? 1. : .5;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
  gl_Position.z = gl_Position.w * .999999;
}`;
const POST_FRAG = /* glsl */`
${COMMON}
varying vec2 vUv2; varying float vLight, vFog;
void main() {
  float e = min(vUv2.x, 1. - vUv2.x), f = fwidth(vUv2.x);
  vec3 col = vec3(.042, .090, .135) * vLight * mix(1.2, .5, vUv2.y) + CYAN * .16 * (1. - smoothstep(.05, .05 + f, e));
  gl_FragColor = vec4(col * vFog * (1. + .9 * uBreath), 1.);
}`;
function postGeometry(): THREE.BufferGeometry {
  const box = new THREE.BoxGeometry(1, 1, 1), g = new THREE.InstancedBufferGeometry(), at: number[] = [];
  g.index = box.index; for (const k of ['position', 'normal', 'uv']) g.setAttribute(k, box.getAttribute(k));
  for (const z of POSTS) at.push(-1, 0, z, 0, 1, 0, z, 0);
  g.setAttribute('aPost', new THREE.InstancedBufferAttribute(new Float32Array(at), 4)); g.instanceCount = at.length / 4;
  return g;
}

/** The hologram room: a quiet box whose only job is to make depth readable. */
export class Room {
  readonly group = new THREE.Group();
  private readonly dust: THREE.Points;
  private readonly posts: THREE.Mesh;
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
    // Infinitely far away and drawn after all solid things: a hand or model pushed "through" a wall stays visible.
    add(new THREE.Mesh(shellGeometry(), new THREE.ShaderMaterial({
      uniforms: u, depthWrite: false, side: THREE.DoubleSide, vertexShader: SHELL_VERT, fragmentShader: SHELL_FRAG,
    })), 1000);

    // After the shell, which would paint over them, and before the camera picture, which fades in over both.
    this.posts = add(new THREE.Mesh(postGeometry(), new THREE.ShaderMaterial({ uniforms: u, depthWrite: false, defines: { POST_W: POST_W.toFixed(3) }, vertexShader: POST_VERT, fragmentShader: POST_FRAG })), 1000.5);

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

  /** Music mode has nothing solid that they could help to place. */
  showPosts(on: boolean): void { this.posts.visible = on; }
  setDust(count: number): void { this.dust.geometry.setDrawRange(0, Math.min(count, MAX_DUST)); }

  dispose(): void { for (const o of this.owned) o.dispose(); }
}
