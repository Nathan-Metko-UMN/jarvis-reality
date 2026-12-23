import * as THREE from 'three';
import type { ScreenInfo, ViewName } from '../core/types';
import { clamp } from '../core/math';
import { coverSize } from '../core/projection';

const FADE_SECONDS = 0.4;
/** Shared with the renderer: the picture is un-tone-mapped with it so that the output pass gives it back unchanged. */
export const EXPOSURE = 1.05;

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Half the screen as a fraction of the cover-fitted picture; the shader's version of core `coverSize`. */
export function coverFit(videoW: number, videoH: number, s: ScreenInfo, out: THREE.Vector2): THREE.Vector2 {
  const c = coverSize(videoW, videoH, s);
  return out.set(s.width / 2 / c.width, s.height / 2 / c.height);
}

/** `backdrop(ndc)` = scene light of the camera view at that screen position. The bloom pass subtracts the same light. */
export const BACKDROP_GLSL = /* glsl */`
uniform sampler2D uVideo; uniform vec2 uFit; uniform float uPicture, uAr, uDim;
/** Exact inverse of three's ACESFilmicToneMapping. */
vec3 untone(vec3 c) {
  const mat3 IN = mat3(.59719, .07600, .02840, .35458, .90834, .13383, .04823, .01566, .83777);
  const mat3 OUT = mat3(1.60475, -.10208, -.00327, -.53108, 1.10813, -.07276, -.07367, -.00605, 1.07602);
  vec3 y = clamp(inverse(OUT) * c, 0., .95);
  vec3 a = 1. - .983729 * y, b = .0245786 - .4329510 * y, k = .000090537 + .238081 * y;
  return inverse(IN) * ((-b + sqrt(b * b + 4. * a * k)) / (2. * a)) * (.6 / ${EXPOSURE.toFixed(2)});
}
vec3 backdrop(vec2 ndc) {
  float r2 = dot(ndc, ndc) * .5;
  vec3 c = vec3(.0040, .0068, .0100) * (1. - .55 * r2);
  if (uPicture > 0.) {
    // mirrored: image u runs from the right edge of the screen to the left
    vec3 v = texture2D(uVideo, .5 - ndc * uFit).rgb;
    v = mix(v / 12.92, pow((v + .055) / 1.055, vec3(2.4)), step(.04045, v));
    float l = dot(v, vec3(.2126, .7152, .0722)), grade = smoothstep(0., .25, uDim);
    v = mix(v, vec3(l), .40 * grade) * mix(vec3(1.), vec3(.90, .99, 1.09), grade);
    v /= 1. + mix(.12, .75, grade) * l;           // bright walls and lamps give way to white lines first
    v *= mix(.012, 1., pow(1. - uDim, 1.15)) * (1. - .30 * grade * smoothstep(.25, 1., r2));
    c = mix(c, v, uPicture);
  }
  return untone(c);
}`;

/** The camera picture (or a plain dark ground without one), mirrored and cover-fitted, behind everything. */
export class Backdrop {
  readonly mesh: THREE.Mesh;
  private readonly blank = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  readonly uniforms = {
    uVideo: { value: this.blank as THREE.Texture }, uFit: { value: new THREE.Vector2(0.5, 0.5) },
    uPicture: { value: 0 }, uAr: { value: 0 }, uDim: { value: 0.45 },
  };
  private texture: THREE.VideoTexture | null = null;
  private ar = 0;
  private picture = 0;

  constructor() {
    this.blank.needsUpdate = true;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
      uniforms: this.uniforms, depthTest: false, depthWrite: false,
      // Not flagged transparent, so that it is drawn before opaque models; it still blends over the fading room.
      blending: THREE.CustomBlending, blendSrc: THREE.SrcAlphaFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      vertexShader: 'varying vec2 vNdc; void main() { vNdc = position.xy; gl_Position = vec4(position.xy, 0., 1.); }',
      fragmentShader: `${BACKDROP_GLSL}\nvarying vec2 vNdc; void main() { gl_FragColor = vec4(backdrop(vNdc), uAr); }`,
    }));
    this.mesh.name = 'backdrop';
    this.mesh.frustumCulled = false; this.mesh.matrixAutoUpdate = false; this.mesh.renderOrder = -998; this.mesh.raycast = () => {};
  }

  /** Returns how much of the camera view covers the room, 0..1. */
  update(view: ViewName, video: HTMLVideoElement | null, dim: number, screen: ScreenInfo, dt: number): number {
    const u = this.uniforms, step = dt / FADE_SECONDS;
    this.ar = clamp(this.ar + (view === 'ar' ? step : -step));
    const ready = video !== null && video.readyState >= 2 && video.videoWidth > 0;
    if (ready && this.texture?.image !== video) {
      this.texture?.dispose();
      const t = this.texture = new THREE.VideoTexture(video); // follows requestVideoFrameCallback by itself
      t.colorSpace = THREE.NoColorSpace; // decoded in the shader
      t.flipY = false; t.generateMipmaps = false; t.minFilter = THREE.LinearFilter;
      t.needsUpdate = true; // the current frame may have been presented before the callback was registered
    }
    if (ready) coverFit(video.videoWidth, video.videoHeight, screen, u.uFit.value);
    // A picture that went away fades out on its last frame.
    this.picture = clamp(this.picture + (ready ? step : -step));
    if (this.picture === 0 && this.texture) { this.texture.dispose(); this.texture = null; }

    u.uAr.value = smooth(this.ar); u.uPicture.value = smooth(this.picture); u.uDim.value = clamp(dim);
    this.mesh.visible = this.ar > 0;
    // Bound only while on screen: no uploads in the room view.
    u.uVideo.value = this.mesh.visible && this.texture ? this.texture : this.blank;
    return u.uAr.value;
  }

  dispose(): void {
    this.texture?.dispose(); this.blank.dispose();
    this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose();
  }
}
