/**
 * In-place iterative radix-2 complex FFT (DSP_NOTES §1). Twiddles and the
 * bit-reversal table are precomputed per size; transforms allocate nothing.
 * forward: X[k] = Σ x[n]·e^(−2πikn/N); inverse is unscaled (caller divides by N).
 */
export class FFT {
  readonly size: number;
  #cos: Float64Array;
  #sin: Float64Array;
  #rev: Uint32Array;

  constructor(size: number) {
    if (size < 2 || (size & (size - 1)) !== 0) throw new Error(`FFT size must be a power of two (got ${size})`);
    this.size = size;
    this.#cos = new Float64Array(size / 2);
    this.#sin = new Float64Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
      this.#cos[i] = Math.cos((2 * Math.PI * i) / size);
      this.#sin[i] = Math.sin((2 * Math.PI * i) / size);
    }
    this.#rev = new Uint32Array(size);
    const bits = Math.log2(size);
    for (let i = 0; i < size; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.#rev[i] = r;
    }
  }

  forward(re: Float64Array, im: Float64Array): void {
    this.#run(re, im, -1);
  }

  /** Unscaled inverse. */
  inverse(re: Float64Array, im: Float64Array): void {
    this.#run(re, im, 1);
  }

  #run(re: Float64Array, im: Float64Array, sign: number): void {
    const n = this.size;
    const rev = this.#rev;
    for (let i = 0; i < n; i++) {
      const j = rev[i]!;
      if (j > i) {
        let t = re[i]!;
        re[i] = re[j]!;
        re[j] = t;
        t = im[i]!;
        im[i] = im[j]!;
        im[j] = t;
      }
    }
    const cs = this.#cos;
    const sn = this.#sin;
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const step = n / len;
      for (let i = 0; i < n; i += len) {
        for (let k = 0; k < half; k++) {
          const wr = cs[k * step]!;
          const wi = sign * sn[k * step]!;
          const a = i + k;
          const b = a + half;
          const xr = re[b]! * wr - im[b]! * wi;
          const xi = re[b]! * wi + im[b]! * wr;
          re[b] = re[a]! - xr;
          im[b] = im[a]! - xi;
          re[a] = re[a]! + xr;
          im[a] = im[a]! + xi;
        }
      }
    }
  }
}

/** Periodic analysis window of length n. kind: 0 hann, 1 hamming, 2 blackman, 3 blackman-harris, 4 triangle. */
export function makeWindow(kind: number, n: number): Float64Array {
  const w = new Float64Array(n);
  const tau = (2 * Math.PI) / n;
  for (let i = 0; i < n; i++) {
    switch (kind) {
      case 1:
        w[i] = 0.54 - 0.46 * Math.cos(tau * i);
        break;
      case 2:
        w[i] = 0.42 - 0.5 * Math.cos(tau * i) + 0.08 * Math.cos(2 * tau * i);
        break;
      case 3:
        w[i] = 0.35875 - 0.48829 * Math.cos(tau * i) + 0.14128 * Math.cos(2 * tau * i) - 0.01168 * Math.cos(3 * tau * i);
        break;
      case 4:
        w[i] = 1 - Math.abs((2 * i) / n - 1);
        break;
      default:
        w[i] = 0.5 - 0.5 * Math.cos(tau * i);
    }
  }
  return w;
}

/**
 * Streaming STFT with weighted overlap-add (WOLA) for one lane.
 *
 * Analysis and synthesis use the same window w. Output sample n of a frame is
 * divided by norm[n mod hop] = Σ_k w²(n + k·hop), so the identity path
 * reconstructs exactly for ANY window (not only Hann at 75%). Latency is
 * N samples: an output hop is complete only once the last frame overlapping
 * it has been transformed (the FIFO stage itself holds N − hop).
 */
export class Stft {
  readonly size: number;
  readonly hop: number;
  readonly fft: FFT;
  readonly re: Float64Array;
  readonly im: Float64Array;
  #win: Float64Array;
  #norm: Float64Array;
  #inFifo: Float64Array;
  #outFifo: Float64Array;
  #accum: Float64Array;
  #rover: number;

  constructor(size: number, overlap = 4, window = 0) {
    this.size = size;
    this.hop = size / overlap;
    this.fft = new FFT(size);
    this.re = new Float64Array(size);
    this.im = new Float64Array(size);
    this.#win = makeWindow(window, size);
    this.#norm = new Float64Array(this.hop);
    this.#computeNorm();
    this.#inFifo = new Float64Array(size);
    this.#outFifo = new Float64Array(size);
    this.#accum = new Float64Array(2 * size);
    this.#rover = this.size - this.hop;
  }

  /** Delay from input to output in samples (exact: tested). */
  get latency(): number {
    return this.size;
  }

  setWindow(kind: number): void {
    this.#win = makeWindow(kind, this.size);
    this.#computeNorm();
  }

  #computeNorm(): void {
    for (let n = 0; n < this.hop; n++) {
      let s = 0;
      for (let k = n; k < this.size; k += this.hop) s += this.#win[k]! * this.#win[k]!;
      this.#norm[n] = s > 1e-12 ? 1 / s : 0;
    }
  }

  reset(): void {
    this.#inFifo.fill(0);
    this.#outFifo.fill(0);
    this.#accum.fill(0);
    this.#rover = this.size - this.hop;
  }

  /**
   * Process `frames` samples. For every hop, the windowed frame is transformed
   * into this.re/this.im, `onFrame` edits the spectrum (bins 0..N/2 are
   * authoritative; the upper half is rebuilt as the conjugate mirror), and
   * the result is inverse-transformed and overlap-added.
   */
  process(input: Float32Array, output: Float32Array, frames: number, onFrame: (re: Float64Array, im: Float64Array) => void): void {
    const N = this.size;
    const hop = this.hop;
    const lat = N - hop;
    const win = this.#win;
    const re = this.re;
    const im = this.im;
    for (let i = 0; i < frames; i++) {
      this.#inFifo[this.#rover] = input[i]!;
      output[i] = this.#outFifo[this.#rover - lat]!;
      this.#rover++;
      if (this.#rover >= N) {
        this.#rover = lat;
        for (let k = 0; k < N; k++) {
          re[k] = this.#inFifo[k]! * win[k]!;
          im[k] = 0;
        }
        this.fft.forward(re, im);
        onFrame(re, im);
        // Hermitian symmetry for a real output.
        im[0] = 0;
        im[N / 2] = 0;
        for (let k = 1; k < N / 2; k++) {
          re[N - k] = re[k]!;
          im[N - k] = -im[k]!;
        }
        this.fft.inverse(re, im);
        const inv = 1 / N;
        for (let k = 0; k < N; k++) this.#accum[k] = this.#accum[k]! + re[k]! * inv * win[k]! * this.#norm[k % hop]!;
        for (let k = 0; k < hop; k++) this.#outFifo[k] = this.#accum[k]!;
        this.#accum.copyWithin(0, hop, hop + N);
        for (let k = N; k < N + hop; k++) this.#accum[k] = 0;
        for (let k = 0; k < lat; k++) this.#inFifo[k] = this.#inFifo[k + hop]!;
      }
    }
  }
}
