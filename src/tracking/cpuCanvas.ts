/**
 * Canvas for a landmarker on the CPU delegate. MediaPipe always takes pictures through WebGL: it uploads them to a texture
 * and reads the very same pixels back, and that read waits until the graphics chip has finished everything else, stalling
 * the hand model and the picture on the screen as well. When the picture is an ImageData the pixels are here already, so
 * hand them over directly. Whatever is not recognised still goes to the real context.
 */
export function cpuCanvas(): OffscreenCanvas {
  const canvas = new OffscreenCanvas(1, 1), open = canvas.getContext.bind(canvas) as (kind: string, options?: unknown) => RenderingContext | null;
  let made: WebGL2RenderingContext | null = null;
  canvas.getContext = ((kind: string, options?: unknown) => {
    if (kind !== 'webgl2' || made) return kind === 'webgl2' ? made : open(kind, options);
    made = open(kind, options) as WebGL2RenderingContext | null;
    if (made) shortcut(made);
    return made;
  }) as typeof canvas.getContext;
  return canvas;
}

function shortcut(gl: WebGL2RenderingContext) {
  const pixels = new WeakMap<WebGLTexture, ImageData>();
  let bound: WebGLTexture | null = null, attached: WebGLTexture | null = null;
  const { bindTexture, texImage2D, framebufferTexture2D, bindFramebuffer, readPixels } = gl as any;
  const own = gl as any;
  own.bindTexture = (target: number, t: WebGLTexture | null) => { if (target === gl.TEXTURE_2D) bound = t; bindTexture.call(gl, target, t); };
  own.texImage2D = (...a: any[]) => {
    const image = a[a.length - 1];
    if (a.length === 6 && image instanceof ImageData && a[0] === gl.TEXTURE_2D && a[1] === 0 && bound) { pixels.set(bound, image); return; }
    if (bound) pixels.delete(bound);
    texImage2D.apply(gl, a);
  };
  own.bindFramebuffer = (target: number, f: WebGLFramebuffer | null) => { attached = null; bindFramebuffer.call(gl, target, f); };
  own.framebufferTexture2D = (target: number, point: number, kind: number, t: WebGLTexture | null, level: number) => {
    attached = point === gl.COLOR_ATTACHMENT0 && level === 0 ? t : null;
    // A texture without storage of its own must not be attached for real.
    if (!t || !pixels.has(t)) framebufferTexture2D.call(gl, target, point, kind, t, level);
  };
  own.readPixels = (x: number, y: number, w: number, h: number, format: number, type: number, to: any, offset = 0) => {
    const image = attached && pixels.get(attached);
    if (image && to instanceof Uint8Array && x === 0 && y === 0 && w === image.width && h === image.height && format === gl.RGBA && type === gl.UNSIGNED_BYTE) to.set(image.data, offset);
    else readPixels.call(gl, x, y, w, h, format, type, to, offset);
  };
}
