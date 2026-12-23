import * as THREE from 'three';
import { COMMON, FRAG_COMMON, HOLO_BLEND, type Uniforms } from './shared';
import { DataPanels } from './panels';

// ───────────── shell: floor, ceiling, side walls. Unit coordinates, sized to the screen in the vertex shader. ─────────────

function shellGeometry(): THREE.BufferGeometry {
  // face id: 0 floor, 1 ceiling, 2 left, 3 right. (x, y) = ±1 of the half extents, z = depth 0..1
  const quads: number[][][] = [
    [[-1, -1, 0], [1, -1, 0], [1, -1, 1], [-1, -1, 1]],
    [[-1, 1, 0], [-1, 1, 1], [1, 1, 1], [1, 1, 0]],
    [[-1, -1, 0], [-1, -1, 1], [-1, 1, 1], [-1, 1, 0]],
    [[1, -1, 0], [1, 1, 0], [1, 1, 1], [1, -1, 1]],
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
varying vec3 vP;
varying float vFace;
void main() {
  vP = vec3(position.xy * uHalf, -position.z * DEPTH);
  vFace = aFace;
  gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.);
}`;

const SHELL_FRAG = /* glsl */`
${FRAG_COMMON}
varying vec3 vP;
varying float vFace;
void main() {
  bool side = vFace > 1.5, isFloor = vFace < .5;
  float d = -vP.z, m = morph(d);
  float h = side ? vP.y : vP.x, H = side ? uHalf.y : uHalf.x;
  float n = max(2., floor(2. * H / .42 + .5)), cell = 2. * H / n;
  vec2 g = vec2((h + H) / cell, d / .4);
  float fog = exp(-d * .135), haze = 1. - exp(-d * .1);

  // unlit surface: near black, a breath of blue toward the far end
  vec3 surf = mix(vec3(.0016, .0042, .0085), vec3(.0035, .0125, .024), haze);
  surf = mix(surf, mix(vec3(.0030, .0022, .0100), vec3(.0130, .0050, .0260), haze), m);

  float lon = gridLine(g.x, .0050), lat = gridLine(g.y, .0050);
  float rib = gridLine(g.y / 5., .0022);
  float fine = max(gridLine(g.x * 4., .022), gridLine(g.y * 4., .022));
  float grid = max(lon, lat);

  // something always moves slowly through the room, so depth reads even with a still head
  float sc = mod(uTime * 1.5, 22.) - 3.;
  float scan = step(d, sc) * exp(-(sc - d) * 1.5) * (1. - m);
  float w = waves(d) * m * smoothstep(-.2, 2.2, d);

  float seam = H - abs(h);
  float edge = strokeF(seam, .0035, fwidth(h)) + .035 * exp(-seam * 11.);

  vec3 lineCol = mix(CYAN, mix(vec3(.13, .30, 1.), hot(d), smoothstep(.15, .95, haze + .35 * uBass)), m * .85);
  vec3 col = surf;
  col += lineCol * grid * (.115 + .5 * scan + m * (.05 + .22 * uLevel)) * fog;
  col += lineCol * fine * .022 * exp(-d * .55);
  col += lineCol * rib * (.55 + .9 * scan + m * .5 * uBass) * fog;
  col += CYAN * edge * (.42 + .4 * scan) * fog;
  col += mix(CYAN, hot(d), .75) * w * (grid * 1.5 + rib * 2.4 + edge * 1.2 + .035) * mix(fog, 1., .35);

  // light packets run along the lengthwise grid lines like signals in a wire; music feeds each line its own band
  float lane = floor(g.x + .5), lh = hash(lane + floor(vFace + .5) * 13.);
  float feed = mix(.10 * step(.72, lh), .15 + 1.9 * band(abs(h) / H * .7 + .05), m);
  float packet = pow(fract(d * .11 + uFlow * (.05 + .05 * lh) + lh * 7.), 22.);
  col += mix(CYAN, hot(d + lane), m * step(.4, lh)) * lon * packet * feed * 2.6 * mix(fog, 1., .4);

  // sparse lit cells
  vec2 id = floor(g) + floor(vFace + .5) * 57.;
  float r = hash2(id);
  vec2 q = abs(fract(g) - .5);
  float tile = step(max(q.x, q.y), .40);
  float tw = .5 + .5 * sin(uTime * (.25 + r) + r * 60.);
  col += lineCol * tile * step(.965, r) * tw * .045 * fog;

  // music: the side walls and ceiling become an equaliser that runs down the length of the room
  if (m > .002) {
    float bx = (floor(d / .2) + .5) * .2 / DEPTH;
    float v = band(pow(bx, .85) * .94 + .02);
    float up = (h + H) / (2. * H);
    vec2 c = vec2(fract(d / .2), fract(up * 26.));
    float px = fwidth(d) / .2, py = fwidth(up) * 26.;
    float bar = smoothstep(.12 - px, .12 + px, c.x) * (1. - smoothstep(.88 - px, .88 + px, c.x));
    float seg = mix(smoothstep(.2 - py, .2 + py, c.y), .8, smoothstep(.25, .8, py));
    float top = v * .82;
    float on = smoothstep(top + .03, top - .01, up);
    float cap = exp(-pow((up - top) * 34., 2.)) * step(.03, v);
    vec3 ec = mix(vec3(.0, .30, 1.), vec3(.42, .02, 1.), smoothstep(0., .35, up)); ec = mix(ec, hot(d), smoothstep(.25, .7, up));
    // stays out of the first stretch behind the glass, where cells would be huge and compete with the hands
    float vis = side ? smoothstep(.8, 3., d) : 0.;
    col += ec * bar * (seg * on * (.05 + .30 * up + .10 * uBeat) + cap * .85) * vis * m * mix(fog, 1., .3);
  }

  if (isFloor) {
    // glow pool under the work area, with a fine dial engraved in it
    vec2 c = vec2(vP.x, vP.z + 2.6);
    float R = length(c), s = min(uHalf.x * .58, 1.1);
    float pool = exp(-R * R / (s * s) * 1.7);
    vec3 pc = mix(CYAN, mix(MAGENTA, CYAN, .35), m);
    float a = atan(c.y, c.x) / TAU, f = fwidth(R);
    float ringA = strokeF(abs(R - s * .62), .003, f) + strokeF(abs(R - s), .0045, f);
    float ticks = step(.70, fract(a * 72.)) * step(abs(R - s * .94), s * .022);
    float arcs = step(.62, fract(a * 3. + uTime * .03)) * strokeF(abs(R - s * .80), .009, f);
    col += pc * (pool * (.032 + .05 * m * uBass) + ringA * .5 + ticks * .30);
    col += mix(AMBER, pc, .25) * arcs * .75;
    col += pc * exp(-pow((R - s * (1. + 1.5 * fract(uTime * .16))) * 9., 2.)) * .05 * (1. - fract(uTime * .16));
  }

  // glossy floor and walls: blurred mirror image of the emblem on the back wall
  vec3 V = normalize(vP - uEye);
  vec3 N = side ? vec3(vFace < 2.5 ? 1. : -1., 0., 0.) : vec3(0., isFloor ? 1. : -1., 0.);
  vec3 Rf = reflect(V, N);
  float t = (DEPTH + vP.z) / max(-Rf.z, .05);
  vec2 hit = vP.xy + Rf.xy * t;
  float s = min(uHalf.x, uHalf.y), blur = .10 + t * .035;
  float rr = length(hit) / s;
  float mir = exp(-pow((rr - .72) / (blur * 1.3), 2.)) + .35 * exp(-rr * rr * 6.);
  float fres = pow(1. - abs(dot(V, N)), 4.);
  col += mix(CYAN, mix(MAGENTA, AMBER, .3), m) * mir * fres * (isFloor ? .12 : side ? .03 : .015) * (1. + 1.4 * m * uBass);

  // the lip of the glass
  col += CYAN * exp(-d * 5.) * .022 + CYAN * strokeF(d, .006, fwidth(d)) * .5;
  gl_FragColor = vec4(col, 1.);
}`;

// ───────────── back wall ─────────────

const BACK_FRAG = /* glsl */`
${FRAG_COMMON}
varying vec3 vP;
float ringAt(float r, float R, float w, float f) { return strokeF(abs(r - R), w, f); }
void main() {
  float m = morph(DEPTH), s = min(uHalf.x, uHalf.y);
  vec2 p = vP.xy;
  float r = length(p) / s, f = fwidth(vP.x) / s + 1e-5;
  float a = atan(p.x, p.y) / TAU + .5;            // 0..1, seam at the bottom
  float ax = min(a, 1. - a) * 2.;                 // mirrored left/right

  vec3 col = mix(vec3(.004, .017, .032), vec3(.020, .005, .034), m);
  col += mix(CYAN, MAGENTA, m) * exp(-r * r * 1.4) * (.055 + .20 * m * uBass);

  // faint construction grid
  vec2 nn = max(vec2(2.), floor(2. * uHalf / .42 + .5));
  vec2 g = (p + uHalf) / (2. * uHalf / nn);
  col += mix(CYAN, MAGENTA, m * .7) * max(gridLine(g.x, .02), gridLine(g.y, .02)) * .07;
  vec2 e = uHalf - abs(p);
  col += CYAN * (strokeF(min(e.x, e.y), .010, f * s) * .55 + exp(-min(e.x, e.y) * 14.) * .05);

  // engraved dial (workspace)
  float dial = ringAt(r, .30, .004, f) * .6 + ringAt(r, .86, .004, f) * .7;
  float tick = step(.66, fract(a * 120.)) * step(abs(r - .83), .016) * .55;
  tick += step(.90, fract(a * 12.)) * step(abs(r - .81), .035) * .9;
  float cross = strokeF(min(abs(p.x), abs(p.y)) / s, .003, f) * step(.33, r) * step(r, .42);
  col += CYAN * (dial + tick + cross) * (1. - m) * .9;

  if (m > .002) {
    // circular spectrum: bass at the bottom, treble at the top, mirrored
    float N = 112., i = floor(a * N), ai = (i + .5) / N, bx = min(ai, 1. - ai) * 2.;
    float v = band(bx * .96 + .02);
    float R0 = .50 + .05 * uBass + .03 * uBeat, len = .05 + v * .95;
    float u = (r - R0) / len;
    float gap = abs(fract(a * N) - .5), fa = f / (r * TAU) * N;
    float bar = 1. - smoothstep(.30 - fa * .5, .30 + fa * .5, gap);
    float body = step(0., u) * step(u, 1.);
    vec3 bc = mix(vec3(.0, .32, 1.), MAGENTA, smoothstep(.1, .8, u)); bc = mix(bc, AMBER, sat(v * 1.5 - .75) * sat(u));
    col += bc * bar * body * (.35 + 1.0 * u) * m;
    col += bc * exp(-abs(r - R0 - len) * 26.) * v * .5 * m;

    // oscilloscope ring inside, sun in the centre
    float sc = texture2D(uScope, vec2(ax, .5)).r * 2. - 1.;
    float Rs = .37 + sc * .10;
    col += mix(AMBER, vec3(1.), .25) * (strokeF(abs(r - Rs), .006, f) * 1.5 + exp(-abs(r - Rs) * 30.) * .16) * m;
    float sun = smoothstep(.27 + f, .27 - f, r);
    float slats = smoothstep(.0, .12, fract((p.y / s) * 13. - uTime * .22) - .28 * sat(.5 - p.y / s * 2.));
    vec3 sunc = mix(MAGENTA, AMBER, sat(p.y / s * 2.2 + .5));
    col += sunc * sun * slats * (.28 + .55 * uBass + .35 * uBeat) * m;
    col += sunc * exp(-max(r - .27, 0.) * 8.) * (.05 + .22 * uBeat) * m;
    col += CYAN * ringAt(r, R0 - .025, .005, f) * m;
  }
  gl_FragColor = vec4(col, 1.);
}`;

// ───────────── floating HUD rings, merged into one draw call ─────────────

/** pattern: 0 line, 1 ticks, 2 dashes, 3 broken arcs, 4 line with a running highlight */
interface RingSpec {
  z: number; r: number; w: number; pattern: 0 | 1 | 2 | 3 | 4; count: number; speed: number; gain: number;
  warm?: number; from?: number; to?: number;
}
const RINGS: RingSpec[] = [
  { z: -11.4, r: 0.70, w: 0.030, pattern: 1, count: 90, speed: 0.012, gain: 0.8 },
  { z: -11.0, r: 0.60, w: 0.020, pattern: 3, count: 7, speed: -0.030, gain: 1.1 },
  { z: -10.6, r: 0.76, w: 0.007, pattern: 4, count: 1, speed: 0.05, gain: 0.9 },
  { z: -10.2, r: 0.50, w: 0.012, pattern: 2, count: 48, speed: 0.022, gain: 0.8, warm: 0.9 },
  { z: -9.4, r: 0.90, w: 0.008, pattern: 0, count: 1, speed: 0, gain: 0.35 },
  { z: -9.4, r: 0.86, w: 0.036, pattern: 3, count: 5, speed: 0.018, gain: 0.7 },
  { z: -7.4, r: 0.95, w: 0.006, pattern: 4, count: 1, speed: -0.035, gain: 0.7 },
  { z: -7.4, r: 0.91, w: 0.026, pattern: 1, count: 144, speed: -0.006, gain: 0.55 },
  // brackets left and right of the work area
  { z: -5.2, r: 1.30, w: 0.010, pattern: 0, count: 1, speed: 0, gain: 0.75, from: -0.085, to: 0.085 },
  { z: -5.2, r: 1.25, w: 0.034, pattern: 1, count: 180, speed: 0, gain: 0.55, from: -0.07, to: 0.07 },
  { z: -5.2, r: 1.30, w: 0.010, pattern: 0, count: 1, speed: 0, gain: 0.75, from: 0.415, to: 0.585 },
  { z: -5.2, r: 1.25, w: 0.034, pattern: 1, count: 180, speed: 0, gain: 0.55, from: 0.43, to: 0.57 },
];

function ringGeometry(): THREE.BufferGeometry {
  const a: number[] = [], b: number[] = [], c: number[] = [], index: number[] = [];
  RINGS.forEach((s, i) => {
    const from = s.from ?? 0, to = s.to ?? 1, seg = Math.max(12, Math.ceil(128 * (to - from)));
    const partial = s.from !== undefined;
    for (let j = 0; j <= seg; j++) {
      const t = from + ((to - from) * j) / seg;
      for (const v of [-1, 1]) {
        a.push(t, v, s.r, s.w);
        b.push(s.z, s.pattern, s.count, s.speed);
        c.push(s.gain, s.warm ?? 0, partial ? 1 - Math.abs((2 * j) / seg - 1) : 1, i);
      }
      if (j < seg) { const k = a.length / 4 - 2; index.push(k, k + 1, k + 2, k + 1, k + 3, k + 2); }
    }
  });
  const g = new THREE.BufferGeometry();
  // three needs a `position` attribute; aRing takes its place
  g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array((a.length / 4) * 3), 3));
  g.setAttribute('aRing', new THREE.Float32BufferAttribute(a, 4));
  g.setAttribute('aKind', new THREE.Float32BufferAttribute(b, 4));
  g.setAttribute('aLook', new THREE.Float32BufferAttribute(c, 4));
  g.setIndex(index);
  return g;
}

const RING_VERT = /* glsl */`
${COMMON}
attribute vec4 aRing, aKind, aLook;
varying vec4 vRing, vLook; varying vec3 vKind; varying float vD;
void main() {
  float d = -aKind.x, m = morph(d), s = min(uHalf.x, uHalf.y);
  // geometry is a bit wider than the stroke, for the glow
  float w = aRing.w + .016;
  bool partial = aRing.z > 1.;
  float R = aRing.z * (partial ? min(1., uHalf.x / s / 1.70) : 1.);
  R += m * (partial ? .0 : .02 + .05 * uBass * sin(aLook.w * 2.1 + 1.) + .03 * uBeat);
  float ang = aRing.x * TAU;
  float rad = (R + aRing.y * w) * s;
  vec3 p = vec3(cos(ang) * rad, sin(ang) * rad, aKind.x);
  p.z += sin(uTime * .35 + aLook.w * 1.7) * .06 + (partial ? 0. : m * .5 * waves(d));
  vRing = vec4(aRing.x + uTime * aKind.w * (1. + 2. * m), aRing.y * w, aRing.w, R);
  vKind = aKind.yzw; vLook = aLook; vD = d;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`;
const RING_FRAG = /* glsl */`
${FRAG_COMMON}
varying vec4 vRing, vLook; varying vec3 vKind; varying float vD;
void main() {
  float a = vRing.x, v = vRing.y, w = vRing.z, f = fwidth(v) + 1e-6;
  float k = vKind.x, n = vKind.y, x = fract(a * n), fa = fwidth(a * n);
  if (fa > .5) fa = .05;                        // fract seam
  float body = strokeF(abs(v), w, f), g = 0.;
  if (k < .5) g = body;
  else if (k < 1.5) {
    float big = step(mod(floor(a * n), 10.), .5);
    g = (1. - smoothstep(.17 - fa * .5, .17 + fa * .5, abs(x - .5))) * strokeF(abs(v - w * .35 * (1. - big)), w * mix(.5, 1., big), f);
  } else if (k < 2.5) g = (1. - smoothstep(.3 - fa, .3 + fa, abs(x - .5))) * body;
  else if (k < 3.5) {
    float seg = floor(a * n), L = .25 + .5 * hash(mod(seg, n) + n * 3.1);
    g = step(x, L) * (body * .22 + strokeF(abs(abs(v) - w), .003, f) * .9 + step(x, .02) * body);
  } else g = body * (.35 + 2.4 * pow(fract(a), 14.));
  float m = morph(vD);
  vec3 c = mix(CYAN, AMBER, vLook.y);
  c = mix(c, hot(vD), m * step(.5, fract(vLook.w * .5)));
  float gain = vLook.x * smoothstep(0., .25, vLook.z) * exp(-vD * .045);
  gain *= 1. + m * (1.3 * uBass + 1.6 * waves(vD));
  float glow = exp(-abs(v) * 170.) * .10 * step(k, .5);
  gl_FragColor = vec4(c * (g + glow) * gain * .85, 0.);
}`;

// ───────────── light columns ─────────────

const COLUMN_VERT = /* glsl */`
${COMMON}
attribute vec4 aCol; // x sign, depth, phase, width
varying vec2 vUv; varying vec3 vC;
void main() {
  float d = aCol.y;
  vec3 p = vec3(aCol.x * (uHalf.x - .10), 0., -d);
  p.x += position.x * aCol.w;
  p.y = position.y * 2. * uHalf.y;
  vUv = vec2(position.x * 2., position.y + .5);
  vC = vec3(d, aCol.z, aCol.w);
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`;
const COLUMN_FRAG = /* glsl */`
${FRAG_COMMON}
varying vec2 vUv; varying vec3 vC;
void main() {
  float m = morph(vC.x), x = abs(vUv.x);
  float v = band(fract(vC.y * .37) * .8 + .05);
  float core = exp(-x * x * 240.), soft = exp(-x * x * 9.) * (1. - x);
  float y = vUv.y, ends = smoothstep(0., .04, y) * smoothstep(1., .96, y);
  float run = fract(y * 2.6 - uFlow * (.16 + .05 * vC.y) + vC.y * .3);
  float dash = pow(run, 9.);
  float fade = mix(.35 + .65 * pow(abs(y * 2. - 1.), 2.), 1., m * .5);
  vec3 c = mix(CYAN, hot(vC.x + 1.), m * .8);
  float I = soft * (.055 + m * .22 * v) + core * (.22 + .9 * dash + m * 1.2 * v);
  gl_FragColor = vec4(c * I * fade * ends * exp(-vC.x * .05), 0.);
}`;

// ───────────── dust ─────────────

const DUST_VERT = /* glsl */`
${COMMON}
attribute vec4 aSeed;
varying vec4 vCol;
void main() {
  float FRONT = 1.6, L = DEPTH + FRONT;
  // slow drift toward the viewer; uFlow integrates speed so tempo changes never make particles jump
  float z = FRONT - mod(aSeed.z * L - uFlow * (.10 + .16 * aSeed.w), L);
  vec3 p = vec3((aSeed.xy * 2. - 1.) * uHalf * 1.02, z);
  p.x += sin(uTime * (.11 + .1 * aSeed.w) + aSeed.y * 40.) * .09;
  p.y += cos(uTime * (.09 + .1 * aSeed.x) + aSeed.z * 40.) * .09;
  float d = -z, m = morph(max(d, 0.));
  float near = smoothstep(FRONT, FRONT - .7, z) * smoothstep(-DEPTH, -DEPTH + 1.5, z);
  // in front of the glass only a few survive, otherwise they sit in the user's face
  if (z > 0.) near *= step(.55, aSeed.w) * .8;
  float tw = .55 + .45 * sin(uTime * (.6 + aSeed.x * 1.7) + aSeed.w * 50.);
  float size = .0045 + .011 * aSeed.w * aSeed.w * aSeed.w;
  size *= 1. + m * (.5 * uTreble + .5 * waves(d));
  vec3 c = mix(CYAN, AMBER, step(.93, aSeed.x));
  c = mix(c, mix(MAGENTA, CYAN, step(.5, aSeed.y)), m * .8);
  vec4 mv = viewMatrix * vec4(p, 1.);
  gl_Position = projectionMatrix * mv;
  float px = size * uPx * uEye.z / max(.2, -mv.z);
  gl_PointSize = clamp(px, 1.5, 64.);
  float I = near * tw * (.42 + m * (.4 * uLevel + 1.1 * waves(d))) * min(1., px * px / 2.25);
  vCol = vec4(c * I, px);
}`;
const DUST_FRAG = /* glsl */`
varying vec4 vCol;
void main() {
  float r = length(gl_PointCoord - .5) * 2.;
  float a = exp(-r * r * 4.5) * (1. - r * r);
  if (a <= 0.) discard;
  gl_FragColor = vec4(vCol.rgb * a * 1.6, 0.);
}`;

const COLUMNS = [[-1, 3.0, 1.3, .30], [1, 3.0, 2.1, .30], [-1, 6.6, 3.7, .34], [1, 6.6, 4.4, .34], [-1, 10.2, 5.2, .40], [1, 10.2, 6.9, .40]];
export const MAX_DUST = 1100;

export class Room {
  readonly group = new THREE.Group();
  readonly panels: DataPanels;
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
    const backdrop = { uniforms: u, depthTest: false, depthWrite: false, side: THREE.DoubleSide };
    add(new THREE.Mesh(shellGeometry(), new THREE.ShaderMaterial({ ...backdrop, vertexShader: SHELL_VERT, fragmentShader: SHELL_FRAG })), -1000);

    const back = new THREE.BufferGeometry();
    back.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 1, 1, -1, 1, 1, 1, 1, -1, 1, 1], 3));
    back.setAttribute('aFace', new THREE.Float32BufferAttribute([4, 4, 4, 4], 1));
    back.setIndex([0, 1, 2, 0, 2, 3]);
    add(new THREE.Mesh(back, new THREE.ShaderMaterial({ ...backdrop, vertexShader: SHELL_VERT, fragmentShader: BACK_FRAG })), -999);

    add(new THREE.Mesh(ringGeometry(), new THREE.ShaderMaterial({
      ...HOLO_BLEND, uniforms: u, vertexShader: RING_VERT, fragmentShader: RING_FRAG, side: THREE.DoubleSide,
    })), -60);

    const quad = new THREE.PlaneGeometry(1, 1);
    const cols = new THREE.InstancedBufferGeometry();
    cols.index = quad.index; cols.setAttribute('position', quad.getAttribute('position'));
    cols.setAttribute('aCol', new THREE.InstancedBufferAttribute(new Float32Array(COLUMNS.flat()), 4));
    cols.instanceCount = COLUMNS.length;
    add(new THREE.Mesh(cols, new THREE.ShaderMaterial({
      ...HOLO_BLEND, uniforms: u, vertexShader: COLUMN_VERT, fragmentShader: COLUMN_FRAG,
    })), -50);

    this.panels = new DataPanels(u);
    add(this.panels.mesh, -40);
    this.owned.push(this.panels);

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
