/**
 * Camera picture -> small RGBA picture in memory, without the graphics chip. drawImage() and getImageData() convert a
 * VideoFrame on the GPU even for a canvas that lives in memory, and then wait 20 to 40 ms for their turn while the 3D
 * scene is being drawn. Copying the planes and shrinking them here takes about 2 ms, always.
 */
export class PictureReader {
  private raw = new Uint8Array(0);
  private image: ImageData | null = null;
  private map: { key: string; sx: Int32Array; sy: Int32Array; taps: number } | null = null;
  private canvas: OffscreenCanvas | null = null;

  /** `to`: width of the result; never enlarges. The ImageData is reused by the next call. */
  async read(frame: VideoFrame | ImageBitmap, to: number): Promise<ImageData> {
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
      this.shrink(planes, video.format === 'NV12', width, height, video.colorSpace);
      return this.image;
    }
    this.canvas ??= new OffscreenCanvas(w, h);
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    const pen = this.canvas.getContext('2d', { alpha: false, willReadFrequently: true })!;
    pen.imageSmoothingQuality = 'medium'; // mipmaps
    pen.drawImage(frame, 0, 0, w, h);
    return pen.getImageData(0, 0, w, h);
  }

  /** Mean of taps x taps brightness samples spread over each target pixel (the models dislike aliasing), nearest colour.
   *  Runs for every pixel of every picture, hence the integer arithmetic and the unrolled 2 x 2 case. */
  private shrink(planes: PlaneLayout[], nv12: boolean, W: number, H: number, colour: VideoColorSpace) {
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
    const mid = taps >> 1, out = new Int32Array(data.buffer);
    for (let y = 0, o = 0; y < h; y++) {
      const c = sy[y * taps + mid] >> 1, uRow = u0 + c * us, vRow = v0 + c * vs, r0 = y0 + sy[y * taps] * ys, r1 = y0 + sy[y * taps + mid] * ys;
      for (let x = 0; x < w; x++, o++) {
        let sum = 0;
        const at = x * taps, s1 = sx[at + mid];
        if (taps === 2) { const s0 = sx[at]; sum = raw[r0 + s0] + raw[r0 + s1] + raw[r1 + s0] + raw[r1 + s1]; }
        else for (let j = 0; j < taps; j++) { const row = y0 + sy[y * taps + j] * ys; for (let i = 0; i < taps; i++) sum += raw[row + sx[at + i]]; }
        const cx = (s1 >> 1) << wide, u = raw[uRow + cx] - 128, v = raw[vRow + cx] - 128, l = Math.imul(sum, kY) + base;
        let r = (l + Math.imul(kRV, v)) >> 14, g = (l - Math.imul(kGU, u) - Math.imul(kGV, v)) >> 14, b = (l + Math.imul(kBU, u)) >> 14;
        if ((r | g | b) & ~255) { r = r < 0 ? 0 : r > 255 ? 255 : r; g = g < 0 ? 0 : g > 255 ? 255 : g; b = b < 0 ? 0 : b > 255 ? 255 : b; }
        out[o] = -16777216 | (b << 16) | (g << 8) | r;
      }
    }
  }
}
