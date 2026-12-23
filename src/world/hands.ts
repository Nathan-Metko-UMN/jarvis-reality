import * as THREE from 'three';
import type { FrameContext, HandState, Vec3 } from '../core/types';
import { clamp, damp } from '../core/math';
import { AMBER_LIGHT, COMMON, FRAG_COMMON, CYAN_LIGHT, HOLO_BLEND, type Uniforms } from './shared';

/** Landmark pairs: four per thumb, three per finger, five across the palm. */
const BONES = [0, 1, 1, 2, 2, 3, 3, 4, 5, 6, 6, 7, 7, 8, 9, 10, 10, 11, 11, 12, 13, 14, 14, 15, 15, 16, 17, 18, 18, 19, 19, 20, 0, 5, 5, 9, 9, 13, 13, 17, 0, 17];
const TIPS = [4, 8, 12, 16, 20];
const PALM = [0, 1, 2, 5, 9, 13, 17];
/** joint radius relative to the hand, per landmark */
const RADII = Float32Array.from({ length: 21 }, (_, i) => i === 0 ? 1.15 : i === 1 ? 1.05 : (i - 1) % 4 === 3 ? 0.72 : (i - 1) % 4 === 2 ? 0.80 : (i - 1) % 4 === 1 ? 0.90 : 1.0);

const SEGMENTS_PER_HAND = 21 + BONES.length / 2;
const SEG_STRIDE = 12, SPRITE_STRIDE = 18;
const SPRITES_PER_HAND = 13;
const enum Kind { Glow = 0, Pinch = 1, Floor = 2, Shadow = 3, Drop = 4, Palm = 5, Glass = 6, Wrist = 7 }

// ───────────── capsules: joints are capsules of zero length, so bones and joints share one instanced draw ─────────────

function capsuleGeometry(sides: number, rings: number): THREE.InstancedBufferGeometry {
  const pos: number[] = [], end: number[] = [], index: number[] = [];
  for (let h = 0; h < 2; h++) for (let r = 0; r <= rings; r++) {
    const lat = (h === 0 ? -Math.PI / 2 : 0) + (r / rings) * (Math.PI / 2);
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      pos.push(Math.cos(lat) * Math.cos(a), Math.sin(lat), Math.cos(lat) * Math.sin(a));
      end.push(h);
    }
  }
  for (let r = 0; r < rings * 2 + 1; r++) for (let s = 0; s < sides; s++) {
    const a = r * sides + s, b = r * sides + ((s + 1) % sides), c = a + sides, d = b + sides;
    index.push(a, c, b, b, c, d);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aEnd', new THREE.Float32BufferAttribute(end, 1));
  g.setIndex(index);
  return g;
}

const SEG_VERT = /* glsl */`
attribute float aEnd;
attribute vec4 iA, iB, iC;   // xyz + radius, xyz + radius, rgb + (glow; negative = joint)
varying vec3 vN, vV, vC; varying float vGlow, vT;
void main() {
  vec3 w = iB.xyz - iA.xyz;
  float l = length(w);
  w = l > 1e-5 ? w / l : vec3(0., 1., 0.);
  vec3 u = normalize(cross(abs(w.y) < .9 ? vec3(0., 1., 0.) : vec3(1., 0., 0.), w)), v = cross(u, w);
  vec3 n = u * position.x + w * position.y + v * position.z;
  vec3 p = mix(iA.xyz, iB.xyz, aEnd) + n * mix(iA.w, iB.w, aEnd);
  vN = n; vV = cameraPosition - p; vC = iC.rgb; vGlow = iC.w; vT = aEnd;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
}`;
const SEG_FRAG = /* glsl */`
uniform float uGhost;
varying vec3 vN, vV, vC; varying float vGlow, vT;
void main() {
  float f = clamp(dot(normalize(vN), normalize(vV)), 0., 1.), rim = 1. - f;
  bool joint = vGlow < 0.;
  float g = abs(vGlow);
  vec3 c; float a;
  if (joint) { c = vC * (.45 + 1.6 * rim * rim) + mix(vC, vec3(1.), .55) * pow(f, 8.) * 1.1; a = .85; }
  else { c = vC * (.16 + 2.1 * rim * rim); a = .45; }
  gl_FragColor = vec4(c * g, a * min(g, 1.)) * uGhost;
}`;

// ───────────── palm membrane ─────────────

const PALM_VERT = /* glsl */`
attribute vec4 aTint; attribute vec3 aWeb;
varying vec4 vTint; varying vec3 vWeb;
void main() { vTint = aTint; vWeb = aWeb; gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.); }`;
const PALM_FRAG = /* glsl */`
uniform float uTime;
varying vec4 vTint; varying vec3 vWeb;
void main() {
  // vWeb: xy = palm coordinates, z = 0 at the outline .. 1 in the middle
  float e = 1. - vWeb.z;
  vec2 q = vWeb.xy * 7.; vec2 f = fwidth(q) + 1e-5, l = abs(fract(q) - .5);
  float mesh = max(1. - smoothstep(0., f.x * 1.3, .5 - l.x), 1. - smoothstep(0., f.y * 1.3, .5 - l.y));
  float sweep = exp(-pow((fract(vWeb.y * .6 - uTime * .22) - .5) * 9., 2.));
  float I = .045 + .16 * e * e * e + mesh * (.05 + .10 * sweep);
  gl_FragColor = vec4(vTint.rgb * I, .16) * vTint.a;
}`;

// ───────────── sprites: fingertip lights, pinch ring, floor ring ... all quads in one instanced draw ─────────────

const SPRITE_VERT = /* glsl */`
attribute vec3 iPos, iX, iY; attribute vec4 iCol, iParam; // param: kind, a, b, alpha
varying vec2 vQ; varying vec4 vCol, vPar;
void main() {
  vQ = position.xy * 2.; vCol = iCol; vPar = iParam;
  gl_Position = projectionMatrix * viewMatrix * vec4(iPos + iX * vQ.x + iY * vQ.y, 1.);
}`;
const SPRITE_FRAG = /* glsl */`
${FRAG_COMMON}
varying vec2 vQ; varying vec4 vCol, vPar;
void main() {
  float k = vPar.x, r = length(vQ), f = fwidth(r) + 1e-5, a = atan(vQ.y, vQ.x) / TAU, I = 0., A = 0.;
  vec3 extra = vec3(0.);
  if (k < .5) {                                   // soft light with a white-hot core when a = 1
    float s = exp(-r * r * 5.5) * (1. - r * r);
    I = max(0., s) * vPar.y; extra = vec3(1.) * exp(-r * r * 46.) * vPar.z * .8;
  } else if (k < 1.5) {                           // pinch ring: a = closeness, b = flash
    float R = mix(.86, .34, vPar.y);
    float seg = step(mix(.35, 0., vPar.y), fract(a * 3. + uTime * .25));
    I = strokeF(abs(r - R), .045, f) * seg * (.3 + 1.3 * vPar.y) + strokeF(abs(r - R - .12), .012, f) * step(.5, fract(a * 24.)) * .7 * vPar.y;
    float R2 = 1. - vPar.z * .62;
    I += vPar.z * vPar.z * strokeF(abs(r - R2), .03, f) * 1.6 * step(r, 1.);
    extra = vec3(1.) * exp(-r * r * 30.) * vPar.z * 1.5;
  } else if (k < 2.5) {                           // floor marker under the palm: b = height above the floor
    I = strokeF(abs(r - .62), .018, f) + strokeF(abs(r - .90), .010, f) * step(.5, fract(a * 4. + uTime * .06)) * .8;
    I += step(abs(a * 4. - floor(a * 4. + .5)), .012) * step(.62, r) * step(r, .80) * .8 + exp(-r * r * 5.) * .22;
  } else if (k < 3.5) {                           // drop shadow
    A = exp(-r * r * 4.) * (1. - smoothstep(.8, 1., r)) * .75;
  } else if (k < 4.5) {                           // plumb line, dashed
    I = strokeF(abs(vQ.x) , .22, fwidth(vQ.x)) * step(.45, fract(vPar.y * (vQ.y + 1.) * 6.)) * .30 * smoothstep(1., .55, vQ.y);
  } else if (k < 5.5) {                           // dial floating in the palm: a = openness
    float o = vPar.y;
    I = strokeF(abs(r - .50), .022, f) * .75 + step(.55, fract(a * 30. + uTime * .05)) * step(abs(r - .68), .05) * .45;
    I += strokeF(abs(r - .88), .018, f) * step(.42, fract(a * 3. - uTime * .12)) * .8 + exp(-r * r * 14.) * .55;
    I *= o;
  } else if (k < 6.5) {                           // contact ripple on the glass: a = closeness to z = 0
    float R = mix(.95, .16, vPar.y);
    I = strokeF(abs(r - R), .014, f) * vPar.y + exp(-r * r * 40.) * vPar.y * .8;
  } else {                                        // wrist cuff
    I = strokeF(abs(r - .78), .030, f) * .8 + step(.5, fract(a * 40.)) * step(abs(r - .90), .045) * .45;
  }
  gl_FragColor = vec4(vCol.rgb * I + extra, A) * vPar.w * vCol.a;
}`;

function interleaved(geo: THREE.InstancedBufferGeometry, count: number, stride: number, layout: [string, number][]): THREE.InstancedInterleavedBuffer {
  const buf = new THREE.InstancedInterleavedBuffer(new Float32Array(count * stride), stride, 1);
  buf.setUsage(THREE.DynamicDrawUsage);
  let o = 0;
  for (const [name, size] of layout) { geo.setAttribute(name, new THREE.InterleavedBufferAttribute(buf, size, o)); o += size; }
  geo.instanceCount = 0;
  return buf;
}

interface HandAnim { fade: number; size: number; flash: Float32Array; tint: THREE.Color }

/** Both hands: 5 draw calls, buffers rewritten in place each frame. */
export class HandRenderer {
  readonly group = new THREE.Group();
  private readonly seg: THREE.InstancedInterleavedBuffer;
  private readonly spr: THREE.InstancedInterleavedBuffer;
  private readonly segGeo = capsuleGeometry(10, 4);
  private readonly sprGeo = new THREE.InstancedBufferGeometry();
  private readonly palmGeo = new THREE.BufferGeometry();
  private readonly palmPos: THREE.BufferAttribute;
  private readonly palmTint: THREE.BufferAttribute;
  private readonly materials: THREE.ShaderMaterial[] = [];
  private readonly anim: Record<'left' | 'right', HandAnim> = {
    left: { fade: 0, size: 0.09, flash: new Float32Array(4), tint: CYAN_LIGHT.clone() },
    right: { fade: 0, size: 0.09, flash: new Float32Array(4), tint: CYAN_LIGHT.clone().lerp(AMBER_LIGHT, 0.94) },
  };
  private segN = 0;
  private sprN = 0;
  private readonly ax = new THREE.Vector3();
  private readonly ay = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();

  constructor(private readonly u: Uniforms) {
    this.group.name = 'hands';
    this.seg = interleaved(this.segGeo, SEGMENTS_PER_HAND * 2, SEG_STRIDE, [['iA', 4], ['iB', 4], ['iC', 4]]);
    const quad = new THREE.PlaneGeometry(1, 1);
    this.sprGeo.index = quad.index;
    this.sprGeo.setAttribute('position', quad.getAttribute('position'));
    this.spr = interleaved(this.sprGeo, SPRITES_PER_HAND * 2, SPRITE_STRIDE, [['iPos', 3], ['iX', 3], ['iY', 3], ['iCol', 4], ['iParam', 4]]);

    // Palm: fan from the centre so the outline can fade differently from the middle.
    const n = PALM.length + 1, index: number[] = [], web = new Float32Array(n * 2 * 3);
    const uv = [[0.5, 0], [0.15, 0.2], [0, 0.45], [0.2, 1], [0.45, 1.05], [0.7, 1], [0.95, 0.9]];
    for (let h = 0; h < 2; h++) {
      const b = h * n;
      for (let i = 0; i < PALM.length; i++) {
        index.push(b + n - 1, b + i, b + ((i + 1) % PALM.length));
        web.set([uv[i][0], uv[i][1], 0], (b + i) * 3);
      }
      web.set([0.45, 0.6, 1], (b + n - 1) * 3);
    }
    this.palmPos = new THREE.BufferAttribute(new Float32Array(n * 2 * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.palmTint = new THREE.BufferAttribute(new Float32Array(n * 2 * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.palmGeo.setAttribute('position', this.palmPos);
    this.palmGeo.setAttribute('aTint', this.palmTint);
    this.palmGeo.setAttribute('aWeb', new THREE.BufferAttribute(web, 3));
    this.palmGeo.setIndex(index);

    const add = (geo: THREE.BufferGeometry, p: THREE.ShaderMaterialParameters, order: number) => {
      const mat = new THREE.ShaderMaterial({ ...HOLO_BLEND, ...p });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; mesh.renderOrder = order; mesh.raycast = () => {};
      this.materials.push(mat); this.group.add(mesh);
    };
    // Drawn twice: full strength where visible, a dim ghost where a model is in front. The hand never gets lost.
    const segMat = { vertexShader: SEG_VERT, fragmentShader: SEG_FRAG };
    add(this.palmGeo, { vertexShader: PALM_VERT, fragmentShader: PALM_FRAG, uniforms: { uTime: u.uTime }, side: THREE.DoubleSide, depthTest: false }, 900);
    add(this.segGeo, { ...segMat, uniforms: { uGhost: { value: 0.42 } }, depthFunc: THREE.GreaterDepth }, 901);
    add(this.segGeo, { ...segMat, uniforms: { uGhost: { value: 1 } } }, 902);
    add(this.sprGeo, { vertexShader: SPRITE_VERT, fragmentShader: SPRITE_FRAG, uniforms: u, side: THREE.DoubleSide, depthTest: false }, 903);
  }

  update(ctx: FrameContext): void {
    this.segN = this.sprN = 0;
    this.one(ctx.tracking.hands.left, this.anim.left, 0, ctx.dt);
    this.one(ctx.tracking.hands.right, this.anim.right, 1, ctx.dt);
    this.segGeo.instanceCount = this.segN;
    this.sprGeo.instanceCount = this.sprN;
    this.group.visible = this.segN > 0;
    if (!this.group.visible) return;
    this.seg.needsUpdate = this.spr.needsUpdate = this.palmPos.needsUpdate = this.palmTint.needsUpdate = true;
  }

  private one(h: HandState, an: HandAnim, slot: number, dt: number): void {
    an.fade += ((h.present ? 1 : 0) - an.fade) * damp(h.present ? 14 : 7, dt);
    if (!h.present && an.fade < 0.01) an.fade = 0;
    const n = PALM.length + 1, base = slot * n, fade = an.fade;
    const pt = this.palmTint.array as Float32Array, pp = this.palmPos.array as Float32Array;
    if (fade === 0 || h.points.length < 21) {
      for (let i = 0; i < n; i++) pt[(base + i) * 4 + 3] = 0;
      return;
    }
    const P = h.points, c = an.tint, u = this.u;
    const p0 = P[0], p9 = P[9], p5 = P[5], p17 = P[17];
    // Bone thickness follows the hand. Palm length and width together stay stable when the hand tilts.
    const measured = Math.max(Math.hypot(p9.x - p0.x, p9.y - p0.y, p9.z - p0.z), 1.25 * Math.hypot(p5.x - p17.x, p5.y - p17.y, p5.z - p17.z));
    an.size += (clamp(measured, 0.3, 2.5) * 0.058 - an.size) * damp(6, dt);
    const R = an.size * (0.55 + 0.45 * fade), hx = u.uHalf.value.x, hy = u.uHalf.value.y;

    let any = 0;
    for (let i = 0; i < 4; i++) {
      if (h.pinch[i].pressed) an.flash[i] = 1;
      an.flash[i] *= Math.exp(-dt * 6);
      any = Math.max(any, h.pinch[i].strength);
    }
    const tipGlow = (f: number) => f === 0 ? any : h.pinch[f - 1].strength;

    for (let i = 0; i < BONES.length; i += 2) {
      const a = BONES[i], b = BONES[i + 1], finger = b > 4 ? ((b - 1) >> 2) : 0, palm = i >= 32;
      const g = palm ? 0.65 : 0.85 + 0.5 * tipGlow(finger);
      this.segment(P[a], RADII[a] * R * (palm ? 0.26 : 0.54), P[b], RADII[b] * R * (palm ? 0.26 : 0.54), c, g * fade);
    }
    for (let i = 0; i < 21; i++) {
      const tip = i > 0 && i % 4 === 0;
      this.segment(P[i], RADII[i] * R * 0.80, P[i], RADII[i] * R * 0.80, c, -fade * (tip ? 0.95 + 0.6 * tipGlow(i / 4 - 1) : 0.62));
    }

    // palm membrane
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < n; i++) {
      const o = (base + i) * 3, t = (base + i) * 4;
      if (i < n - 1) { const p = P[PALM[i]]; cx += pp[o] = p.x; cy += pp[o + 1] = p.y; cz += pp[o + 2] = p.z; }
      else { pp[o] = cx / (n - 1); pp[o + 1] = cy / (n - 1); pp[o + 2] = cz / (n - 1); }
      pt[t] = c.r; pt[t + 1] = c.g; pt[t + 2] = c.b; pt[t + 3] = fade;
    }

    // fingertip lights
    for (let f = 0; f < 5; f++) {
      const s = tipGlow(f), fl = f === 0 ? Math.max(an.flash[0], an.flash[1], an.flash[2], an.flash[3]) : an.flash[f - 1];
      const size = R * (3.0 + 2.2 * s + 3.5 * fl);
      this.flat(P[TIPS[f]], size, c, Kind.Glow, 0.28 + 0.45 * s * s + 0.8 * fl, s, fade);
    }
    // ring where the strongest pinch closes; the index finger uses the tracker's stabilised grab point
    let k = 0;
    for (let i = 1; i < 4; i++) if (h.pinch[i].strength > h.pinch[k].strength + 0.02) k = i;
    const st = h.pinch[k].strength, flash = an.flash[k];
    if (st > 0.25 || flash > 0.01) {
      const t = P[TIPS[k + 1]], th = P[4], at = this.tmp;
      if (k === 0) { at.x = h.pinchPoint.x; at.y = h.pinchPoint.y; at.z = h.pinchPoint.z; }
      else { at.x = (t.x + th.x) / 2; at.y = (t.y + th.y) / 2; at.z = (t.z + th.z) / 2; }
      this.flat(at, R * 4.6, c, Kind.Pinch, clamp((st - 0.25) / 0.75), flash, fade * clamp((st - 0.25) * 4 + flash));
    }

    // palm dial and wrist cuff, oriented with the hand
    this.q.set(h.rotation.x, h.rotation.y, h.rotation.z, h.rotation.w);
    if (h.openness > 0.35) {
      const s = R * 5.2;
      this.ax.set(s, 0, 0).applyQuaternion(this.q); this.ay.set(0, s, 0).applyQuaternion(this.q);
      this.sprite(h.palm.x, h.palm.y, h.palm.z, this.ax, this.ay, c, Kind.Palm, clamp((h.openness - 0.35) * 2), 0, fade * 0.8);
    }
    this.ax.set(R * 3.6, 0, 0).applyQuaternion(this.q); this.ay.set(0, 0, R * 2.8).applyQuaternion(this.q);
    this.sprite(p0.x, p0.y, p0.z, this.ax, this.ay, c, Kind.Wrist, 0, 0, fade * 0.8);

    // depth cues: marker on the floor straight below the palm with a plumb line, contact ripple on the glass
    if (h.palm.z < 0.2) {
      const fx = clamp(h.palm.x, -hx, hx), height = clamp((h.palm.y + hy) / (2 * hy)), s = 0.15 + 0.10 * height, fl = -hy + 0.004;
      this.ax.set(s * 1.5, 0, 0); this.ay.set(0, 0, s * 1.5);
      this.sprite(fx, fl, h.palm.z, this.ax, this.ay, c, Kind.Shadow, 0, 0, fade);
      this.ax.set(s, 0, 0); this.ay.set(0, 0, s);
      this.sprite(fx, fl, h.palm.z, this.ax, this.ay, c, Kind.Floor, 0, height, fade * (1 - 0.35 * height));
      const half = (h.palm.y + hy) / 2;
      if (half > 0.1) {
        this.ax.set(0.012, 0, 0); this.ay.set(0, half, 0);
        this.sprite(fx, -hy + half, h.palm.z, this.ax, this.ay, c, Kind.Drop, half * 2, 0, fade);
      }
    }
    const tip = P[8], near = 1 - Math.abs(tip.z) / 0.45;
    if (near > 0) {
      this.tmp.x = tip.x; this.tmp.y = tip.y; this.tmp.z = 0;
      this.flat(this.tmp, 0.26, c, Kind.Glass, near, 0, fade * 0.7);
    }
  }

  private readonly tmp: Vec3 = { x: 0, y: 0, z: 0 };

  private segment(a: Vec3, ra: number, b: Vec3, rb: number, c: THREE.Color, glow: number): void {
    const d = this.seg.array as Float32Array; let o = this.segN++ * SEG_STRIDE;
    d[o++] = a.x; d[o++] = a.y; d[o++] = a.z; d[o++] = ra;
    d[o++] = b.x; d[o++] = b.y; d[o++] = b.z; d[o++] = rb;
    d[o++] = c.r; d[o++] = c.g; d[o++] = c.b; d[o] = glow;
  }
  /** Sprite parallel to the screen (which is what faces the viewer under an off-axis projection). */
  private flat(p: Vec3, size: number, c: THREE.Color, kind: Kind, a: number, b: number, alpha: number): void {
    this.ax.set(size, 0, 0); this.ay.set(0, size, 0);
    this.sprite(p.x, p.y, p.z, this.ax, this.ay, c, kind, a, b, alpha);
  }
  private sprite(x: number, y: number, z: number, ax: THREE.Vector3, ay: THREE.Vector3, c: THREE.Color, kind: Kind, a: number, b: number, alpha: number): void {
    const d = this.spr.array as Float32Array; let o = this.sprN++ * SPRITE_STRIDE;
    d[o++] = x; d[o++] = y; d[o++] = z;
    d[o++] = ax.x; d[o++] = ax.y; d[o++] = ax.z; d[o++] = ay.x; d[o++] = ay.y; d[o++] = ay.z;
    d[o++] = c.r; d[o++] = c.g; d[o++] = c.b; d[o++] = 1;
    d[o++] = kind; d[o++] = a; d[o++] = b; d[o] = alpha;
  }

  dispose(): void {
    this.segGeo.dispose(); this.sprGeo.dispose(); this.palmGeo.dispose();
    for (const m of this.materials) m.dispose();
  }
}
