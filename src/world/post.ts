import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';

const BLUR_X = new THREE.Vector2(1, 0), BLUR_Y = new THREE.Vector2(0, 1);

/**
 * UnrealBloom at half resolution (quarter on low quality), minus its last step: rather than blending back into the
 * multisampled scene buffer (a full-screen MSAA blend plus a second resolve), the glow texture goes to the output pass.
 */
class HoloBloomPass extends UnrealBloomPass {
  scale = 1;
  private readonly high: Record<string, THREE.IUniform>;
  constructor() {
    super(new THREE.Vector2(256, 256), 0.3, 0.55, 0.8);
    this.high = this.highPassUniforms as Record<string, THREE.IUniform>;
    // Holograms are saturated and should glow; a white or metal model under the key light should not.
    this.materialHighPassFilter.fragmentShader = /* glsl */`
      uniform sampler2D tDiffuse; uniform float luminosityThreshold; uniform float smoothWidth; varying vec2 vUv;
      void main() {
        vec3 c = clamp(texture2D(tDiffuse, vUv).rgb, 0., 5.);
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

/** Tone map + sRGB, with glow, edge-only chromatic fringe, vignette and dithering folded into the same full-screen draw. */
class HoloOutputPass extends OutputPass {
  constructor(glow: THREE.Texture) {
    super();
    this.uniforms['tGlow'] = { value: glow };
    this.uniforms['uFringe'] = { value: 0 };
    this.uniforms['uFrame'] = { value: 0 };
    const src = this.material.fragmentShader;
    this.material.fragmentShader = src
      .replace('void main() {', /* glsl */`
        uniform sampler2D tGlow; uniform float uFringe; uniform float uFrame;
        void main() {`)
      .replace('gl_FragColor = texture2D( tDiffuse, vUv );', /* glsl */`
        vec2 q = vUv - .5; float r2 = dot(q, q);
        vec2 off = q * r2 * r2 * uFringe;
        vec3 hdr = vec3(texture2D(tDiffuse, vUv - off).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, vUv + off).b);
        hdr = clamp(hdr, 0., 64.) + texture2D(tGlow, vUv).rgb;
        hdr *= 1. - smoothstep(.16, .62, r2) * .55;
        gl_FragColor = vec4(hdr, 1.);`)
      // Nearly black gradients band badly in 8 bits: add one LSB of triangular noise after the transfer curve.
      .replace(/\}\s*$/, /* glsl */`
        vec2 sd = gl_FragCoord.xy + uFrame;
        float n1 = fract(52.9829189 * fract(dot(sd, vec2(.06711056, .00583715))));
        float n2 = fract(52.9829189 * fract(dot(sd + 47.3, vec2(.00583715, .06711056))));
        gl_FragColor.rgb += (n1 - n2) / 255.;
      }`);
  }
  tick(fringe: number): void {
    this.uniforms['uFringe'].value = fringe;
    this.uniforms['uFrame'].value = (this.uniforms['uFrame'].value + 5.588238) % 64;
  }
}

export class Post {
  private composer: EffectComposer;
  private readonly bloom = new HoloBloomPass();
  private readonly output: HoloOutputPass;
  private readonly scenePass: RenderPass;
  private samples = 4;

  constructor(private readonly renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    this.output = new HoloOutputPass(this.bloom.glow);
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
    if (samples === this.samples && bloomScale === this.bloom.scale) return;
    this.samples = samples; this.bloom.scale = bloomScale;
    this.composer.dispose();
    this.composer = this.build();
  }

  resize(): void {
    const s = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.composer.setSize(s.x, s.y);
  }

  render(dt: number, fringe: number): void {
    this.output.tick(fringe);
    this.composer.render(dt);
  }

  dispose(): void { this.composer.dispose(); this.bloom.dispose(); this.output.dispose(); this.scenePass.dispose(); }
}
