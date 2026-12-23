import * as THREE from 'three';
import type { FrameContext, HandState, Vec3 } from '../core/types';
import { clamp, damp, lerp } from '../core/math';
import { COMMON, CYAN_LIGHT, HOLO_BLEND, STROKE, type Uniforms } from './shared';

/** Landmark pairs: four per thumb, three per finger, five across the palm. */
const BONES = [0, 1, 1, 2, 2, 3, 3, 4, 5, 6, 6, 7, 7, 8, 9, 10, 10, 11, 11, 12, 13, 14, 14, 15, 15, 16, 17, 18, 18, 19, 19, 20, 0, 5, 5, 9, 9, 13, 13, 17, 0, 17];
/** per hand: a shade and a line per bone, a dot per joint, one pinch ring */
const MARKS_PER_HAND = BONES.length + 21 + 1;
const STRIDE = 12;
const enum Kind { Line = 0, Shade = 1, Ring = 2 }

// Every mark is a capsule around a projected segment, measured in pixels: crisp and equally thick at any depth.
const VERT = /* glsl */`
${COMMON}
attribute vec4 iA, iB, iC;   // A + half width (CSS px), B + kind, colour + alpha. Ring: B = (world radius, contact)
varying vec3 vL; varying vec4 vC, vK;
void main() {
  bool ring = iB.w > 1.5;
  mat4 vp = projectionMatrix * viewMatrix;
  vec4 a = vp * vec4(iA.xyz, 1.), b = ring ? a : vp * vec4(iB.xyz, 1.), c = position.x < 0. ? a : b;
  vec2 pa = a.xy / a.w * uRes * .5, d = b.xy / b.w * uRes * .5 - pa;
  float l = length(d), w = iA.w * uDpr;
  vec2 x = l > 1e-3 ? d / l : vec2(1., 0.);
  // the ring spans the gap between the two fingertips, within reason
  float R = ring ? clamp(iB.x * uPx * uEye.z / a.w, 5. * uDpr, 22. * uDpr) : 0.;
  float pad = R + w * (iB.w == 1. ? 2. : 1.) + 1.;
  vL = vec3(position.x < 0. ? -pad : l + pad, sign(position.y) * pad, l);
  vC = iC; vK = vec4(w, iB.w, R, iB.y);
  vec2 p = pa + x * vL.x + vec2(-x.y, x.x) * vL.y;
  gl_Position = vec4(p / (uRes * .5), ring ? -1. : c.z / c.w, 1.); // the ring is never hidden by what it grabs
}`;
const FRAG = /* glsl */`
${STROKE}
uniform float uGhost, uDpr;
varying vec3 vL; varying vec4 vC, vK;
void main() {
  float r = length(vec2(vL.x - clamp(vL.x, 0., vL.z), vL.y)), w = vK.x, a = vC.a * uGhost;
  if (vK.y > 1.5) gl_FragColor = vec4(vC.rgb, 1.) * max(strokeF(abs(r - vK.z), w, 1.), strokeF(r, 3. * uDpr, 1.) * vK.w) * a;
  else if (vK.y > .5) gl_FragColor = vec4(0., 0., 0., exp(-r * r / (w * w) * 1.5) * a);
  else gl_FragColor = vec4(vC.rgb, 1.) * strokeF(r, w, 1.) * a;
}`;

interface HandAnim { fade: number; contact: number; ring: number; readonly tint: THREE.Color }

/** Both hands: one instanced buffer, rewritten in place each frame. */
export class HandRenderer {
  readonly group = new THREE.Group();
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly buf = new THREE.InstancedInterleavedBuffer(new Float32Array(MARKS_PER_HAND * 2 * STRIDE), STRIDE, 1);
  private readonly data = this.buf.array as Float32Array;
  private readonly materials: THREE.ShaderMaterial[] = [];
  private readonly left: HandAnim = { fade: 0, contact: 0, ring: 0, tint: CYAN_LIGHT.clone().multiplyScalar(1.15) };
  private readonly right: HandAnim = { fade: 0, contact: 0, ring: 0, tint: new THREE.Color(2.2, 2.3, 2.4) };
  private n = 0;
  private readonly mid: Vec3 = { x: 0, y: 0, z: 0 };

  constructor(private readonly u: Uniforms) {
    this.group.name = 'hands';
    const quad = new THREE.PlaneGeometry(1, 1);
    this.geo.index = quad.index;
    this.geo.setAttribute('position', quad.getAttribute('position'));
    this.buf.setUsage(THREE.DynamicDrawUsage);
    ['iA', 'iB', 'iC'].forEach((name, i) => this.geo.setAttribute(name, new THREE.InterleavedBufferAttribute(this.buf, 4, i * 4)));
    // Drawn twice: full strength where visible, a dim ghost where a model is in front. The hand never gets lost.
    [[0.35, THREE.GreaterDepth], [1, THREE.LessEqualDepth]].forEach(([ghost, depthFunc], i) => {
      const mat = new THREE.ShaderMaterial({
        ...HOLO_BLEND, vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide,
        uniforms: { ...u, uGhost: { value: ghost } }, depthFunc: depthFunc as THREE.DepthModes,
      });
      const mesh = new THREE.Mesh(this.geo, mat);
      mesh.frustumCulled = false; mesh.matrixAutoUpdate = false; mesh.renderOrder = 900 + i; mesh.raycast = () => {};
      this.materials.push(mat); this.group.add(mesh);
    });
  }

  update(ctx: FrameContext): void {
    this.n = 0;
    this.one(ctx.tracking.hands.left, this.left, this.u.uMark.value[0], ctx.dt);
    this.one(ctx.tracking.hands.right, this.right, this.u.uMark.value[1], ctx.dt);
    this.geo.instanceCount = this.n;
    this.group.visible = this.n > 0;
    if (this.n > 0) this.buf.needsUpdate = true;
  }

  private one(h: HandState, an: HandAnim, mark: THREE.Vector4, dt: number): void {
    an.fade += ((h.present ? 1 : 0) - an.fade) * damp(h.present ? 14 : 8, dt);
    if (!h.present && an.fade < 0.01) an.fade = 0;
    mark.z = 0;
    if (an.fade === 0 || h.points.length < 21) return;

    const P = h.points, room = this.u.uRoom.value, c = an.tint;
    const line = lerp(0.85, 1.05, room), alpha = an.fade * lerp(0.95, 0.5, room);
    // a soft dark edge keeps the lines readable on skin, white walls and glossy models
    for (let i = 0; i < BONES.length; i += 2) this.mark(P[BONES[i]], P[BONES[i + 1]], 2.6, Kind.Shade, c, alpha * 0.38);
    for (let i = 0; i < BONES.length; i += 2) this.mark(P[BONES[i]], P[BONES[i + 1]], line, Kind.Line, c, alpha * 0.85);
    for (let i = 0; i < 21; i++) this.mark(P[i], P[i], line * (i > 0 && i % 4 === 0 ? 3.3 : 2.5), Kind.Line, c, alpha);

    // The ring closes with the index pinch; other fingers get one only once they touch, or every fist would show it.
    let k = 0;
    for (let i = 3; i >= 0; i--) if (h.pinch[i].down) k = i;
    const down = h.pinch[k].down, near = down ? 1 : h.gesture === 'fist' ? 0 : clamp((h.pinch[0].strength - 0.3) * 2.5);
    an.contact += ((down ? 1 : 0) - an.contact) * damp(down ? 40 : 14, dt);
    an.ring += (near - an.ring) * damp(25, dt);
    if (an.ring > 0.02) {
      const tip = P[4 * k + 8], thumb = P[4], m = this.mid;
      if (k === 0) { m.x = h.pinchPoint.x; m.y = h.pinchPoint.y; m.z = h.pinchPoint.z; }
      else { m.x = (tip.x + thumb.x) / 2; m.y = (tip.y + thumb.y) / 2; m.z = (tip.z + thumb.z) / 2; }
      const o = this.mark(m, m, 0.8, Kind.Ring, c, an.fade * an.ring * lerp(0.7, 1, an.contact));
      this.data[o + 4] = Math.hypot(tip.x - thumb.x, tip.y - thumb.y) / 2; this.data[o + 5] = an.contact;
    }

    // depth cue: a marker on the floor of the room, straight below the palm
    const hx = this.u.uHalf.value.x, hy = this.u.uHalf.value.y, height = clamp((h.palm.y + hy) / (2 * hy));
    if (h.palm.z < 0.2) mark.set(clamp(h.palm.x, -hx, hx), h.palm.z, an.fade * (1 - 0.4 * height), height);
  }

  /** Returns the offset of the instance it wrote. */
  private mark(a: Vec3, b: Vec3, halfWidth: number, kind: Kind, c: THREE.Color, alpha: number): number {
    const d = this.data, o = this.n++ * STRIDE;
    d[o] = a.x; d[o + 1] = a.y; d[o + 2] = a.z; d[o + 3] = halfWidth;
    d[o + 4] = b.x; d[o + 5] = b.y; d[o + 6] = b.z; d[o + 7] = kind;
    d[o + 8] = c.r; d[o + 9] = c.g; d[o + 10] = c.b; d[o + 11] = alpha;
    return o;
  }

  dispose(): void {
    this.geo.dispose();
    for (const m of this.materials) m.dispose();
  }
}
