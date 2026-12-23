import * as THREE from 'three';
import type { Vec3 } from '../core/types';
import { clamp, smoothstep } from '../core/math';
import { COMMON, HOLO_BLEND, STROKE, type Uniforms } from './shared';

const MAX_PULSES = 24, SPECKS = 32, LIFE = 0.9;
/** origin.xyz + birth time, colour.rgb + strength, show (0..1 light show, see trigger) */
const STRIDE = 9;

const AGE = /* glsl */`
attribute vec4 iOrigin, iColor; attribute float iShow;
float age() { return (uTime - iOrigin.w) / (${LIFE.toFixed(2)} * (1. + iShow)); }
`;
const RING_VERT = /* glsl */`
${COMMON}${AGE}
varying vec2 vQ; varying vec4 vCol; varying vec2 vT;
void main() {
  float t = age(), size = (.10 + .30 * iColor.w) * (1. + 4. * iShow);
  vT = vec2(t, iShow); vCol = iColor; vQ = position.xy * 2.;
  gl_Position = t < 0. || t > 1. ? vec4(2., 2., 2., 1.) : projectionMatrix * viewMatrix * vec4(iOrigin.xyz + vec3(vQ * size, 0.), 1.);
}`;
const RING_FRAG = /* glsl */`
${STROKE}
varying vec2 vQ; varying vec4 vCol; varying vec2 vT;
void main() {
  float r = length(vQ), R = .97 * (1. - pow(1. - vT.x, 3.)), fade = (1. - vT.x) * (1. - vT.x);
  float I = strokeF(abs(r - R), .001, fwidth(vQ.x) * 1.4);
  I += vT.y * step(r, R) * exp(-(R - r) * 30.) * .28;        // the shockwave of the full light show
  gl_FragColor = vec4(vCol.rgb * I * fade * vCol.a, 0.);
}`;
const SPECK_VERT = /* glsl */`
${COMMON}${AGE}
attribute vec4 aDir;              // unit direction + speed factor
varying float vI;
void main() {
  float t = age(), s = t * ${LIFE.toFixed(2)};
  vI = (1. - t) * (1. - t);
  if (t < 0. || t > 1.) { gl_Position = vec4(2., 2., 2., 1.); gl_PointSize = 0.; return; }
  vec3 p = iOrigin.xyz + aDir.xyz * aDir.w * (.35 + .8 * iColor.w) * (1. + 2. * iShow) * (1. - exp(-s * 4.)) / 4.;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.);
  gl_PointSize = (2. + aDir.w + 2. * iShow) * uDpr;
}`;
const SPECK_FRAG = /* glsl */`
varying float vI;
void main() { gl_FragColor = vec4(vec3(1.5) * smoothstep(.5, .2, length(gl_PointCoord - .5)) * vI, 0.); }`;

/** Ring buffer of pulses. All motion happens in the vertex shaders; triggering one just writes a small slice. */
export class Pulses {
  readonly group = new THREE.Group();
  /** settings.effects */
  effects = 0.35;
  private readonly ringBuf = new THREE.InstancedInterleavedBuffer(new Float32Array(MAX_PULSES * STRIDE), STRIDE, 1);
  private readonly speckBuf = new THREE.InterleavedBuffer(new Float32Array(MAX_PULSES * SPECKS * STRIDE), STRIDE);
  private readonly ringGeo = new THREE.InstancedBufferGeometry();
  private readonly speckGeo = new THREE.BufferGeometry();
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
    this.ringGeo.instanceCount = MAX_PULSES;

    const n = MAX_PULSES * SPECKS, dir = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      // van der Corput order: the first few specks of a pulse already point all around
      const k = i % SPECKS; let y = 0;
      for (let b = k, f = 0.5; b > 0; b >>= 1, f /= 2) y += (b & 1) * f;
      const a = k * 2.39996 + Math.floor(i / SPECKS) * 1.3; y = 1 - 2 * (y + 0.5 / SPECKS);
      const s = Math.sqrt(1 - y * y);
      dir.set([Math.cos(a) * s, y, Math.sin(a) * s, 0.35 + 0.65 * ((i * 0.6180339) % 1)], i * 4);
    }
    this.speckGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    this.speckGeo.setAttribute('aDir', new THREE.BufferAttribute(dir, 4));
    for (const [geo, buf] of [[this.ringGeo, this.ringBuf], [this.speckGeo, this.speckBuf]] as const) {
      buf.setUsage(THREE.DynamicDrawUsage);
      (buf.array as Float32Array).fill(-99);
      geo.setAttribute('iOrigin', new THREE.InterleavedBufferAttribute(buf, 4, 0));
      geo.setAttribute('iColor', new THREE.InterleavedBufferAttribute(buf, 4, 4));
      geo.setAttribute('iShow', new THREE.InterleavedBufferAttribute(buf, 1, 8));
    }
    this.materials = [
      new THREE.ShaderMaterial({ ...HOLO_BLEND, uniforms: u, vertexShader: RING_VERT, fragmentShader: RING_FRAG }),
      new THREE.ShaderMaterial({ ...HOLO_BLEND, uniforms: u, vertexShader: SPECK_VERT, fragmentShader: SPECK_FRAG }),
    ];
    const objects = [new THREE.Mesh(this.ringGeo, this.materials[0]), new THREE.Points(this.speckGeo, this.materials[1])];
    objects.forEach((o, i) => {
      o.frustumCulled = false; o.matrixAutoUpdate = false; o.renderOrder = 700 + i; o.raycast = () => {};
      this.group.add(o);
    });
  }

  trigger(at: Vec3, strength: number, hex: number): void {
    const fx = this.effects;
    if (fx <= 0) return;
    const i = this.next, now = this.u.uTime.value, c = this.color.setHex(hex), s = clamp(strength);
    const show = smoothstep(0.8, 1, fx) * s, specks = Math.ceil(SPECKS * fx * (0.25 + 0.75 * s) * (0.5 + 0.5 * fx));
    this.next = (i + 1) % MAX_PULSES;
    this.until = Math.max(this.until, now + LIFE * (1 + show));
    this.group.visible = true;
    const write = (d: Float32Array, o: number, birth: number, level: number) => {
      d[o] = at.x; d[o + 1] = at.y; d[o + 2] = at.z; d[o + 3] = birth;
      d[o + 4] = c.r; d[o + 5] = c.g; d[o + 6] = c.b; d[o + 7] = level; d[o + 8] = show;
    };
    write(this.ringBuf.array as Float32Array, i * STRIDE, now, s);
    const first = i * SPECKS * STRIDE;
    for (let k = 0; k < SPECKS; k++) write(this.speckBuf.array as Float32Array, first + k * STRIDE, k < specks ? now : -99, s);
    this.speckBuf.addUpdateRange(first, SPECKS * STRIDE);
    this.ringBuf.needsUpdate = this.speckBuf.needsUpdate = true;
  }

  update(): void { if (this.group.visible && this.u.uTime.value > this.until) this.group.visible = false; }

  dispose(): void {
    this.ringGeo.dispose(); this.speckGeo.dispose();
    for (const m of this.materials) m.dispose();
  }
}
