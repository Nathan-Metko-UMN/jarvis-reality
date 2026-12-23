import * as THREE from 'three';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { Backdrop } from './backdrop';
import { HDR } from './shared';

const BLUR_X = new THREE.Vector2(1, 0), BLUR_Y = new THREE.Vector2(0, 1);

/**
 * UnrealBloom at half resolution (quarter on low quality), minus its last step: rather than blending back into the
 * multisampled scene buffer (a full-screen MSAA blend plus a second resolve), the glow texture goes to the output pass.
 */
class HoloBloomPass extends UnrealBloomPass {
  scale = 1;
  private readonly high: Record<string, THREE.IUniform>;
  constructor(backdrop: Backdrop['uniforms']) {
    super(new THREE.Vector2(256, 256), 0.1, 0.55, 0.8);
    for (const t of [this.renderTargetBright, ...this.renderTargetsHorizontal, ...this.renderTargetsVertical]) Object.assign(t.texture, { format: HDR.format, type: HDR.type });
    this.high = Object.assign(this.highPassUniforms as Record<string, THREE.IUniform>, backdrop);
    // Holograms are saturated and should glow; a white or metal model under the key light should not.
    // The camera picture never glows: its share of the light is taken out first.
    this.materialHighPassFilter.fragmentShader = /* glsl */`
      uniform sampler2D tDiffuse, uGraded; uniform float luminosityThreshold, smoothWidth, uAr; varying vec2 vUv;
      void main() {
        vec3 c = texture2D(tDiffuse, vUv).rgb;
        if (uAr > 0.) c -= texture2D(uGraded, vUv).rgb * uAr;
        c = clamp(c, 0., 5.);
        float hi = max(c.r, max(c.g, c.b)), lo = min(c.r, min(c.g, c.b));
        float v = hi * mix(.40, 1.25, smoothstep(.15, .75, 1. - lo / max(hi, 1e-4)));
        gl_FragColor = vec4(c * smoothstep(luminosityThreshold, luminosityThreshold + smoothWidth, v), 1.);
      }`;
    this.high['smoothWidth'].value = 1.3;
  }
  get glow(): THREE.Texture { return this.renderTargetsHorizontal[0].texture; }

  override setSize(w: number, h: number): void { super.setSize(Math.max(64, w * this.scale), Math.max(64, h * this.scale)); }

  override render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget): void {
    const quad = this._fsQuad, auto = renderer.autoClear;
    renderer.autoClear = false; // every target is fully overwritten
    const draw = (m: THREE.Material, target: THREE.WebGLRenderTarget) => { quad.material = m; renderer.setRenderTarget(target); quad.render(renderer); };
    this.high['tDiffuse'].value = read.texture;
    this.high['luminosityThreshold'].value = this.threshold;
    draw(this.materialHighPassFilter, this.renderTargetBright);
    let input = this.renderTargetBright;
    for (let i = 0; i < this.nMips; i++) {
      const m = this.separableBlurMaterials[i], un = m.uniforms;
      un['colorTexture'].value = input.texture; un['direction'].value = BLUR_X;
      draw(m, this.renderTargetsHorizontal[i]);
      un['colorTexture'].value = this.renderTargetsHorizontal[i].texture; un['direction'].value = BLUR_Y;
      draw(m, this.renderTargetsVertical[i]);
      input = this.renderTargetsVertical[i];
    }
    const cu = this.compositeMaterial.uniforms;
    cu['bloomStrength'].value = this.strength; cu['bloomRadius'].value = this.radius;
    draw(this.compositeMaterial, this.renderTargetsHorizontal[0]);
    renderer.autoClear = auto;
  }
}
interface HoloBloomPass { _fsQuad: { material: THREE.Material; render(r: THREE.WebGLRenderer): void } } // missing from @types/three

/** Tone map + sRGB, with glow, the room's vignette and dithering folded into the same full-screen draw. */
class HoloOutputPass extends OutputPass {
  constructor(glow: THREE.Texture, ar: THREE.IUniform<number>) {
    super();
    this.uniforms['tGlow'] = { value: glow };
    this.uniforms['uGlow'] = { value: 1 };
    this.uniforms['uAr'] = ar;
    this.uniforms['uFrame'] = { value: 0 };
    this.uniforms['uTexel'] = { value: new THREE.Vector2() };
    this.uniforms['uSmooth'] = { value: 0 };
    const src = this.material.fragmentShader;
    this.material.fragmentShader = src
      .replace('void main() {', /* glsl */`
        uniform sampler2D tGlow; uniform float uGlow, uAr, uFrame, uSmooth; uniform vec2 uTexel;
        float bright(vec3 c) { float l = dot(c, vec3(.3, .6, .1)); return l / (l + .4); }
        /** Stands in for multisampling at a tenth of its price: softens steps in brightness along their own direction (after FXAA). */
        vec3 smoothed(vec3 c) {
          float m = bright(c);
          float a = bright(texture2D(tDiffuse, vUv + uTexel * vec2(-.5, -.5)).rgb), b = bright(texture2D(tDiffuse, vUv + uTexel * vec2(.5, -.5)).rgb);
          float d = bright(texture2D(tDiffuse, vUv + uTexel * vec2(-.5, .5)).rgb), e = bright(texture2D(tDiffuse, vUv + uTexel * vec2(.5, .5)).rgb);
          float lo = min(m, min(min(a, b), min(d, e))), hi = max(m, max(max(a, b), max(d, e)));
          if (hi - lo < max(.05, hi * .15)) return c;
          vec2 dir = vec2((d + e) - (a + b), (a + d) - (b + e));
          dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + .03 * (a + b + d + e) + .01), -6., 6.) * uTexel;
          vec3 near = .5 * (texture2D(tDiffuse, vUv - dir * .1667).rgb + texture2D(tDiffuse, vUv + dir * .1667).rgb);
          vec3 wide = near * .5 + .25 * (texture2D(tDiffuse, vUv - dir * .5).rgb + texture2D(tDiffuse, vUv + dir * .5).rgb);
          float w = bright(wide);
          return w < lo || w > hi ? near : wide; // reached past the edge into something else
        }
        void main() {`)
      .replace('gl_FragColor = texture2D( tDiffuse, vUv );', /* glsl */`
        vec2 q = vUv - .5; float r2 = dot(q, q);
        vec3 hdr = min(texture2D(tDiffuse, vUv).rgb, 64.);
        if (uSmooth > 0.) hdr = min(smoothed(hdr), 64.);
        if (uGlow > 0.) hdr += texture2D(tGlow, vUv).rgb;
        hdr *= 1. - smoothstep(.16, .62, r2) * .55 * (1. - uAr); // the camera picture brings its own
        gl_FragColor = vec4(hdr, 1.);`)
      // Nearly black gradients band badly in 8 bits: add one LSB of triangular noise after the transfer curve.
      .replace(/\}\s*$/, /* glsl */`
        vec2 sd = gl_FragCoord.xy + uFrame;
        float n1 = fract(52.9829189 * fract(dot(sd, vec2(.06711056, .00583715))));
        float n2 = fract(52.9829189 * fract(dot(sd + 47.3, vec2(.00583715, .06711056))));
        gl_FragColor.rgb += (n1 - n2) / 255.;
      }`);
  }
  tick(glow: boolean, smooth: boolean, size: THREE.Vector2): void {
    this.uniforms['uSmooth'].value = smooth ? 1 : 0;
    (this.uniforms['uTexel'].value as THREE.Vector2).set(1 / size.x, 1 / size.y);
    this.uniforms['uGlow'].value = glow ? 1 : 0;
    this.uniforms['uFrame'].value = (this.uniforms['uFrame'].value + 5.588238) % 64;
  }
}

/** Scene -> multisampled HDR target -> glow -> tone-mapped canvas. */
export class Post {
  private target: THREE.WebGLRenderTarget;
  private readonly bloom: HoloBloomPass;
  private readonly output: HoloOutputPass;
  private readonly size = new THREE.Vector2();
  private samples = 0;
  private smooth = false;

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly scene: THREE.Scene, private readonly camera: THREE.Camera, private readonly backdrop: Backdrop) {
    this.bloom = new HoloBloomPass(backdrop.uniforms);
    this.output = new HoloOutputPass(this.bloom.glow, backdrop.uniforms.uAr);
    this.output.renderToScreen = true;
    this.target = this.build();
  }

  private build(): THREE.WebGLRenderTarget {
    const s = this.renderer.getDrawingBufferSize(this.size);
    // Depth is only needed while drawing, so it is not resolved.
    return new THREE.WebGLRenderTarget(s.x, s.y, { ...HDR, samples: this.samples, resolveDepthBuffer: false });
  }

  /** smooth: soften edges in the output pass, for when there is no multisampling */
  configure(samples: number, smooth: boolean, bloomScale: number, strength: number): void {
    this.smooth = smooth;
    this.bloom.strength = strength;
    this.bloom.enabled = strength > 0;
    if (samples !== this.samples) { this.samples = samples; this.target.dispose(); this.target = this.build(); }
    if (bloomScale !== this.bloom.scale) { this.bloom.scale = bloomScale; this.resize(); }
  }

  resize(): void {
    const s = this.renderer.getDrawingBufferSize(this.size);
    this.target.setSize(s.x, s.y); this.bloom.setSize(s.x, s.y);
  }

  render(): void {
    const r = this.renderer;
    this.backdrop.render(r);
    r.setRenderTarget(this.target);
    r.render(this.scene, this.camera);
    if (this.bloom.enabled) this.bloom.render(r, this.target, this.target);
    this.output.tick(this.bloom.enabled, this.smooth, this.size);
    this.output.render(r, this.target, this.target, 0, false);
  }

  dispose(): void { this.target.dispose(); this.bloom.dispose(); this.output.dispose(); }
}
