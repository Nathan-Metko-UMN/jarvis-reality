import * as THREE from 'three';
import type { Vec3 } from '../core/types';
import { clamp } from '../core/math';
import { COMMON, FRAG_COMMON, HOLO_BLEND, type Uniforms } from './shared';

export const MAX_PULSES = 48;
const PARTICLES = 40;
const LIFE = 1.5;
/** origin.xyz + birth time, colour.rgb + strength */
const STRIDE = 8;

const RING_VERT = /* glsl */`
${COMMON}
attribute vec4 iOrigin, iColor;
varying vec2 vQ; varying vec4 vCol; varying float vAge;
void main() {
  float age = (uTime - iOrigin.w) / ${LIFE.toFixed(2)};
  vAge = age; vCol = iColor; vQ = position.xy * 2.;
  float s = (.22 + .75 * iColor.w) * step(0., age) * step(age, 1.);
  gl_Position = projectionMatrix * viewMatrix * vec4(iOrigin.xyz + vec3(vQ * s, 0.), 1.);
  if (s == 0.) gl_Position = vec4(2., 2., 2., 1.);
}`;
const RING_FRAG = /* glsl */`
${FRAG_COMMON}
varying vec2 vQ; varying vec4 vCol; varying float vAge;
void main() {
  float r = length(vQ); if (r > 1.) discard;
  float f = fwidth(vQ.x), a = atan(vQ.y, vQ.x) / TAU;
  float t = 1. - pow(1. - vAge, 3.), fade = (1. - vAge) * (1. - vAge);
  float R = .96 * t, R2 = .66 * t;
  float I = strokeF(abs(r - R), .0055 * (1. - vAge) + .0015, f) * 1.3;
  I += step(r, R) * exp(-(R - r) * 14.) * .10;
  I += strokeF(abs(r - R2), .006, f) * step(.45, fract(a * 9. + vAge * .4)) * .9;
  I += step(.75, fract(a * 60.)) * step(abs(r - R2 - .045), .02) * .35;
  float flash = exp(-r * r * 60.) * pow(1. - vAge, 9.);
  gl_FragColor = vec4((vCol.rgb * I * fade + mix(vCol.rgb, vec3(1.), .5) * flash * 1.5) * (.45 + .75 * vCol.w), 0.);
}`;

const SPARK_VERT = /* glsl */`
${COMMON}
attribute vec4 aDir;              // unit direction + speed factor
attribute vec4 iOrigin, iColor;
varying vec4 vCol;
void main() {
  float age = uTime - iOrigin.w, t = age / ${LIFE.toFixed(2)};
  if (t < 0. || t > 1.) { gl_Position = vec4(2., 2., 2., 1.); gl_PointSize = 0.; vCol = vec4(0.); return; }
  float v = (.6 + 2.6 * iColor.w) * aDir.w;
  vec3 p = iOrigin.xyz + aDir.xyz * v * (1. - exp(-age * 3.2)) / 3.2;
  p.y -= .16 * age * age;
  vec4 mv = viewMatrix * vec4(p, 1.);
  gl_Position = projectionMatrix * mv;
  float px = (.010 + .014 * aDir.w) * (1. - .6 * t) * uPx * uEye.z / max(.2, -mv.z);
  gl_PointSize = clamp(px, 1.5, 48.);
  float I = (1. - t) * (1. - t) * min(1., px * px / 2.25) * (.6 + .8 * iColor.w);
  vCol = vec4(mix(iColor.rgb, vec3(1.), .55 * exp(-age * 9.)) * I, 1.);
}`;
const SPARK_FRAG = /* glsl */`
varying vec4 vCol;
void main() {
  float r = length(gl_PointCoord - .5) * 2.;
  float a = exp(-r * r * 4.) * (1. - r * r);
  if (a <= 0.) discard;
  gl_FragColor = vec4(vCol.rgb * a * 2., 0.);
}`;

/** Ring buffer of pulses. All motion happens in the vertex shaders; triggering one just writes a small slice. */
export class Pulses {
  readonly group = new THREE.Group();
  private readonly ringBuf: THREE.InstancedInterleavedBuffer;
  private readonly sparkBuf: THREE.InterleavedBuffer;
  private readonly ringGeo = new THREE.InstancedBufferGeometry();
  private readonly sparkGeo = new THREE.BufferGeometry();
  private readonly materials: THREE.ShaderMaterial[];
  private readonly color = new THREE.Color();
  private next = 0;
  private until = -1;

  constructor(private readonly u: Uniforms) {
    this.group.name = 'pulses';
    this.group.visible = false;
    const quad = new THREE.PlaneGeometry(1, 1);
    this.ringGeo.index = quad.index;
    this.ringGeo.setAttribute('position', quad.getAttribute('position'));
    this.ringBuf = new THREE.InstancedInterleavedBuffer(new Float32Array(MAX_PULSES * STRIDE), STRIDE, 1);
    this.ringGeo.instanceCount = MAX_PULSES;

    const n = MAX_PULSES * PARTICLES, dir = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const k = i % PARTICLES, y = 1 - (2 * (k + 0.5)) / PARTICLES, a = k * 2.39996 + Math.floor(i / PARTICLES) * 1.3;
      const s = Math.sqrt(1 - y * y);
      dir.set([Math.cos(a) * s, y, Math.sin(a) * s * 0.8, 0.35 + 0.65 * ((i * 0.6180339) % 1)], i * 4);
    }
    this.sparkBuf = new THREE.InterleavedBuffer(new Float32Array(n * STRIDE), STRIDE);
    this.sparkGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    this.sparkGeo.setAttribute('aDir', new THREE.BufferAttribute(dir, 4));
    for (const [geo, buf] of [[this.ringGeo, this.ringBuf], [this.sparkGeo, this.sparkBuf]] as const) {
      buf.setUsage(THREE.DynamicDrawUsage);
      (buf.array as Float32Array).fill(-99);
      geo.setAttribute('iOrigin', new THREE.InterleavedBufferAttribute(buf, 4, 0));
      geo.setAttribute('iColor', new THREE.InterleavedBufferAttribute(buf, 4, 4));
    }
    this.materials = [
      new THREE.ShaderMaterial({ ...HOLO_BLEND, uniforms: u, vertexShader: RING_VERT, fragmentShader: RING_FRAG }),
      new THREE.ShaderMaterial({ ...HOLO_BLEND, uniforms: u, vertexShader: SPARK_VERT, fragmentShader: SPARK_FRAG }),
    ];
    const objects = [new THREE.Mesh(this.ringGeo, this.materials[0]), new THREE.Points(this.sparkGeo, this.materials[1])];
    objects.forEach((o, i) => {
      o.frustumCulled = false; o.matrixAutoUpdate = false; o.renderOrder = 700 + i; o.raycast = () => {};
      this.group.add(o);
    });
  }

  trigger(at: Vec3, strength: number, hex: number): void {
    const i = this.next, now = this.u.uTime.value, c = this.color.setHex(hex), s = clamp(strength);
    this.next = (i + 1) % MAX_PULSES;
    this.until = now + LIFE;
    this.group.visible = true;
    const write = (d: Float32Array, o: number) => {
      d[o] = at.x; d[o + 1] = at.y; d[o + 2] = at.z; d[o + 3] = now;
      d[o + 4] = c.r; d[o + 5] = c.g; d[o + 6] = c.b; d[o + 7] = s;
    };
    write(this.ringBuf.array as Float32Array, i * STRIDE);
    const sparks = this.sparkBuf.array as Float32Array, first = i * PARTICLES * STRIDE;
    for (let k = 0; k < PARTICLES; k++) write(sparks, first + k * STRIDE);
    this.sparkBuf.addUpdateRange(first, PARTICLES * STRIDE);
    this.ringBuf.needsUpdate = this.sparkBuf.needsUpdate = true;
  }

  update(): void { if (this.group.visible && this.u.uTime.value > this.until) this.group.visible = false; }

  dispose(): void {
    this.ringGeo.dispose(); this.sparkGeo.dispose();
    for (const m of this.materials) m.dispose();
  }
}
