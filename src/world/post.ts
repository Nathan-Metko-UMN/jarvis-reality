import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { BACKDROP_GLSL, type Backdrop } from './backdrop';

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
    this.high = Object.assign(this.highPassUniforms as Record<string, THREE.IUniform>, backdrop);
    // Holograms are saturated and should glow; a white or metal model under the key light should not.
    // The camera picture never glows: its share of the light is taken out first.
    this.materialHighPassFilter.fragmentShader = /* glsl */`
      uniform sampler2D tDiffuse; uniform float luminosityThreshold; uniform float smoothWidth; varying vec2 vUv;
      ${BACKDROP_GLSL}
      void main() {
        vec3 c = texture2D(tDiffuse, vUv).rgb;
        if (uAr > 0.) c -= backdrop(vUv * 2. - 1.) * uAr;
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
    const src = this.material.fragmentShader;
    this.material.fragmentShader = src
      .replace('void main() {', /* glsl */`
        uniform sampler2D tGlow; uniform float uGlow, uAr, uFrame;
        void main() {`)
      .replace('gl_FragColor = texture2D( tDiffuse, vUv );', /* glsl */`
        vec2 q = vUv - .5; float r2 = dot(q, q);
        vec3 hdr = min(texture2D(tDiffuse, vUv).rgb, 64.);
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
  tick(glow: boolean): void {
    this.uniforms['uGlow'].value = glow ? 1 : 0;
    this.uniforms['uFrame'].value = (this.uniforms['uFrame'].value + 5.588238) % 64;
  }
}

export class Post {
  private composer: EffectComposer;
  private readonly bloom: HoloBloomPass;
  private readonly output: HoloOutputPass;
  private readonly scenePass: RenderPass;
  private samples = 4;

  constructor(private readonly renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, backdrop: Backdrop) {
    this.bloom = new HoloBloomPass(backdrop.uniforms);
    this.output = new HoloOutputPass(this.bloom.glow, backdrop.uniforms.uAr);
    this.scenePass = new RenderPass(scene, camera);
    this.composer = this.build();
  }

  private build(): EffectComposer {
    const size = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    // MSAA with HDR needs a multisampled half-float target; depth is only needed while drawing, so it is not resolved.
    const target = new THREE.WebGLRenderTarget(size.x, size.y, {
      type: THREE.HalfFloatType, samples: this.samples, stencilBuffer: false, resolveDepthBuffer: false,
    });
    const c = new EffectComposer(this.renderer, target);
    c.setPixelRatio(1); // sizes below are in device pixels already
    c.addPass(this.scenePass); c.addPass(this.bloom); c.addPass(this.output);
    return c;
  }

  configure(samples: number, bloomScale: number, strength: number): void {
    this.bloom.strength = strength;
    this.bloom.enabled = strength > 0;
    if (samples === this.samples && bloomScale === this.bloom.scale) return;
    this.samples = samples; this.bloom.scale = bloomScale;
    this.composer.dispose();
    this.composer = this.build();
  }

  resize(): void {
    const s = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.composer.setSize(s.x, s.y);
  }

  render(dt: number): void {
    this.output.tick(this.bloom.enabled);
    this.composer.render(dt);
  }

  dispose(): void { this.composer.dispose(); this.bloom.dispose(); this.output.dispose(); this.scenePass.dispose(); }
}
