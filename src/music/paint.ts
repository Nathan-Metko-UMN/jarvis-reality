/**
 * Immediate-mode painter for thin screen-space graphics. Coordinates are CSS pixels from the top-left corner of the
 * window, so lines and text keep one size on screen wherever they hang in space. Each kind of mark is ONE instanced
 * draw call, refilled every frame without allocating. Everything carries a faint dark edge: the backdrop may be a
 * bright camera picture.
 */
import * as THREE from 'three';
import type { FrameContext } from '../core/types';
import { smoothstep } from '../core/math';

export type RGB = readonly [number, number, number];
export type Pt = { x: number; y: number };
const linear = (hex: number, gain: number): RGB => { const c = new THREE.Color(hex); return [c.r * gain, c.g * gain, c.b * gain]; };
/** Gains above 1 make up for the filmic tone curve at the end of the pipeline. */
export const WHITE = linear(0xffffff, 1.6), ICE = linear(0xc4f1ff, 2.6), CYAN = linear(0x35e0ff, 1.3), AMBER = linear(0xffb347, 1.4);
export const mixRGB = (a: RGB, b: RGB, t: number, out: [number, number, number]): RGB => {
  out[0] = a[0] + (b[0] - a[0]) * t; out[1] = a[1] + (b[1] - a[1]) * t; out[2] = a[2] + (b[2] - a[2]) * t;
  return out;
};

const MAT: THREE.ShaderMaterialParameters = { transparent: true, depthWrite: false, depthTest: false, premultipliedAlpha: true, side: THREE.DoubleSide };
const OUT = '\n#include <tonemapping_fragment>\n#include <colorspace_fragment>\n';
const TO_NDC = 'uniform vec2 uHalf; vec4 ndc(vec2 p) { return vec4(p.x / uHalf.x - 1., 1. - p.y / uHalf.y, 0., 1.); }';
/** colour of a mark whose edge is at distance 0 (d < 0 inside), with the dark rim outside it */
const INK = /* glsl */`
vec4 ink(float d, vec4 c) {
  float f = fwidth(d) + 1e-5, core = 1. - smoothstep(-.5 * f, .5 * f, d), rim = .34 * exp(-pow(max(d, 0.) / 1.5, 2.));
  return vec4(c.rgb * core, core + (1. - core) * rim) * c.a;
}`;

/** An instanced mesh whose instances are rewritten from scratch each frame. */
class Batch {
  protected n = 0;
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  protected readonly data: Float32Array;
  private readonly buf: THREE.InstancedInterleavedBuffer;
  constructor(base: THREE.BufferGeometry, private readonly stride: number, private readonly cap: number, layout: readonly [string, number][], mat: THREE.ShaderMaterialParameters, order: number) {
    const g = new THREE.InstancedBufferGeometry();
    g.setIndex(base.index); g.setAttribute('position', base.getAttribute('position'));
    this.data = new Float32Array(stride * cap);
    this.buf = new THREE.InstancedInterleavedBuffer(this.data, stride);
    this.buf.setUsage(THREE.DynamicDrawUsage);
    let o = 0;
    for (const [name, size] of layout) { g.setAttribute(name, new THREE.InterleavedBufferAttribute(this.buf, size, o)); o += size; }
    g.instanceCount = 0;
    this.mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ ...MAT, ...mat }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = order;
  }
  begin(): void { this.n = 0; }
  /** offset of the next free instance in `data`, or -1 when full */
  protected next(): number { return this.n < this.cap ? this.n++ * this.stride : -1; }
  end(): void {
    this.mesh.geometry.instanceCount = this.n;
    this.mesh.visible = this.n > 0;
    if (!this.n) return;
    this.buf.clearUpdateRanges(); this.buf.addUpdateRange(0, this.n * this.stride); this.buf.needsUpdate = true;
  }
  dispose(): void { this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
}
const quad = () => new THREE.PlaneGeometry(2, 2);
type Half = { value: THREE.Vector2 };

// ── straight lines ───────────────────────────────────────────────────
class LineBatch extends Batch {
  constructor(uHalf: Half) {
    super(quad(), 9, 320, [['iEnds', 4], ['iColor', 4], ['iW', 1]], {
      uniforms: { uHalf },
      vertexShader: /* glsl */`${TO_NDC} attribute vec4 iEnds, iColor; attribute float iW; varying vec3 vP; varying vec4 vC; varying float vW;
        void main() {
          vec2 a = iEnds.xy, b = iEnds.zw; float l = length(b - a); vec2 t = l > 1e-4 ? (b - a) / l : vec2(1., 0.); float pad = iW + 4.;
          vP = vec3(position.x * (l * .5 + pad), position.y * pad, l * .5); vC = iColor; vW = iW;
          gl_Position = ndc((a + b) * .5 + t * vP.x + vec2(-t.y, t.x) * vP.y);
        }`,
      fragmentShader: /* glsl */`${INK} varying vec3 vP; varying vec4 vC; varying float vW;
        void main() { gl_FragColor = ink(max(abs(vP.y) - vW, abs(vP.x) - vP.z), vC); ${OUT} }`,
    }, 40);
  }
  add(ax: number, ay: number, bx: number, by: number, w: number, c: RGB, a: number): void {
    if (a <= 0.004) return;
    const o = this.next(); if (o < 0) return;
    const d = this.data;
    d[o] = ax; d[o + 1] = ay; d[o + 2] = bx; d[o + 3] = by; d[o + 4] = c[0]; d[o + 5] = c[1]; d[o + 6] = c[2]; d[o + 7] = a; d[o + 8] = w / 2;
  }
}

// ── curves: a line with a standing wave and / or a row of data on it ─
export const ROWS = 3, ROW = 128;
const SEG = 127;
function strip(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry(), pos = new Float32Array((SEG + 1) * 6), idx: number[] = [];
  for (let i = 0; i <= SEG; i++) {
    pos.set([i / SEG, -1, 0, i / SEG, 1, 0], i * 6);
    if (i < SEG) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  }
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setIndex(idx);
  return g;
}
class CurveBatch extends Batch {
  constructor(uHalf: Half, rows: THREE.Texture) {
    super(strip(), 14, 40, [['iEnds', 4], ['iColor', 4], ['iWave', 4], ['iRow', 2]], {
      uniforms: { uHalf, uRows: { value: rows } },
      vertexShader: /* glsl */`${TO_NDC} attribute vec4 iEnds, iColor, iWave; attribute vec2 iRow; uniform sampler2D uRows; varying float vD, vW; varying vec4 vC;
        float off(float t) {
          float d = iWave.x * sin(3.14159265 * iWave.z * t) + iWave.y * sin(3.14159265 * (iWave.z + 1.) * t);
          if (iRow.y != 0.) d += iRow.y * texture2D(uRows, vec2((t * ${ROW - 1}. + .5) / ${ROW}., (iRow.x + .5) / ${ROWS}.)).r;
          return d;
        }
        void main() {
          vec2 a = iEnds.xy, ax = iEnds.zw - a; float l = max(length(ax), 1e-3), t = position.x, e = 1. / ${SEG}.; vec2 T = ax / l, N = vec2(T.y, -T.x);
          vec2 s = normalize(T * 2. * e * l + N * (off(t + e) - off(t - e)));
          vW = iWave.w; vD = position.y * (vW + 4.); vC = iColor;
          gl_Position = ndc(a + ax * t + N * off(t) + vec2(s.y, -s.x) * vD);
        }`,
      fragmentShader: /* glsl */`${INK} varying float vD, vW; varying vec4 vC; void main() { gl_FragColor = ink(abs(vD) - vW, vC); ${OUT} }`,
    }, 38);
  }
  /** Displacement (px, + = up for a line running left to right): a1 sin(n pi t) + a2 sin((n+1) pi t) + scale * row(t) */
  add(ax: number, ay: number, bx: number, by: number, w: number, c: RGB, a: number, a1: number, a2: number, n: number, row: number, scale: number): void {
    if (a <= 0.004) return;
    const o = this.next(); if (o < 0) return;
    const d = this.data;
    d[o] = ax; d[o + 1] = ay; d[o + 2] = bx; d[o + 3] = by; d[o + 4] = c[0]; d[o + 5] = c[1]; d[o + 6] = c[2]; d[o + 7] = a;
    d[o + 8] = a1; d[o + 9] = a2; d[o + 10] = n; d[o + 11] = w / 2; d[o + 12] = row; d[o + 13] = scale;
  }
}

// ── small marks ──────────────────────────────────────────────────────
class MarkBatch extends Batch {
  constructor(uHalf: Half) {
    super(quad(), 11, 128, [['iAt', 4], ['iColor', 4], ['iKind', 3]], {
      uniforms: { uHalf },
      vertexShader: /* glsl */`${TO_NDC} attribute vec4 iAt, iColor; attribute vec3 iKind; varying vec2 vP; varying vec4 vC; varying vec3 vK; varying vec2 vR;
        void main() { vP = position.xy * (iAt.z + iAt.w + 5.); vC = iColor; vK = iKind; vR = iAt.zw; gl_Position = ndc(iAt.xy + vec2(vP.x, -vP.y)); }`,
      // kind: x 0 = diamond, 1 = ring; y = how solid the inside is; z = drawn part of the ring, clockwise from the top
      fragmentShader: /* glsl */`${INK} varying vec2 vP; varying vec4 vC; varying vec3 vK; varying vec2 vR;
        void main() {
          float d = vK.x < .5 ? (abs(vP.x) + abs(vP.y) - vR.x) * .7071 : length(vP) - vR.x;
          vec4 c = ink(abs(d) - vR.y, vC);
          if (vK.z < 1.) c *= step(fract(atan(vP.x, vP.y) / 6.2831853 + 1.), vK.z);
          float f = fwidth(d) + 1e-5, fill = (1. - smoothstep(-.5 * f, .5 * f, d)) * vK.y * vC.a;
          gl_FragColor = c + vec4(vC.rgb, 1.) * fill * (1. - c.a); ${OUT}
        }`,
    }, 42);
  }
  add(x: number, y: number, r: number, w: number, c: RGB, a: number, kind: number, fill: number, part: number): void {
    if (a <= 0.004) return;
    const o = this.next(); if (o < 0) return;
    const d = this.data;
    d[o] = x; d[o + 1] = y; d[o + 2] = r; d[o + 3] = w / 2; d[o + 4] = c[0]; d[o + 5] = c[1]; d[o + 6] = c[2]; d[o + 7] = a; d[o + 8] = kind; d[o + 9] = fill; d[o + 10] = part;
  }
}

// ── text ─────────────────────────────────────────────────────────────
const CHARS = ' ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+-−.,:%/()×·♯♭°?!\'';
const ATLAS = 1024;
/** CSS pixels before scaling */
const SIZES = [13.5, 17] as const;
const SHADOW = 'rgba(0,8,14,.85)';
const HAS_DOM = typeof document !== 'undefined';
/** Glyphs are drawn at exactly their size in device pixels and placed on whole pixels: as sharp as page text. */
class TextBatch extends Batch {
  private readonly index = new Map<number, number>();
  /** per size and glyph: atlas x, y, width, advance (device px) */
  private readonly cell = new Float32Array(CHARS.length * 4 * SIZES.length);
  private readonly canvas: HTMLCanvasElement | null; private readonly tex: THREE.Texture | null;
  private readonly high = [0, 0]; private readonly pad = [0, 0]; private ratio = 0; private scale = 0;
  constructor() {
    const canvas = HAS_DOM ? document.createElement('canvas') : null;
    let tex: THREE.Texture | null = null;
    if (canvas) {
      canvas.width = canvas.height = ATLAS;
      tex = new THREE.CanvasTexture(canvas);
      tex.flipY = false; tex.premultiplyAlpha = true; tex.generateMipmaps = false; tex.minFilter = tex.magFilter = THREE.NearestFilter;
    }
    super(quad(), 12, 420, [['iAt', 4], ['iUv', 4], ['iColor', 4]], {
      uniforms: { uTex: { value: tex }, uBuf: { value: new THREE.Vector2(1, 1) } },
      vertexShader: /* glsl */`attribute vec4 iAt, iUv, iColor; uniform vec2 uBuf; varying vec2 vUv; varying vec4 vC;
        void main() { vec2 q = vec2(position.x, -position.y) * .5 + .5; vUv = mix(iUv.xy, iUv.zw, q) / ${ATLAS}.; vC = iColor; vec2 p = iAt.xy + iAt.zw * q; gl_Position = vec4(p.x / uBuf.x * 2. - 1., 1. - p.y / uBuf.y * 2., 0., 1.); }`,
      fragmentShader: /* glsl */`uniform sampler2D uTex; varying vec2 vUv; varying vec4 vC;
        // Blending happens in linear light, which would fatten the soft edges of light letters.
        void main() { vec4 t = texture2D(uTex, vUv); float k = pow(t.r, 1.5); gl_FragColor = vec4(vC.rgb * k, t.a - t.r + k) * vC.a; ${OUT} }`,
    }, 60);
    this.canvas = canvas; this.tex = tex;
    [...CHARS].forEach((ch, i) => this.index.set(ch.charCodeAt(0), i));
    this.fit(1, 1, 1, 1);
  }
  fit(width: number, height: number, ratio: number, scale: number): void {
    (this.mesh.material.uniforms.uBuf.value as THREE.Vector2).set(Math.floor(width * ratio), Math.floor(height * ratio));
    if (ratio === this.ratio && scale === this.scale) return;
    this.ratio = ratio; this.scale = scale;
    const g = this.canvas?.getContext('2d') ?? null, c = this.cell;
    g?.clearRect(0, 0, ATLAS, ATLAS);
    let x = 0, y = 0;
    SIZES.forEach((size, k) => {
      const px = Math.max(11, Math.round(size * scale * ratio)), // the frame-rate governor may lower the resolution: stay legible
         pad = Math.ceil(4 * ratio), high = Math.ceil(px * 1.3) + pad * 2;
      this.high[k] = high; this.pad[k] = pad;
      if (g) { g.font = `400 ${px}px Bahnschrift, "Segoe UI", system-ui, sans-serif`; g.textBaseline = 'alphabetic'; g.shadowColor = SHADOW; }
      [...CHARS].forEach((ch, i) => {
        const adv = (g ? g.measureText(ch).width : px * 0.5) + 0.4 * ratio, w = Math.ceil(adv) + pad * 2, o = (k * CHARS.length + i) * 4;
        if (x + w > ATLAS) { x = 0; y += high; }
        c[o] = x; c[o + 1] = y; c[o + 2] = w; c[o + 3] = adv;
        if (g) {
          // Only the shadow of a letter drawn off the canvas, then the letter ONCE: repeating it would harden its edges.
          const base = y + pad + px;
          g.fillStyle = '#fff'; g.shadowBlur = 3.2 * ratio; g.shadowOffsetX = ATLAS * 2;
          for (let n = 0; n < 3; n++) g.fillText(ch, x + pad - ATLAS * 2, base);
          g.shadowBlur = g.shadowOffsetX = 0; g.shadowColor = 'transparent'; g.fillText(ch, x + pad, base); g.shadowColor = SHADOW;
        }
        x += w;
      });
      x = 0; y += high;
    });
    if (this.tex) this.tex.needsUpdate = true;
  }
  /** CSS pixels */
  width(s: string, k: number): number {
    let w = 0;
    for (let i = 0; i < s.length; i++) w += this.cell[(k * CHARS.length + (this.index.get(s.charCodeAt(i)) ?? 0)) * 4 + 3];
    return w / this.ratio;
  }
  add(s: string, x: number, y: number, k: number, c: RGB, a: number, align: -1 | 0 | 1): void {
    if (a <= 0.004) return;
    const r = this.ratio, w = align ? (align > 0 ? this.width(s, k) : 0) : this.width(s, k) / 2, top = Math.round(y * r - this.high[k] / 2), pad = this.pad[k], high = this.high[k];
    let pen = (x - w) * r;
    for (let i = 0; i < s.length; i++) {
      const g = this.index.get(s.charCodeAt(i)) ?? 0, q = (k * CHARS.length + g) * 4, cell = this.cell;
      if (g) {
        const o = this.next(); if (o < 0) return;
        const d = this.data;
        d[o] = Math.round(pen) - pad; d[o + 1] = top; d[o + 2] = cell[q + 2]; d[o + 3] = high;
        d[o + 4] = cell[q]; d[o + 5] = cell[q + 1]; d[o + 6] = cell[q] + cell[q + 2]; d[o + 7] = cell[q + 1] + high;
        d[o + 8] = c[0]; d[o + 9] = c[1]; d[o + 10] = c[2]; d[o + 11] = a;
      }
      pen += cell[q + 3];
    }
  }
  override dispose(): void { super.dispose(); this.tex?.dispose(); }
}

// ── specks ───────────────────────────────────────────────────────────
const SPECKS = 512, SP = 10;
/** Ring buffer of particles simulated in the vertex shader; only newly emitted ones are uploaded. */
class Specks {
  readonly mesh: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly data = new Float32Array(SPECKS * SP);
  private readonly buf = new THREE.InterleavedBuffer(this.data, SP);
  private head = 0; private from = -1; private lastDeath = 0;
  constructor(private readonly time: { value: number }, uHalf: Half, uRatio: { value: number }) {
    const g = new THREE.BufferGeometry();
    this.buf.setUsage(THREE.DynamicDrawUsage);
    let o = 0;
    for (const [n, s] of [['position', 2], ['aVel', 2], ['aLife', 3], ['aColor', 3]] as const) { g.setAttribute(n, new THREE.InterleavedBufferAttribute(this.buf, s, o)); o += s; }
    for (let i = 0; i < SPECKS; i++) this.data[i * SP + 4] = -1e3;
    this.mesh = new THREE.Points(g, new THREE.ShaderMaterial({
      ...MAT, uniforms: { uTime: time, uHalf, uRatio },
      vertexShader: /* glsl */`${TO_NDC} attribute vec2 aVel; attribute vec3 aLife, aColor; uniform float uTime, uRatio; varying vec4 vC;
        void main() {
          float t = uTime - aLife.x, k = t / aLife.y;
          if (k < 0. || k >= 1.) { gl_Position = vec4(2., 2., 2., 1.); gl_PointSize = 0.; return; }
          gl_Position = ndc(position.xy + aVel * (1. - exp(-3. * t)) / 3. + vec2(0., 26. * t * t));
          gl_PointSize = (aLife.z + 1.) * uRatio; vC = vec4(aColor, (1. - k) * (1. - k));
        }`,
      fragmentShader: `varying vec4 vC; void main() { float a = smoothstep(1., .55, length(gl_PointCoord * 2. - 1.)) * vC.a; gl_FragColor = vec4(vC.rgb * a, a); ${OUT} }`,
    }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 45; this.mesh.visible = false;
  }
  emit(x: number, y: number, vx: number, vy: number, life: number, size: number, c: RGB): void {
    const o = this.head * SP, d = this.data;
    if (this.from < 0) this.from = this.head;
    d[o] = x; d[o + 1] = y; d[o + 2] = vx; d[o + 3] = vy; d[o + 4] = this.time.value; d[o + 5] = life; d[o + 6] = size; d[o + 7] = c[0]; d[o + 8] = c[1]; d[o + 9] = c[2];
    this.lastDeath = Math.max(this.lastDeath, this.time.value + life);
    this.head = (this.head + 1) % SPECKS;
  }
  end(): void {
    this.mesh.visible = this.time.value < this.lastDeath;
    if (this.from < 0) return;
    this.buf.clearUpdateRanges();
    if (this.head > this.from) this.buf.addUpdateRange(this.from * SP, (this.head - this.from) * SP);
    else { this.buf.addUpdateRange(this.from * SP, (SPECKS - this.from) * SP); if (this.head) this.buf.addUpdateRange(0, this.head * SP); }
    this.buf.needsUpdate = true; this.from = -1;
  }
  dispose(): void { this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
}

// ── light show ───────────────────────────────────────────────────────
const RINGS = 8;
/** Full-screen layer that only exists above effects 0.5: rings from every note, their interference as contour lines,
 *  and the spectrum rising from the lower edge. Silent = black. */
class LightShow {
  readonly mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly rings = Array.from({ length: RINGS }, () => new THREE.Vector4(0, 0, 9, 0)); private slot = 0;
  private readonly bands = new THREE.DataTexture(new Float32Array(64), 64, 1, THREE.RedFormat, THREE.FloatType);
  private amount = 0;
  constructor(uHalf: Half, uTime: { value: number }) {
    this.bands.minFilter = this.bands.magFilter = THREE.LinearFilter;
    this.mesh = new THREE.Mesh(quad() as THREE.PlaneGeometry, new THREE.ShaderMaterial({
      ...MAT, uniforms: { uHalf, uTime, uRing: { value: this.rings }, uBands: { value: this.bands }, uAmount: { value: 0 }, uUnit: { value: 1 } },
      vertexShader: `uniform vec2 uHalf; varying vec2 vP; void main() { vP = vec2(position.x + 1., 1. - position.y) * uHalf; gl_Position = vec4(position.xy, 0., 1.); }`,
      fragmentShader: /* glsl */`
        uniform vec2 uHalf; uniform vec4 uRing[${RINGS}]; uniform sampler2D uBands; uniform float uAmount, uUnit, uTime; varying vec2 vP;
        const vec3 C = vec3(${CYAN.map(v => v.toFixed(3)).join(',')}), W = vec3(${ICE.map(v => v.toFixed(3)).join(',')});
        void main() {
          vec2 p = vP / uUnit; vec3 c = vec3(0.); float field = 0., near = 0.;
          for (int i = 0; i < ${RINGS}; i++) {
            float age = uRing[i].z; if (age > 3.) continue;
            float d = length(p - uRing[i].xy / uUnit), R = age * 460., s = uRing[i].w * exp(-age * 1.7), e = d - R;
            c += mix(C, W, exp(-e * e * .02)) * s * (exp(-e * e * .35) + .16 * exp(-abs(e) * .05) * step(e, 0.));
            float in_ = s * smoothstep(R + 60., R - 60., d) * exp(-d * .0022);
            field += in_ * sin(d * .055 - uTime * 5.); near += in_;
          }
          float k = abs(fract(field * 2.5) - .5), f = fwidth(field * 2.5) + 1e-4;
          c += C * (1. - smoothstep(f * .4, f * 1.4, .5 - k)) * min(1., near) * .55;
          float x = abs(vP.x / uHalf.x - 1.), col = floor(x * 72.), b = texture2D(uBands, vec2((col + .5) / 72., .5)).r;
          float up = (uHalf.y * 2. - vP.y) / (uHalf.y * .85), bar = step(.3, abs(fract(x * 72.) - .5)) ;
          c += mix(C, W, smoothstep(b * .7, b, up)) * (1. - bar) * step(up, b) * (.10 + .8 * pow(up / max(b, .01), 3.)) * smoothstep(.02, .08, b);
          gl_FragColor = vec4(c * uAmount, 0.); ${OUT}
        }`,
    }));
    this.mesh.frustumCulled = false; this.mesh.renderOrder = 30; this.mesh.visible = false;
  }
  ring(x: number, y: number, strength: number): void { this.rings[this.slot].set(x, y, 0, strength); this.slot = (this.slot + 1) % RINGS; }
  update(ctx: FrameContext, unit: number): void {
    for (const r of this.rings) r.z += ctx.dt;
    this.amount = smoothstep(0.5, 1, ctx.settings.effects);
    this.mesh.visible = this.amount > 0;
    if (!this.mesh.visible) return;
    (this.bands.image.data as Float32Array).set(ctx.audio.bands); this.bands.needsUpdate = true;
    const u = this.mesh.material.uniforms;
    u.uAmount.value = this.amount; u.uUnit.value = unit;
  }
  dispose(): void { this.mesh.geometry.dispose(); this.mesh.material.dispose(); this.bands.dispose(); }
}

export class Painter {
  readonly root = new THREE.Group();
  /** window size and the scale of all marks and text (1 at 1280 x 720) */
  w = 1280; h = 720; u = 1;
  /** 0 none, 1 = as designed for the default setting, up to 3: multiplies how many decorative specks fly */
  deco = 1;
  private readonly uHalf: Half = { value: new THREE.Vector2(640, 360) };
  private readonly uTime = { value: 0 }; private readonly uRatio = { value: 1 };
  private readonly rowData = new Float32Array(ROW * ROWS); private readonly rowTex = new THREE.DataTexture(this.rowData, ROW, ROWS, THREE.RedFormat, THREE.FloatType);
  private readonly lines = new LineBatch(this.uHalf); private readonly curves = new CurveBatch(this.uHalf, this.rowTex); private readonly marks = new MarkBatch(this.uHalf);
  private readonly glyphs = new TextBatch(); private readonly specks = new Specks(this.uTime, this.uHalf, this.uRatio); private readonly show = new LightShow(this.uHalf, this.uTime);
  constructor() {
    this.rowTex.minFilter = this.rowTex.magFilter = THREE.LinearFilter;
    this.root.add(this.lines.mesh, this.curves.mesh, this.marks.mesh, this.glyphs.mesh, this.specks.mesh, this.show.mesh);
  }
  begin(ctx: FrameContext, ratio: number): void {
    this.w = ctx.screen.pxWidth; this.h = ctx.screen.pxHeight;
    this.u = 1 + Math.max(0, Math.min(this.w / 1280, this.h / 720) - 1) * 0.55;
    this.uHalf.value.set(this.w / 2, this.h / 2); this.uTime.value = ctx.time; this.uRatio.value = ratio;
    this.deco = ctx.settings.effects / 0.35;
    this.glyphs.fit(this.w, this.h, ratio, this.u); this.show.update(ctx, this.u);
    this.lines.begin(); this.curves.begin(); this.marks.begin(); this.glyphs.begin();
  }
  end(): void { this.lines.end(); this.curves.end(); this.marks.end(); this.glyphs.end(); this.specks.end(); }

  /** widths and radii are in design pixels: they grow with the window */
  line(ax: number, ay: number, bx: number, by: number, width: number, c: RGB, a = 1): void { this.lines.add(ax, ay, bx, by, width * this.u, c, a); }
  curve(ax: number, ay: number, bx: number, by: number, width: number, c: RGB, a: number, a1: number, a2 = 0, n = 1, row = 0, scale = 0): void { this.curves.add(ax, ay, bx, by, width * this.u, c, a, a1, a2, n, row, scale); }
  /** 128 values for curves; call rowsChanged() after writing */
  readonly rows = Array.from({ length: ROWS }, (_, i) => this.rowData.subarray(i * ROW, (i + 1) * ROW));
  rowsChanged(): void { this.rowTex.needsUpdate = true; }
  diamond(x: number, y: number, r: number, c: RGB, a = 1, fill = 0): void { this.marks.add(x, y, r * this.u, 1.4 * this.u, c, a, 0, fill, 1); }
  ring(x: number, y: number, r: number, c: RGB, a = 1, part = 1, width = 1.4, fill = 0): void { this.marks.add(x, y, r * this.u, width * this.u, c, a, 1, fill, part); }
  /** y is the vertical middle. align -1 = starts at x, 0 = centred, 1 = ends at x. big: 17 px instead of 13.5 */
  text(s: string, x: number, y: number, c: RGB, a = 1, align: -1 | 0 | 1 = 0, big = false): void { this.glyphs.add(s, x, y, big ? 1 : 0, c, a, align); }
  textWidth(s: string, big = false): number { return this.glyphs.width(s, big ? 1 : 0); }
  /** a few tiny specks flying off a point; `n` counts for the default effects setting */
  burst(x: number, y: number, n: number, speed: number, c: RGB): void {
    for (let k = Math.round(Math.min(n * this.deco, 60)); k > 0; k--) {
      const a = Math.random() * 6.283, v = speed * this.u * (0.25 + 0.75 * Math.random());
      this.specks.emit(x, y, Math.cos(a) * v, Math.sin(a) * v, 0.35 + Math.random() * 0.45, (0.9 + Math.random()) * this.u, c);
    }
  }
  /** light show only: a ring travelling out from a sound */
  ripple(x: number, y: number, strength: number): void { this.show.ring(x, y, strength); }
  dispose(): void {
    this.lines.dispose(); this.curves.dispose(); this.marks.dispose(); this.glyphs.dispose(); this.specks.dispose(); this.show.dispose(); this.rowTex.dispose();
    this.root.clear();
  }
}
