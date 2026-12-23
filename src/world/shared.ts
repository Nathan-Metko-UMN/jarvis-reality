import * as THREE from 'three';
import { ROOM_DEPTH } from '../core/projection';

export const CYAN = new THREE.Color(0x35e0ff);

/** Packed floats: light without alpha in half the memory of half floats, which is what an integrated chip runs out of first. */
export const HDR = { format: THREE.RGBFormat, type: THREE.UnsignedInt101111Type, generateMipmaps: false, stencilBuffer: false } as const;

/** models with a shadow, at most four because their strengths share one vector */
export const SHADES = 4;
/** One uniform set shared by reference between all world materials: written once per frame. */
export function createUniforms() {
  return {
    uTime: { value: 0 },
    /** screen half extents, world units on the glass */
    uHalf: { value: new THREE.Vector2(1.66, 0.93) },
    uEye: { value: new THREE.Vector3(0, 0, 6) },
    /** drawing buffer size in device pixels, device pixels per world unit on the glass, and per CSS pixel */
    uRes: { value: new THREE.Vector2(1920, 1080) },
    uPx: { value: 578 },
    uDpr: { value: 1 },
    /** 1 = hologram room, 0 = camera view */
    uRoom: { value: 1 },
    /** 0..1: how much the music lifts the room light (already scaled by settings.effects) */
    uBreath: { value: 0 },
    /** full light show only: strength and depth of the wave each beat sends toward the glass */
    uWave: { value: 0 }, uWaveD: { value: 0 },
    /** floor markers under the left and right palm: x, z, alpha, height above the floor 0..1 */
    uMark: { value: [new THREE.Vector4(), new THREE.Vector4()] },
    /** soft shadows of the models on the floor: x, z, half size across, half size along; and how dark, 0 = none */
    uShade: { value: Array.from({ length: SHADES }, () => new THREE.Vector4()) }, uDark: { value: new THREE.Vector4() },
  };
}
export type Uniforms = ReturnType<typeof createUniforms>;

/** The tone mapper pulls saturated light toward white, so shaders emit a deeper hue than the colour that should show up. */
export const CYAN_LIGHT = (() => {
  const c = CYAN.clone(), l = c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722, k = 1.5;
  return c.setRGB(Math.max(0, l + (c.r - l) * k), Math.max(0, l + (c.g - l) * k), Math.max(0, l + (c.b - l) * k));
})();

export const COMMON = /* glsl */`
#define DEPTH ${ROOM_DEPTH.toFixed(1)}
#define CYAN vec3(${CYAN_LIGHT.toArray().map(v => v.toFixed(4)).join(',')})
#define TAU 6.2831853
uniform float uTime, uPx, uDpr, uRoom, uBreath, uWave, uWaveD;
uniform vec2 uHalf, uRes;
uniform vec3 uEye;
`;

/** Line at distance 0. w = half width, f = size of a pixel, same unit as d; never thinner than a pixel. */
export const STROKE = /* glsl */`
float strokeF(float d, float w, float f) {
  float ww = max(w, f * .55);
  return (1. - smoothstep(ww - f * .5, ww + f * .5, d)) * min(1., w / ww * 1.35);
}
`;

/** Premultiplied-alpha "hologram" blending: adds light, alpha > 0 also hides what is behind. */
export const HOLO_BLEND: Partial<THREE.ShaderMaterialParameters> = {
  transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
  blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
};
