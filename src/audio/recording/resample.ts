/**
 * Streaming sample-rate conversion for export (M7): windowed-sinc interpolation
 * (Kaiser window, β = 9, 32 zero crossings each side at the narrower rate), cut
 * off at 0.95 × the lower Nyquist so downsampling doesn't alias. The kernel is a
 * table (2048 points per zero crossing, linearly interpolated). Input arrives in
 * chunks; history is kept across chunk boundaries, so a long recording converts
 * in constant memory. Output length for N input frames: floor(N × out / in).
 */
const HALF = 32;
const OVERSAMPLE = 2048;
const BETA = 9;

function besselI0(x: number): number {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 50; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
    if (term < 1e-12 * sum) break;
  }
  return sum;
}

let TABLE: Float64Array | null = null;
function table(): Float64Array {
  if (TABLE) return TABLE;
  const n = HALF * OVERSAMPLE + 2;
  const t = new Float64Array(n);
  const i0b = besselI0(BETA);
  for (let i = 0; i < n; i++) {
    const x = i / OVERSAMPLE; // in zero crossings
    const r = x / HALF;
    const w = r >= 1 ? 0 : besselI0(BETA * Math.sqrt(1 - r * r)) / i0b;
    t[i] = (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x)) * w;
  }
  TABLE = t;
  return t;
}

export function resampledLength(frames: number, inRate: number, outRate: number): number {
  return Math.floor((frames * outRate) / inRate);
}

export class Resampler {
  readonly inRate: number;
  readonly outRate: number;
  readonly channels: number;
  #step: number; // input samples per output sample
  #fc: number; // cutoff relative to the input rate's Nyquist (≤ 1)
  #reach: number; // input samples the kernel spans each side
  #hist: Float32Array[]; // input history (ring of the last `#cap` samples per channel)
  #cap: number;
  #inCount = 0; // input frames received
  #outCount = 0; // output frames produced
  #total: number; // output frames to produce in all (set by finish)

  constructor(inRate: number, outRate: number, channels: number) {
    this.inRate = inRate;
    this.outRate = outRate;
    this.channels = channels;
    this.#step = inRate / outRate;
    this.#fc = Math.min(1, outRate / inRate) * 0.95;
    this.#reach = Math.ceil(HALF / this.#fc) + 1;
    this.#cap = 1;
    while (this.#cap < this.#reach * 2 + 8192 * 4) this.#cap <<= 1;
    this.#hist = Array.from({ length: channels }, () => new Float32Array(this.#cap));
    this.#total = Infinity;
    table();
  }

  /** Feed `frames` input frames; returns the output frames that are now computable. */
  push(chans: ArrayLike<Float32Array>, frames: number): Float32Array[] {
    const out: Float32Array[] = [];
    let off = 0;
    // Feed in pieces so the ring never overwrites history still needed.
    while (off < frames) {
      const n = Math.min(frames - off, this.#cap - this.#reach * 2 - 16);
      for (let c = 0; c < this.channels; c++) {
        const h = this.#hist[c]!;
        const src = chans[c]!;
        for (let i = 0; i < n; i++) h[(this.#inCount + i) & (this.#cap - 1)] = src[off + i]!;
      }
      this.#inCount += n;
      off += n;
      out.push(...this.#produce(false));
    }
    return this.#concat(out);
  }

  /** No more input: produce the tail (input after the end treated as silence). */
  finish(): Float32Array[] {
    this.#total = resampledLength(this.#inCount, this.inRate, this.outRate);
    return this.#concat(this.#produce(true));
  }

  #concat(parts: Float32Array[]): Float32Array[] {
    // parts are [ch0, ch1, …] groups; merge per channel.
    const C = this.channels;
    const groups = parts.length / C;
    if (groups === 1) return parts;
    let len = 0;
    for (let g = 0; g < groups; g++) len += parts[g * C]!.length;
    return Array.from({ length: C }, (_, c) => {
      const o = new Float32Array(len);
      let p = 0;
      for (let g = 0; g < groups; g++) {
        o.set(parts[g * C + c]!, p);
        p += parts[g * C + c]!.length;
      }
      return o;
    });
  }

  #produce(final: boolean): Float32Array[] {
    const T = table();
    const C = this.channels;
    const mask = this.#cap - 1;
    const fc = this.#fc;
    const reach = this.#reach;
    // Output n is at input position x = n × step; it needs input up to floor(x) + reach.
    // Output n needs input up to floor(n·step) + reach, so outputs below `limit` are computable now.
    const limit = final ? this.#total : Math.max(0, Math.floor((this.#inCount - 1 - reach) / this.#step) + 1);
    const n = Math.max(0, Math.min(limit, this.#total) - this.#outCount);
    const res = Array.from({ length: C }, () => new Float32Array(n));
    for (let j = 0; j < n; j++) {
      const x = (this.#outCount + j) * this.#step;
      const i0 = Math.floor(x);
      const lo = Math.max(0, i0 - reach + 1, this.#inCount - this.#cap);
      const hi = Math.min(this.#inCount - 1, i0 + reach);
      for (let c = 0; c < C; c++) {
        const h = this.#hist[c]!;
        let acc = 0;
        for (let k = lo; k <= hi; k++) {
          const d = Math.abs(x - k) * fc * OVERSAMPLE;
          const ti = d | 0;
          if (ti >= HALF * OVERSAMPLE) continue;
          const fr = d - ti;
          acc += h[k & mask]! * (T[ti]! + (T[ti + 1]! - T[ti]!) * fr);
        }
        res[c]![j] = acc * fc;
      }
    }
    this.#outCount += n;
    return res;
  }
}
