import {
  AdditiveBlending, BufferAttribute, BufferGeometry, CanvasTexture, Color, Group, LinearFilter, Mesh, MeshBasicMaterial, PlaneGeometry, ShaderMaterial, SRGBColorSpace, Vector2, Vector3,
} from 'three';
import type { ScreenInfo, Vec3 } from '../core/types';
import { clamp, damp } from '../core/math';
import { worldHalf } from './interaction';
import type { Model } from './model';
import { AMBER, CYAN } from './shaders';

const additive = { transparent: true, depthWrite: false, blending: AdditiveBlending } as const;
const tmp = new Vector3();
const TAIL = /* glsl */`
#include <tonemapping_fragment>
#include <colorspace_fragment>`;

/** 8 corners x 3 strokes, each a screen-space ribbon expanded in the vertex shader. */
function bracketGeometry(): BufferGeometry {
  const corner: number[] = [], axis: number[] = [], end: number[] = [], index: number[] = [];
  for (let c = 0; c < 8; c++) for (let a = 0; a < 3; a++) {
    const s = [c & 1 ? 1 : -1, c & 2 ? 1 : -1, c & 4 ? 1 : -1], d = [0, 0, 0], b = corner.length / 3;
    d[a] = -s[a];
    for (const [t, side] of [[0, -1], [0, 1], [1, -1], [1, 1]]) { corner.push(...s); axis.push(...d); end.push(t, side); }
    index.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(corner), 3));
  g.setAttribute('aAxis', new BufferAttribute(new Float32Array(axis), 3));
  g.setAttribute('aEnd', new BufferAttribute(new Float32Array(end), 2));
  g.setIndex(index);
  return g;
}
const BRACKET_VERT = /* glsl */`
attribute vec3 aAxis; attribute vec2 aEnd;
uniform vec3 uHalf; uniform vec2 uPx; uniform float uLen, uWidth;
varying float vT;
void main() {
  vec3 p = position * uHalf, q = p + aAxis * min(vec3(uLen), uHalf * .8);
  vec4 a = projectionMatrix * modelViewMatrix * vec4(p, 1.), b = projectionMatrix * modelViewMatrix * vec4(q, 1.);
  vec2 d = (b.xy / b.w - a.xy / a.w) * uPx;
  d = length(d) > 1e-3 ? normalize(d) : vec2(1., 0.);
  vec4 c = mix(a, b, aEnd.x);
  // extend past the corner by half a width so the three strokes join cleanly
  c.xy += (vec2(-d.y, d.x) * aEnd.y + d * (aEnd.x * 2. - 1.) * .5) * uWidth / uPx * c.w;
  vT = aEnd.x;
  gl_Position = c;
}`;
const BRACKET_FRAG = /* glsl */`
uniform vec3 uColor; uniform float uAlpha;
varying float vT;
void main() { gl_FragColor = vec4(uColor * uAlpha * (1. - .55 * vT), 1.); ${TAIL} }`;

/** Flat dial under the selected model. */
const RING_VERT = /* glsl */`varying vec2 vP; void main() { vP = position.xy * 2.; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`;
const RING_FRAG = /* glsl */`
uniform float uTime, uAlpha; uniform vec3 uCyan, uAmber;
varying vec2 vP;
const float TAU = 6.2831853;
float band(float r, float at, float w, float f) { return 1. - smoothstep(w - f * .5, w + f, abs(r - at)); }
void main() {
  float r = length(vP), f = fwidth(r) + 1e-5, a = atan(vP.y, vP.x) / TAU + .5;
  if (r > 1.) discard;
  float fa = min(.5, fwidth(vP.x) + fwidth(vP.y)) ;
  float a1 = fract(a + uTime * .02), a2 = fract(a - uTime * .045), a3 = fract(a + uTime * .09);
  float line = band(r, .80, .004, f);
  float ticks = band(r, .855, .025, f) * step(.72, fract(a1 * 90.)) * .8 + band(r, .865, .042, f) * step(.94, fract(a1 * 15.));
  float arcs = band(r, .74, .012, f) * step(fract(a2 * 3.), .62);
  float amber = band(r, .955, .008, f) * step(fract(a3 * 2.), .22);
  float inner = band(r, .60, .003, f) * step(.5, fract(a2 * 60.));
  float glow = exp(-abs(r - .80) * 16.) * .13 + smoothstep(.80, .1, r) * .035;
  vec3 c = uCyan * (line + ticks + arcs * .85 + inner * .6 + glow) + uAmber * amber * 1.1;
  gl_FragColor = vec4(c * uAlpha, 1.); ${TAIL}
}`;

/** Screen-facing progress dial, used for loading and for the delete countdown. */
const DIAL_FRAG = /* glsl */`
uniform float uTime, uAlpha, uProgress; uniform vec3 uColor;
varying vec2 vP;
const float TAU = 6.2831853;
float band(float r, float at, float w, float f) { return 1. - smoothstep(w - f * .5, w + f, abs(r - at)); }
void main() {
  float r = length(vP), f = fwidth(r) + 1e-5;
  if (r > 1.) discard;
  float a = fract(.5 - atan(vP.x, -vP.y) / TAU);
  float done = 1. - smoothstep(uProgress - .003, uProgress + .003, a);
  float c = band(r, .78, .010, f) * .30;
  c += band(r, .78, .050, f) * done;
  c += band(r, .90, .016, f) * step(.6, fract(a * 48.)) * (.20 + .8 * done);
  c += band(r, .62, .008, f) * step(fract(a * 3. - uTime * .7), .55) * .8;
  c += exp(-abs(r - .78) * 13.) * .16 * (.3 + done);
  gl_FragColor = vec4(uColor, min(1., c * uAlpha)); ${TAIL}
}`;

export class Dial {
  readonly mesh: Mesh;
  private readonly material: ShaderMaterial;
  constructor(color: Color, plane: PlaneGeometry) {
    this.material = new ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uAlpha: { value: 0 }, uProgress: { value: 0 }, uColor: { value: color } },
      vertexShader: RING_VERT, fragmentShader: DIAL_FRAG, depthTest: false, depthWrite: false, transparent: true, // not additive: it has to stay red on a bright model
    });
    this.mesh = new Mesh(plane, this.material);
    this.mesh.renderOrder = 60; this.mesh.visible = false;
  }
  /** progress null = hide */
  update(progress: number | null, at: Vec3 | null, size: number, time: number, dt: number): void {
    const u = this.material.uniforms;
    u.uAlpha.value += ((progress === null ? 0 : 1) - u.uAlpha.value) * damp(12, dt);
    u.uTime.value = time;
    if (progress !== null) u.uProgress.value = progress;
    if (at) { this.mesh.position.set(at.x, at.y, at.z); this.mesh.scale.setScalar(size); }
    this.mesh.visible = u.uAlpha.value > 0.01;
  }
  dispose() { this.material.dispose(); }
}

const LABEL_W = 1024, LABEL_H = 256;
/** Pixels taken by the button column on the right, as ui/style.css lays it out: 5.9 rem wide, --edge away from the side, plus a little air. */
const toolbar = (s: ScreenInfo) => 7.1 * clamp(8 + Math.min(0.0047 * s.pxWidth, 0.0083 * s.pxHeight), 14, 32) + 0.036 * s.pxWidth;

/** Floating name tag. One canvas, redrawn only when its text changes. */
class Label {
  readonly mesh: Mesh;
  private readonly canvas = document.createElement('canvas');
  private readonly texture: CanvasTexture;
  private readonly material: MeshBasicMaterial;
  private text = '';
  alpha = 0;
  constructor() {
    this.canvas.width = LABEL_W; this.canvas.height = LABEL_H;
    this.texture = new CanvasTexture(this.canvas);
    this.texture.colorSpace = SRGBColorSpace;
    this.texture.anisotropy = 4; this.texture.minFilter = LinearFilter; this.texture.generateMipmaps = false;
    this.material = new MeshBasicMaterial({ map: this.texture, depthTest: false, ...additive });
    // origin at the lower left, where the leader line starts
    this.mesh = new Mesh(new PlaneGeometry(1, LABEL_H / LABEL_W).translate(0.5, LABEL_H / LABEL_W / 2, 0), this.material);
    this.mesh.renderOrder = 61; this.mesh.visible = false;
  }
  set(name: string, detail: string, tag: string): void {
    const key = `${name}\n${detail}\n${tag}`;
    if (key === this.text) return;
    this.text = key;
    const c = this.canvas.getContext('2d')!;
    c.clearRect(0, 0, LABEL_W, LABEL_H);
    c.lineWidth = 3; c.strokeStyle = '#35e0ff'; c.fillStyle = '#35e0ff';
    c.beginPath(); c.moveTo(8, 248); c.lineTo(96, 160); c.lineTo(1000, 160); c.stroke();
    c.beginPath(); c.arc(8, 248, 6, 0, 7); c.fill();
    c.fillRect(960, 153, 40, 7);
    const font = '"Bahnschrift","Segoe UI",sans-serif';
    c.textBaseline = 'alphabetic';
    c.fillStyle = '#e4fbff';
    let size = 74;
    do c.font = `600 ${size}px ${font}`; while (c.measureText(name).width > 890 && --size > 44);
    let shown = name;
    while (shown.length > 4 && c.measureText(shown).width > 890) shown = `${shown.slice(0, -2).trimEnd()}…`;
    c.fillText(shown, 104, 134);
    c.font = `400 44px ${font}`; c.fillStyle = '#7fe9ff';
    c.fillText(detail, 104, 216);
    if (tag) { c.fillStyle = '#ffb347'; c.textAlign = 'right'; c.fillText(tag, 1000, 216); c.textAlign = 'left'; }
    this.texture.needsUpdate = true;
  }
  update(visible: boolean, dt: number): void {
    this.alpha += ((visible ? 1 : 0) - this.alpha) * damp(visible ? 9 : 16, dt);
    this.mesh.visible = this.alpha > 0.01;
    this.material.color.setScalar(this.alpha);
  }
  dispose() { this.texture.dispose(); this.material.dispose(); this.mesh.geometry.dispose(); }
}

interface Frame { mesh: Mesh; material: ShaderMaterial; model: Model | null; alpha: number }

const nf = new Intl.NumberFormat('en-US');
const measure = (n: number) => (n >= 1000 ? nf.format(Math.round(n)) : String(Number(n.toPrecision(3))));

export function detailText(m: Model): string {
  const s = m.asset.size, u = m.asset.unit;
  return `${nf.format(m.asset.triangles)} tris   ${measure(s.x)} × ${measure(s.y)} × ${measure(s.z)}${u ? ` ${u}` : ''}`;
}

/** Everything drawn around models: corner brackets, base dial, name tag, progress dials. */
export class Decor {
  readonly group = new Group();
  private readonly plane = new PlaneGeometry(1, 1);
  private readonly brackets = bracketGeometry();
  private readonly frames: Frame[] = [];
  private readonly ring: Mesh;
  private readonly ringMat: ShaderMaterial;
  private readonly label = typeof document === 'undefined' ? null : new Label();
  readonly deleting: Dial;
  readonly loading: Dial;
  private ringFor: Model | null = null;

  constructor() {
    this.ringMat = new ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uAlpha: { value: 0 }, uCyan: { value: CYAN }, uAmber: { value: AMBER } },
      vertexShader: RING_VERT, fragmentShader: RING_FRAG, side: 2, ...additive,
    });
    this.ring = new Mesh(this.plane, this.ringMat);
    this.ring.rotation.x = -Math.PI / 2; this.ring.visible = false; this.ring.renderOrder = 5;
    this.deleting = new Dial(new Color(0xff3a1c), this.plane);
    this.loading = new Dial(CYAN, this.plane);
    this.group.add(this.ring, this.deleting.mesh, this.loading.mesh);
    if (this.label) this.group.add(this.label.mesh);
  }

  private frameFor(m: Model): Frame {
    let f = this.frames.find((x) => x.model === m) ?? this.frames.find((x) => !x.model);
    if (!f) {
      const material = new ShaderMaterial({
        uniforms: { uHalf: { value: new Vector3() }, uPx: { value: new Vector2(960, 540) }, uLen: { value: 0.2 }, uWidth: { value: 2 }, uColor: { value: new Color() }, uAlpha: { value: 0 } },
        vertexShader: BRACKET_VERT, fragmentShader: BRACKET_FRAG, side: 2, ...additive,
      });
      const mesh = new Mesh(this.brackets, material);
      mesh.frustumCulled = false; mesh.renderOrder = 20;
      f = { mesh, material, model: null, alpha: 0 };
      this.frames.push(f); this.group.add(mesh);
    }
    f.model = m;
    return f;
  }

  update(models: readonly Model[], selected: Model | null, eye: Vec3, screen: ScreenInfo, time: number, dt: number): void {
    for (const m of models) if ((m.hovered || m.held) && m.grabbable) this.frameFor(m);
    for (const f of this.frames) {
      const m = f.model;
      if (!m) continue;
      const on = (m.hovered || m.held > 0) && m.grabbable && models.includes(m);
      f.alpha += ((on ? 1 : 0) - f.alpha) * damp(on ? 16 : 10, dt);
      f.mesh.visible = f.alpha > 0.01;
      if (!f.mesh.visible) { f.model = null; continue; }
      f.mesh.position.copy(m.position); f.mesh.quaternion.copy(m.quaternion);
      const u = f.material.uniforms, open = 0.05 + (1 - f.alpha) * 0.22;
      const h = u.uHalf.value as Vector3;
      h.copy(m.half).multiplyScalar(m.size).addScalar(open);
      u.uLen.value = 0.08 + 0.22 * Math.min(h.x, Math.max(h.y, h.z));
      u.uAlpha.value = f.alpha * (m.held ? 1 : 0.6);
      (u.uColor.value as Color).copy(m.held ? AMBER : CYAN);
      (u.uPx.value as Vector2).set(screen.pxWidth / 2, screen.pxHeight / 2);
      u.uWidth.value = (m.held ? 2.6 : 2) * Math.max(1, screen.pxHeight / 1080);
    }

    const sel = selected && selected.grabbable ? selected : null;
    if (sel) this.ringFor = sel;
    const a = this.ringMat.uniforms.uAlpha;
    a.value += ((sel ? 0.8 : 0) - a.value) * damp(8, dt);
    this.ringMat.uniforms.uTime.value = time;
    this.ring.visible = a.value > 0.01 && this.ringFor !== null;
    const r = this.ringFor;
    if (r && this.ring.visible) {
      const wh = worldHalf(r, tmp);
      this.ring.position.set(r.position.x, r.position.y - wh.y - 0.07, r.position.z);
      this.ring.scale.setScalar(2.5 * Math.min(Math.hypot(wh.x, wh.z) * 0.8 + 0.12, 4));
    }

    if (this.label) {
      if (sel) this.label.set(sel.name, detailText(sel), sel.asset.parts.length > 1 ? `${nf.format(sel.asset.parts.length)} parts` : '');
      this.label.update(sel !== null, dt);
      if (r && this.label.mesh.visible) {
        const wh = worldHalf(r, tmp), away = Math.max(0.5, (eye.z - r.position.z) / 6), width = 0.5 * screen.height * away;
        // keep the tag inside the picture: anchor at the upper right corner, slide left near the edge
        const side = (toolbar(screen) * screen.width) / screen.pxWidth, left = eye.x + (0.05 - screen.width / 2 - eye.x) * away;
        const edge = Math.max(left, eye.x + (screen.width / 2 - side - eye.x) * away - width), top = eye.y + (0.4 * screen.height - eye.y) * away - width * 0.25; // below the buttons at the top
        this.label.mesh.position.set(Math.min(r.position.x + wh.x * 0.55, edge), Math.min(r.position.y + wh.y + 0.04, top), r.position.z);
        this.label.mesh.scale.setScalar(width);
      }
    }
  }

  dispose(): void {
    this.plane.dispose(); this.brackets.dispose(); this.ringMat.dispose();
    for (const f of this.frames) f.material.dispose();
    this.deleting.dispose(); this.loading.dispose(); this.label?.dispose();
    this.group.removeFromParent();
  }
}
