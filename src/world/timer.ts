/** How long the graphics chip really worked on a picture. The browser only tells the time between pictures, which vsync rounds up. */
export class GpuTimer {
  private ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null = null;
  private readonly open: WebGLQuery[] = [];
  private running = false;
  private turn = 0;
  constructor(private readonly gl: WebGL2RenderingContext) { this.restore(); }

  /** After a lost context every query object is gone. */
  restore(): void { this.open.length = 0; this.running = false; this.ext = this.gl.getExtension('EXT_disjoint_timer_query_webgl2'); }

  begin(): void {
    if (!this.ext || this.open.length > 3 || this.turn++ % 3) return; // a sample now and then is plenty
    const q = this.gl.createQuery();
    if (!q) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.open.push(q); this.running = true;
  }
  end(): void { if (this.running) { this.gl.endQuery(this.ext!.TIME_ELAPSED_EXT); this.running = false; } }

  /** ms of a picture that finished since the last call, 0 = none */
  read(): number {
    const { gl, ext, open } = this;
    if (!ext || !open.length || !gl.getQueryParameter(open[0], gl.QUERY_RESULT_AVAILABLE)) return 0;
    const q = open.shift()!, broken = gl.getParameter(ext.GPU_DISJOINT_EXT), ms = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
    gl.deleteQuery(q);
    return broken || !(ms < 1000) ? 0 : ms;
  }
}
