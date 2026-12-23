/**
 * Immediate-mode hologram painter shared by everything in music mode: text, reticles, glow lines and sparks are
 * each ONE instanced draw call, refilled every frame without allocating.
 */
import * as THREE from 'three';
import type { AudioAnalysis, FrameContext, Vec3 } from '../core/types';

export type RGB = readonly [number, number, number];
const linear = (hex: number): RGB => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
export const CYAN = linear(0x35e0ff), AMBER = linear(0xffb347), ICE = linear(0xd2f6ff), BLUE = linear(0x1f6dff),
  RED = linear(0xff4538), MAGENTA = linear(0xff4fc3), DIM = linear(0x2a7f99);
export const AMBER_HEX = 0xffb347, CYAN_HEX = 0x35e0ff;
export const mixRGB = (a: RGB, b: RGB, t: number, out: [number, number, number]): RGB => {
  out[0] = a[0] + (b[0] - a[0]) * t; out[1] = a[1] + (b[1] - a[1]) * t; out[2] = a[2] + (b[2] - a[2]) * t;
  return out;
};

const HEAT: readonly RGB[] = [CYAN, linear(0x5a7dff), linear(0xd63cf0), linear(0xff6a4a), AMBER];
/** 0 cyan .. violet .. magenta .. 1 amber. Goes round the colour wheel: mixing cyan straight into amber is grey. */
export const heat = (t: number, out: [number, number, number]): RGB => {
  const x = Math.min(0.9999, Math.max(0, t)) * 4, i = Math.floor(x);
  return mixRGB(HEAT[i], HEAT[i + 1], x - i, out);
};

export const GLOW: THREE.ShaderMaterialParameters = {
  transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
};
/** shared by vertex shaders */
export const VERT = /* glsl */`
#define TAU 6.2831853
const vec3 CYAN = vec3(${CYAN.map(v => v.toFixed(4)).join(',')});
const vec3 AMBER = vec3(${AMBER.map(v => v.toFixed(4)).join(',')});
const vec3 ICE = vec3(${ICE.map(v => v.toFixed(4)).join(',')});
const vec3 BLUE = vec3(${BLUE.map(v => v.toFixed(4)).join(',')});
const vec3 RED = vec3(${RED.map(v => v.toFixed(4)).join(',')});
${HEAT.map((c, i) => `const vec3 H${i} = vec3(${c.map(v => v.toFixed(4)).join(',')});`).join('\n')}
float sat(float x) { return clamp(x, 0., 1.); }
vec3 heat(float t) { t = clamp(t, 0., 1.) * 4.;
  return t < 1. ? mix(H0, H1, t) : t < 2. ? mix(H1, H2, t - 1.) : t < 3. ? mix(H2, H3, t - 2.) : mix(H3, H4, t - 3.); }
float hash(float n) { return fract(sin(n * 127.1) * 43758.5453); }
/** push a view-space point sideways so a strip always faces the camera */
vec3 expand(vec3 p, vec3 tangent, float offset) { vec3 s = cross(tangent, p); float l = length(s); return l < 1e-6 ? p : p + s / l * offset; }
`;
/** shared by fragment shaders */
export const GLSL = /* glsl */`${VERT}
/** anti-aliased line of half width w at distance d, never thinner than a pixel */
float stroke(float d, float w) { float f = fwidth(d) + 1e-6; float ww = max(w, f * .6); return (1. - smoothstep(ww - f * .6, ww + f * .6, abs(d))) * min(1., w / ww * 1.4); }
`;
export const OUT = /* glsl */`
#include <tonemapping_fragment>
#include <colorspace_fragment>
`;

/** An instanced mesh whose instances are rewritten from scratch each frame. */
class Batch {
  n = 0;
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  readonly data: Float32Array;
  private readonly buf: THREE.InstancedInterleavedBuffer;
  constructor(base: THREE.BufferGeometry, readonly stride: number, readonly cap: number, layout: [string, number][],
    mat: THREE.ShaderMaterialParameters, order: number) {
    const g = new THREE.InstancedBufferGeometry();
    g.setIndex(base.index); g.setAttribute('position', base.getAttribute('position'));
    this.data = new Float32Array(stride * cap);
    this.buf = new THREE.InstancedInterleavedBuffer(this.data, stride);
    this.buf.setUsage(THREE.DynamicDrawUsage);
    let o = 0;
    for (const [name, size] of layout) { g.setAttribute(name, new THREE.InterleavedBufferAttribute(this.buf, size, o)); o += size; }
    g.instanceCount = 0;
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ ...GLOW, ...mat }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = order;
  }
  begin(): void { this.n = 0; }
  /** index of the next free instance in `data`, or -1 when full */
  next(): number { return this.n < this.cap ? this.n++ * this.stride : -1; }
  end(): void {
    this.mesh.geometry.instanceCount = this.n;
    this.mesh.visible = this.n > 0;
    if (!this.n) return;
    this.buf.clearUpdateRanges(); this.buf.addUpdateRange(0, this.n * this.stride); this.buf.needsUpdate = true;
  }
  dispose(): void { this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
}

const quad = () => new THREE.PlaneGeometry(2, 2);

// ── text ─────────────────────────────────────────────────────────────
const CHARS = ' ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+-.,:%/()<>=×·♯→←↑↓∞°~!?#&\'"|_*';
const COLS = 16, CW = 80, CH = 112, FONT = 78;
const HAS_DOM = typeof document !== 'undefined';

class TextBatch extends Batch {
  private readonly index = new Map<number, number>();
  private readonly adv = new Float32Array(CHARS.length).fill(0.5);
  private readonly tex: THREE.Texture | null;
  constructor() {
    const rows = Math.ceil(CHARS.length / COLS);
    let tex: THREE.Texture | null = null;
    const adv: number[] = [];
    if (HAS_DOM) {
      const c = document.createElement('canvas'); c.width = COLS * CW; c.height = rows * CH;
      const g = c.getContext('2d')!;
      g.font = `400 ${FONT}px Bahnschrift, "Segoe UI", sans-serif`;
      g.fillStyle = '#fff'; g.textBaseline = 'alphabetic'; g.textAlign = 'center';
      [...CHARS].forEach((ch, i) => {
        g.fillText(ch, (i % COLS + 0.5) * CW, Math.floor(i / COLS) * CH + CH * 0.76);
        adv.push(g.measureText(ch).width / CH);
      });
      tex = new THREE.CanvasTexture(c);
      tex.minFilter = THREE.LinearMipmapLinearFilter; tex.anisotropy = 4;
    }
    super(quad(), 11, 900, [['iPos', 3], ['iSize', 2], ['iCell', 2], ['iColor', 4]], {
      uniforms: { uTex: { value: tex }, uGrid: { value: new THREE.Vector2(COLS, rows) } },
      vertexShader: /* glsl */`
        attribute vec3 iPos; attribute vec2 iSize, iCell; attribute vec4 iColor; uniform vec2 uGrid;
        varying vec2 vUv; varying vec4 vC;
        void main() {
          vC = iColor; vec2 q = position.xy * .5 + .5;
          vUv = vec2(iCell.x + q.x, uGrid.y - 1. - iCell.y + q.y) / uGrid;
          gl_Position = projectionMatrix * viewMatrix * vec4(iPos + vec3(position.xy * .5 * iSize, 0.), 1.);
        }`,
      fragmentShader: /* glsl */`
        uniform sampler2D uTex; varying vec2 vUv; varying vec4 vC;
        void main() { float a = texture2D(uTex, vUv, -.6).a; gl_FragColor = vec4(vC.rgb, a * vC.a); ${OUT} }`,
    }, 60);
    this.tex = tex;
    [...CHARS].forEach((ch, i) => { this.index.set(ch.codePointAt(0)!, i); if (adv[i]) this.adv[i] = adv[i]; });
  }
  width(s: string, h: number): number {
    let w = 0;
    for (let i = 0; i < s.length; i++) w += this.adv[this.index.get(s.charCodeAt(i)) ?? 0];
    return w * h;
  }
  /** h = line height in world units. align -1 left, 0 centre, 1 right. y is the vertical middle. */
  write(s: string, x: number, y: number, z: number, h: number, c: RGB, a = 1, align: -1 | 0 | 1 = 0, track = 0): void {
    if (a <= 0.004) return;
    const w = this.width(s, h) + track * h * (s.length - 1), cw = (h * CW) / CH;
    let cx = align < 0 ? x : align > 0 ? x - w : x - w / 2;
    for (let i = 0; i < s.length; i++) {
      const k = this.index.get(s.charCodeAt(i)) ?? 0, adv = this.adv[k] * h;
      if (k !== 0) {
        const o = this.next(); if (o < 0) return;
        const d = this.data;
        d[o] = cx + adv / 2; d[o + 1] = y; d[o + 2] = z; d[o + 3] = cw; d[o + 4] = h;
        d[o + 5] = k % COLS; d[o + 6] = Math.floor(k / COLS);
        d[o + 7] = c[0]; d[o + 8] = c[1]; d[o + 9] = c[2]; d[o + 10] = a;
      }
      cx += adv + track * h;
    }
  }
  override dispose(): void { super.dispose(); this.tex?.dispose(); }
}

// ── reticles ─────────────────────────────────────────────────────────
class ReticleBatch extends Batch {
  constructor(time: { value: number }) {
    super(quad(), 12, 96, [['iPos', 3], ['iR', 1], ['iColor', 4], ['iKind', 4]], {
      uniforms: { uTime: time },
      vertexShader: /* glsl */`
        attribute vec3 iPos; attribute float iR; attribute vec4 iColor, iKind;
        varying vec2 vP; varying vec4 vC, vK;
        void main() { vP = position.xy * 1.5; vC = iColor; vK = iKind;
          gl_Position = projectionMatrix * viewMatrix * vec4(iPos + vec3(vP * iR, 0.), 1.); }`,
      // kind: x progress arc 0..1 (<0 = none), y dashed inner ring, z centre glow, w ring weight
      fragmentShader: /* glsl */`
        ${GLSL} uniform float uTime; varying vec2 vP; varying vec4 vC, vK;
        void main() {
          float r = length(vP), a = atan(vP.x, vP.y);
          float v = stroke(r - .82, .012) * vK.w;
          v += exp(-pow((r - .82) * 9., 2.)) * .16 * vK.w;
          if (vK.y > 0.) {
            float seg = step(.35, fract((a / TAU + uTime * .11) * 12.));
            v += stroke(r - .64, .016) * seg * .8 * vK.y;
            float seg2 = step(.72, fract((a / TAU - uTime * .07) * 3.));
            v += stroke(r - .96, .02) * seg2 * vK.y;
          }
          if (vK.x >= 0.) {
            float t = fract(a / TAU + 1.), on = step(t, vK.x);
            v += stroke(r - 1.08, .055) * (on * 1.5 + .12);
            vec2 tip = vec2(sin(vK.x * TAU), cos(vK.x * TAU)) * 1.08;
            v += exp(-dot(vP - tip, vP - tip) * 90.) * 1.6 * step(.01, vK.x);
          }
          v += vK.z * (exp(-r * r * 26.) * 1.5 + exp(-r * r * 5.) * .22);
          v *= smoothstep(1.5, 1.2, max(abs(vP.x), abs(vP.y)));
          gl_FragColor = vec4(mix(vC.rgb, ICE, sat(v - 1.) * .6) * max(v, 0.), vC.a);
          ${OUT}
        }`,
    }, 50);
  }
  add(p: Vec3, r: number, c: RGB, a: number, progress = -1, dash = 0, glow = 0, ring = 1): void {
    if (a <= 0.004) return;
    const o = this.next(); if (o < 0) return;
    const d = this.data;
    d[o] = p.x; d[o + 1] = p.y; d[o + 2] = p.z; d[o + 3] = r; d[o + 4] = c[0]; d[o + 5] = c[1]; d[o + 6] = c[2]; d[o + 7] = a;
    d[o + 8] = progress; d[o + 9] = dash; d[o + 10] = glow; d[o + 11] = ring;
  }
}

// ── glow lines ───────────────────────────────────────────────────────
class LineBatch extends Batch {
  constructor() {
    super(quad(), 11, 420, [['iA', 3], ['iB', 3], ['iColor', 4], ['iW', 1]], {
      vertexShader: /* glsl */`
        ${VERT} attribute vec3 iA, iB; attribute vec4 iColor; attribute float iW; varying vec3 vP; varying vec4 vC;
        void main() {
          vec3 a = (viewMatrix * vec4(iA, 1.)).xyz, b = (viewMatrix * vec4(iB, 1.)).xyz;
          float len = length(b - a); vec3 t = (b - a) / max(len, 1e-5);
          vec3 p = mix(a, b, position.x * .5 + .5) + t * position.x * iW;
          float half_ = .5 * len / iW;
          vP = vec3(position.x * (half_ + 1.), position.y, half_); vC = iColor;
          gl_Position = projectionMatrix * vec4(expand(p, t, position.y * iW), 1.);
        }`,
      fragmentShader: /* glsl */`
        ${GLSL} varying vec3 vP; varying vec4 vC;
        void main() {
          float r = length(vec2(max(abs(vP.x) - vP.z, 0.), vP.y)), v = stroke(r, .16) + exp(-r * r * 7.) * .3 * max(1. - r, 0.);
          gl_FragColor = vec4(vC.rgb * max(v, 0.), vC.a); ${OUT}
        }`,
    }, 40);
  }
  /** w = half width of the glow; the bright core is about a sixth of it */
  add(ax: number, ay: number, az: number, bx: number, by: number, bz: number, w: number, c: RGB, a: number): void {
    if (a <= 0.004) return;
    const o = this.next(); if (o < 0) return;
    const d = this.data;
    d[o] = ax; d[o + 1] = ay; d[o + 2] = az; d[o + 3] = bx; d[o + 4] = by; d[o + 5] = bz;
    d[o + 6] = c[0]; d[o + 7] = c[1]; d[o + 8] = c[2]; d[o + 9] = a; d[o + 10] = w;
  }
}

// ── sparks ───────────────────────────────────────────────────────────
const SPARKS = 2048, SP = 12;
/** Ring buffer of particles simulated in the vertex shader; only newly emitted ones are uploaded. */
class Sparks {
  readonly mesh: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly data = new Float32Array(SPARKS * SP);
  private readonly buf = new THREE.InterleavedBuffer(this.data, SP);
  private head = 0; private from = -1; private lastDeath = 0;
  constructor(private readonly time: { value: number }, px: { value: number }) {
    const g = new THREE.BufferGeometry();
    this.buf.setUsage(THREE.DynamicDrawUsage);
    let o = 0;
    for (const [n, s] of [['position', 3], ['aVel', 3], ['aLife', 3], ['aColor', 3]] as const) { g.setAttribute(n, new THREE.InterleavedBufferAttribute(this.buf, s, o)); o += s; }
    for (let i = 0; i < SPARKS; i++) this.data[i * SP + 6] = -1e3;
    this.mesh = new THREE.Points(g, new THREE.ShaderMaterial({
      ...GLOW, uniforms: { uTime: time, uPx: px },
      vertexShader: /* glsl */`
        attribute vec3 aVel, aLife, aColor; uniform float uTime, uPx; varying vec3 vC;
        void main() {
          float t = uTime - aLife.x, k = t / aLife.y;
          if (k < 0. || k >= 1.) { gl_Position = vec4(2., 2., 2., 1.); gl_PointSize = 0.; return; }
          vec3 p = position + aVel * (1. - exp(-2.6 * t)) / 2.6;
          p.y -= .12 * t * t;
          vec4 v = viewMatrix * vec4(p, 1.);
          gl_Position = projectionMatrix * v;
          float s = aLife.z * uPx / max(.2, -v.z) * (1. - k * .6);
          gl_PointSize = clamp(s, 1.5, 40.);
          vC = aColor * (1. - k) * (1. - k) * 1.8 * min(1., s / 1.5);
        }`,
      fragmentShader: /* glsl */`
        varying vec3 vC;
        void main() { vec2 q = gl_PointCoord * 2. - 1.; float r = dot(q, q); if (r > 1.) discard;
          gl_FragColor = vec4(vC * (exp(-r * 7.) + .25 * (1. - r)), 1.); ${OUT} }`,
    }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 45; this.mesh.visible = false;
  }
  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, c: RGB): void {
    const o = this.head * SP, d = this.data;
    if (this.from < 0) this.from = this.head;
    d[o] = x; d[o + 1] = y; d[o + 2] = z; d[o + 3] = vx; d[o + 4] = vy; d[o + 5] = vz;
    d[o + 6] = this.time.value; d[o + 7] = life; d[o + 8] = size; d[o + 9] = c[0]; d[o + 10] = c[1]; d[o + 11] = c[2];
    this.lastDeath = Math.max(this.lastDeath, this.time.value + life);
    this.head = (this.head + 1) % SPARKS;
  }
  burst(p: Vec3, n: number, speed: number, life: number, size: number, c: RGB): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283, u = Math.random() * 2 - 1, s = speed * (0.3 + 0.7 * Math.random()), q = Math.sqrt(1 - u * u);
      this.emit(p.x, p.y, p.z, Math.cos(a) * q * s, Math.sin(a) * q * s, u * s * 0.7, life * (0.5 + 0.5 * Math.random()), size * (0.6 + Math.random() * 0.7), c);
    }
  }
  flush(): void {
    this.mesh.visible = this.time.value < this.lastDeath;
    if (this.from < 0) return;
    this.buf.clearUpdateRanges();
    if (this.head > this.from) this.buf.addUpdateRange(this.from * SP, (this.head - this.from) * SP);
    else { this.buf.addUpdateRange(this.from * SP, (SPARKS - this.from) * SP); if (this.head) this.buf.addUpdateRange(0, this.head * SP); }
    this.buf.needsUpdate = true; this.from = -1;
  }
  dispose(): void { this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
}

// ── audio textures ───────────────────────────────────────────────────
export function dataTex(w: number, h: number, data = new Float32Array(w * h)): THREE.DataTexture {
  const t = new THREE.DataTexture(data, w, h, THREE.RedFormat, THREE.FloatType);
  t.minFilter = t.magFilter = THREE.LinearFilter; t.needsUpdate = true;
  return t;
}

export class Painter {
  readonly root = new THREE.Group();
  readonly uTime = { value: 0 };
  /** device pixels covered by one world unit at distance 1 */
  readonly uPx = { value: 1000 };
  readonly text = new TextBatch();
  readonly ret = new ReticleBatch(this.uTime);
  readonly line = new LineBatch();
  readonly sparks = new Sparks(this.uTime, this.uPx);
  readonly bands = dataTex(64, 1);
  readonly wave = dataTex(512, 1);
  readonly uBands = { value: this.bands }; readonly uWave = { value: this.wave };
  /** jumps to 1 on each beat, decays */
  beat = 0;
  constructor() { this.root.add(this.text.mesh, this.ret.mesh, this.line.mesh, this.sparks.mesh); }
  begin(c: FrameContext, a: AudioAnalysis, camera: THREE.PerspectiveCamera, pixelRatio: number): void {
    this.uTime.value = c.time;
    this.uPx.value = camera.projectionMatrix.elements[5] * c.screen.pxHeight * pixelRatio * 0.5;
    (this.bands.image.data as Float32Array).set(a.bands); this.bands.needsUpdate = true;
    // Drawn as strings and rings: keep the motion of the wave, drop the hiss.
    const src = a.waveform, dst = this.wave.image.data as Float32Array;
    let y = 0, y2 = 0;
    for (let i = 0; i < 512; i++) { y += ((src[i] ?? 0) - y) * 0.16; y2 += (y - y2) * 0.16; dst[i] = y2; }
    this.wave.needsUpdate = true;
    this.beat = a.beat ? 1 : this.beat * Math.exp(-c.dt * 6);
    this.text.begin(); this.ret.begin(); this.line.begin();
  }
  end(): void { this.text.end(); this.ret.end(); this.line.end(); this.sparks.flush(); }
  dispose(): void {
    this.text.dispose(); this.ret.dispose(); this.line.dispose(); this.sparks.dispose(); this.bands.dispose(); this.wave.dispose();
  }
}
