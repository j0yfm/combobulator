/**
 * Recording capture tap (runs inside the engine's process(), audio thread).
 *
 * The main thread allocates a pool of chunk buffers and transfers them in with
 * record/start (and returns each one with record/buffer once it has stored the
 * data), so capturing never allocates. Each buffer holds `chunkFrames` frames
 * for `channels` channels, planar (channel c at offset c × chunkFrames). When a
 * buffer is full it is posted back (transferred) as a record/chunk report. If
 * the main thread falls behind and no buffer is free, frames are counted as
 * dropped (reported, never silently) rather than allocating.
 *
 * The tap only reads the engine's buffers; it never writes them, so recording
 * cannot change what is heard.
 */
export interface CapturePost {
  (msg: { type: 'record/chunk'; id: string; seq: number; frames: number; buffer: ArrayBuffer }, transfer: ArrayBuffer[]): void;
}

export type CaptureSource = { kind: 'output' } | { kind: 'bus' } | { kind: 'module'; module: number };

export class CaptureTap {
  readonly id: string;
  readonly channels: number;
  readonly chunkFrames: number;
  readonly source: CaptureSource;
  paused = false;
  /** Frames captured (excluding pauses). */
  frames = 0;
  /** Frames lost because no buffer was free. */
  dropped = 0;
  #free: ArrayBuffer[] = [];
  #cur: Float32Array | null = null;
  #curBuf: ArrayBuffer | null = null;
  #fill = 0;
  #seq = 0;
  #post: CapturePost;

  constructor(id: string, channels: number, chunkFrames: number, source: CaptureSource, buffers: ArrayBuffer[], post: CapturePost) {
    this.id = id;
    this.channels = Math.max(1, Math.min(32, channels | 0));
    this.chunkFrames = Math.max(128, chunkFrames | 0);
    this.source = source;
    this.#post = post;
    for (const b of buffers) this.giveBack(b);
  }

  /** A buffer returned by the main thread (or one of the initial pool). */
  giveBack(buf: ArrayBuffer): void {
    if (buf.byteLength >= this.channels * this.chunkFrames * 4) this.#free.push(buf);
  }

  get freeBuffers(): number {
    return this.#free.length + (this.#cur ? 1 : 0);
  }

  /** Copy `frames` frames of `src` (any width; missing lanes recorded as silence). Allocation-free. */
  capture(src: ArrayLike<Float32Array>, width: number, frames: number): void {
    if (this.paused) return;
    let off = 0;
    while (off < frames) {
      if (!this.#cur) {
        const b = this.#free.pop();
        if (!b) {
          this.dropped += frames - off;
          return;
        }
        this.#curBuf = b;
        this.#cur = new Float32Array(b, 0, this.channels * this.chunkFrames); // a view, not a copy (no audio data allocated)
        this.#fill = 0;
      }
      const n = Math.min(frames - off, this.chunkFrames - this.#fill);
      const C = this.channels;
      const cf = this.chunkFrames;
      const cur = this.#cur;
      for (let c = 0; c < C; c++) {
        const base = c * cf + this.#fill;
        if (c < width) {
          const s = src[c]!;
          for (let i = 0; i < n; i++) cur[base + i] = s[off + i]!;
        } else cur.fill(0, base, base + n);
      }
      this.#fill += n;
      this.frames += n;
      off += n;
      if (this.#fill >= cf) this.#flush();
    }
  }

  /** Post the partly filled buffer (on stop). */
  flush(): void {
    if (this.#cur && this.#fill > 0) this.#flush();
  }

  #flush(): void {
    const buf = this.#curBuf!;
    const frames = this.#fill;
    this.#cur = null;
    this.#curBuf = null;
    this.#fill = 0;
    this.#post({ type: 'record/chunk', id: this.id, seq: this.#seq++, frames, buffer: buf }, [buf]);
  }
}
