/**
 * Camera picture -> small RGBA picture in memory, without the graphics chip. drawImage() and getImageData() convert a
 * VideoFrame on the GPU even for a canvas that lives in memory, and then wait 20 to 40 ms for their turn while the 3D
 * scene is being drawn. Copying the planes and shrinking them here takes about 2 ms, always.
 */
/** How brightness is translated, all 0..1: `lo` becomes black, `hi` white, `gamma` below 1 lifts what lies between. */
export interface Tone { lo: number; hi: number; gamma: number }
/** Weakest contrast that is stretched to the full range; less is mostly noise. */
const LEAST = 1 / 6;
/**
 * The hand model was trained on well lit pictures. It loses hands that are dark, pale or in front of a window, although
 * everything needed is there. A picture that uses its range comes out as it is.
 * grey: histogram of the brightness, 256 steps from black to white. skin: brightness 0..1 at the joints of the hands seen
 * in the last picture, sorted. look: counts pictures without a hand, which take turns with a brighter version.
 */
export function chooseTone(grey: ArrayLike<number>, total: number, skin: readonly number[], look: number): Tone {
  const at = (share: number) => { let c = share * total; for (let i = 0; i < 256; i++) if ((c -= grey[i]) <= 0) return i / 255; return 1; };
  let lo = Math.max(0, at(0.01) - 0.06), hi = Math.min(1, at(0.995) + 0.06), gamma = 1;
  if (lo < 0.08) lo = 0;
  if (hi > 0.8) hi = 1;
  if (hi - lo < LEAST) { lo = Math.max(0, Math.min(1 - LEAST, (hi + lo - LEAST) / 2)); hi = lo + LEAST; }
  if (skin.length > 8) {
    // A hand against the light: expose for the hand and let the window go white.
    const top = skin[Math.floor(skin.length * 0.85)], mid = skin[skin.length >> 1];
    hi = Math.min(hi, Math.max(lo + LEAST, lo + (top - lo) * 2.5));
    const t = Math.min(0.98, Math.max(0.02, (mid - lo) / (hi - lo)));
    if (t < 0.4) gamma = Math.max(0.45, Math.log(0.4) / Math.log(t));
  } else if (look % 3 === 1) gamma = 0.5;
  return { lo, hi, gamma };
}

export class PictureReader {
  private raw = new Uint8Array(0);
  private image: ImageData | null = null;
  private map: { key: string; sx: Int32Array; sy: Int32Array; taps: number } | null = null;
  private canvas: OffscreenCanvas | null = null;
  private tone: Tone | null = null;
  private look = 0;
  private readonly grey = new Int32Array(256);
  /** For every possible sum of samples: brightness, 14 bits of fraction, and how much stronger the colour gets, in 1/16. */
  private light = new Int32Array(0);
  private colour = new Int32Array(0);

  /** `to`: width of the result; never enlarges. The ImageData is reused by the next call.
   *  `joints`: x, y (0..1) of the hands in the last picture. With it, even empty, dark and pale pictures are corrected. */
  async read(frame: VideoFrame | ImageBitmap, to: number, joints?: readonly number[]): Promise<ImageData> {
    const video = 'displayWidth' in frame ? frame : null;
    const width = video ? video.displayWidth : (frame as ImageBitmap).width, height = video ? video.displayHeight : (frame as ImageBitmap).height;
    const w = Math.min(width, to), h = Math.round((w * height) / width);
    if (!this.image || this.image.width !== w || this.image.height !== h) this.image = new ImageData(w, h);
    const rect = video?.visibleRect;
    // Rotated or stretched pictures are for the browser to sort out.
    if (video && rect && rect.width === width && rect.height === height && (video.format === 'I420' || video.format === 'NV12')) {
      const size = video.allocationSize();
      if (this.raw.length < size) this.raw = new Uint8Array(size);
      const planes = await video.copyTo(this.raw);
      this.shrink(planes, video.format === 'NV12', width, height, video.colorSpace, joints);
      return this.image;
    }
    this.canvas ??= new OffscreenCanvas(w, h);
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    const pen = this.canvas.getContext('2d', { alpha: false, willReadFrequently: true })!;
    pen.imageSmoothingQuality = 'medium'; // mipmaps
    pen.drawImage(frame, 0, 0, w, h);
    return pen.getImageData(0, 0, w, h);
  }

  /** Fills `light` and `colour`. False: the picture is good as it is. */
  private expose(plane: PlaneLayout, W: number, H: number, full: boolean, samples: number, joints: readonly number[]): boolean {
    const { raw, grey } = this, black = full ? 0 : 16, span = full ? 255 : 219, nx = 96, ny = 54, skin: number[] = [];
    const level = (x: number, y: number) => Math.min(1, Math.max(0, (raw[plane.offset + Math.floor(y * H) * plane.stride + Math.floor(x * W)] - black) / span));
    grey.fill(0);
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) grey[Math.round(level((i + 0.5) / nx, (j + 0.5) / ny) * 255)]++;
    for (let i = 0; i < joints.length; i += 2) { const x = joints[i], y = joints[i + 1]; if (x >= 0 && x < 1 && y >= 0 && y < 1) skin.push(level(x, y)); }
    skin.sort((a, b) => a - b);
    const to = chooseTone(grey, nx * ny, skin, joints.length ? 0 : this.look++), was = joints.length ? this.tone : null;
    // Slowly while a hand is followed: a jump in brightness would move its joints.
    const k = was ? 0.2 : 1, { lo, hi, gamma } = was ? { lo: was.lo + (to.lo - was.lo) * k, hi: was.hi + (to.hi - was.hi) * k, gamma: was.gamma + (to.gamma - was.gamma) * k } : to;
    this.tone = { lo, hi, gamma };
    if (lo < 0.005 && hi > 0.995 && gamma > 0.97) return false;
    const size = samples * 255 + 1;
    if (this.light.length !== size) { this.light = new Int32Array(size); this.colour = new Int32Array(size); }
    for (let i = 0; i < size; i++) {
      const t = Math.min(1, Math.max(0, ((i / samples - black) / span - lo) / (hi - lo))), y = t ** gamma;
      this.light[i] = Math.round(y * 255 * 16384) + 8192;
      this.colour[i] = Math.round(16 * Math.min(4, t > 0.004 ? y / t / (hi - lo) : 1));
    }
    return true;
  }

  /** Mean of taps x taps brightness samples spread over each target pixel (the models dislike aliasing), nearest colour.
   *  Runs for every pixel of every picture, hence the integer arithmetic and the unrolled 2 x 2 case. */
  private shrink(planes: PlaneLayout[], nv12: boolean, W: number, H: number, colour: VideoColorSpace, joints?: readonly number[]) {
    const { width: w, height: h, data } = this.image!, raw = this.raw, kx = W / w, ky = H / h, key = `${W}x${H}>${w}x${h}`;
    if (this.map?.key !== key) {
      const taps = Math.min(5, Math.max(kx > 1 ? 2 : 1, Math.round(kx)));
      const sx = new Int32Array(w * taps), sy = new Int32Array(h * taps);
      for (let i = 0; i < w * taps; i++) sx[i] = Math.min(W - 1, Math.floor(((i + 0.5) * kx) / taps));
      for (let i = 0; i < h * taps; i++) sy[i] = Math.min(H - 1, Math.floor(((i + 0.5) * ky) / taps));
      this.map = { key, sx, sy, taps };
    }
    const { sx, sy, taps } = this.map, y0 = planes[0].offset, ys = planes[0].stride, u0 = planes[1].offset, us = planes[1].stride;
    const v0 = nv12 ? u0 + 1 : planes[2].offset, vs = nv12 ? us : planes[2].stride, wide = nv12 ? 1 : 0;
    // Cameras send BT.601 or BT.709, mostly with reduced range. 14 bits of fraction keep every sum inside 32.
    const hd = colour.matrix === 'bt709', full = colour.fullRange === true, one = 16384, chroma = (full ? 1 : 255 / 224) * one;
    const kY = Math.round(((full ? 1 : 255 / 219) * one) / (taps * taps)), base = (full ? 0 : -16 * kY * taps * taps) + one / 2;
    const kRV = Math.round((hd ? 1.5748 : 1.402) * chroma), kGU = Math.round((hd ? 0.1873 : 0.3441) * chroma), kGV = Math.round((hd ? 0.4681 : 0.7141) * chroma), kBU = Math.round((hd ? 1.8556 : 1.772) * chroma);
    const toned = !!joints && this.expose(planes[0], W, H, full, taps * taps, joints), { light, colour: strength } = this;
    const mid = taps >> 1, out = new Int32Array(data.buffer);
    for (let y = 0, o = 0; y < h; y++) {
      const c = sy[y * taps + mid] >> 1, uRow = u0 + c * us, vRow = v0 + c * vs, r0 = y0 + sy[y * taps] * ys, r1 = y0 + sy[y * taps + mid] * ys;
      for (let x = 0; x < w; x++, o++) {
        let sum = 0;
        const at = x * taps, s1 = sx[at + mid];
        if (taps === 2) { const s0 = sx[at]; sum = raw[r0 + s0] + raw[r0 + s1] + raw[r1 + s0] + raw[r1 + s1]; }
        else for (let j = 0; j < taps; j++) { const row = y0 + sy[y * taps + j] * ys; for (let i = 0; i < taps; i++) sum += raw[row + sx[at + i]]; }
        const cx = (s1 >> 1) << wide, u = raw[uRow + cx] - 128, v = raw[vRow + cx] - 128, l = toned ? light[sum] : Math.imul(sum, kY) + base;
        let cr = Math.imul(kRV, v), cg = Math.imul(kGU, u) + Math.imul(kGV, v), cb = Math.imul(kBU, u);
        if (toned) { const q = strength[sum]; cr = Math.imul(cr >> 4, q); cg = Math.imul(cg >> 4, q); cb = Math.imul(cb >> 4, q); }
        let r = (l + cr) >> 14, g = (l - cg) >> 14, b = (l + cb) >> 14;
        if ((r | g | b) & ~255) { r = r < 0 ? 0 : r > 255 ? 255 : r; g = g < 0 ? 0 : g > 255 ? 255 : g; b = b < 0 ? 0 : b > 255 ? 255 : b; }
        out[o] = -16777216 | (b << 16) | (g << 8) | r;
      }
    }
  }
}
