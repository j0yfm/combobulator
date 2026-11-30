/**
 * Output protection blocks (DSP_NOTES §14). All allocation-free in process paths.
 */

/** One-pole DC blocker per lane: y[n] = x[n] − x[n−1] + R·y[n−1]. */
export class DcBlocker {
  #x1: Float64Array;
  #y1: Float64Array;
  #r = 0.9993;

  constructor(lanes: number, sampleRate: number, cutoffHz = 5) {
    this.#x1 = new Float64Array(lanes);
    this.#y1 = new Float64Array(lanes);
    this.setCutoff(sampleRate, cutoffHz);
  }

  setCutoff(sampleRate: number, cutoffHz: number): void {
    this.#r = 1 - (2 * Math.PI * cutoffHz) / sampleRate;
  }

  /** Call between quanta only (may allocate). */
  resize(lanes: number): void {
    if (lanes === this.#x1.length) return;
    this.#x1 = new Float64Array(lanes);
    this.#y1 = new Float64Array(lanes);
  }

  process(buf: Float32Array, lane: number, frames: number): void {
    let x1 = this.#x1[lane]!;
    let y1 = this.#y1[lane]!;
    const r = this.#r;
    for (let i = 0; i < frames; i++) {
      const x = buf[i]!;
      const y = x - x1 + r * y1;
      x1 = x;
      y1 = y;
      buf[i] = y;
    }
    // Flush denormals and any non-finite value that slipped through.
    this.#x1[lane] = Number.isFinite(x1) ? x1 : 0;
    this.#y1[lane] = Number.isFinite(y1) && Math.abs(y1) > 1e-20 ? y1 : 0;
  }

  reset(): void {
    this.#x1.fill(0);
    this.#y1.fill(0);
  }
}

/**
 * Linked peak limiter without look-ahead: instant attack (the gain drops to
 * exactly the level needed the moment a peak exceeds the ceiling), one-pole
 * release. The ceiling is guaranteed sample by sample. Fast transients get
 * hard gain changes, which is audible as distortion only when the limiter is
 * pushed hard. That's acceptable for a safety stage. A final ±1 hard clip
 * follows in the runtime.
 */
export class PeakLimiter {
  #gain = 1;
  #ceiling = 0.891; // −1 dBFS
  #releaseCoef = 0.9999;
  /** Minimum gain reached since the last read (for reduction metering). */
  minGain = 1;

  configure(sampleRate: number, ceilingDb: number, releaseMs: number): void {
    this.#ceiling = Math.pow(10, Math.min(0, ceilingDb) / 20);
    this.#releaseCoef = Math.exp(-1 / (Math.max(1, releaseMs) * 0.001 * sampleRate));
  }

  /** Processes `lanes` buffers in place, linked across lanes. Returns true if any gain reduction happened. */
  process(lanes: readonly Float32Array[], laneCount: number, frames: number): boolean {
    let g = this.#gain;
    const ceiling = this.#ceiling;
    const rel = this.#releaseCoef;
    let reduced = false;
    for (let i = 0; i < frames; i++) {
      let peak = 0;
      for (let c = 0; c < laneCount; c++) {
        const a = Math.abs(lanes[c]![i]!);
        if (a > peak) peak = a;
      }
      const target = peak > ceiling ? ceiling / peak : 1;
      // Instant attack; exponential release toward 1, never above what this sample allows.
      const released = 1 - (1 - g) * rel;
      g = target < released ? target : released;
      if (g < 1) {
        reduced = true;
        if (g < this.minGain) this.minGain = g;
        for (let c = 0; c < laneCount; c++) lanes[c]![i] = lanes[c]![i]! * g;
      }
    }
    this.#gain = g > 0.9999999 ? 1 : g;
    return reduced;
  }

  reset(): void {
    this.#gain = 1;
    this.minGain = 1;
  }
}

/** Per-lane peak and RMS accumulators, read and cleared at the telemetry rate. */
export class LaneMeters {
  peak: Float32Array;
  #sumSq: Float64Array;
  #count = 0;

  constructor(lanes: number) {
    this.peak = new Float32Array(lanes);
    this.#sumSq = new Float64Array(lanes);
  }

  get lanes(): number {
    return this.peak.length;
  }

  resize(lanes: number): void {
    if (lanes === this.peak.length) return;
    this.peak = new Float32Array(lanes);
    this.#sumSq = new Float64Array(lanes);
    this.#count = 0;
  }

  accumulate(buf: Float32Array, lane: number, frames: number): void {
    let p = this.peak[lane]!;
    let s = this.#sumSq[lane]!;
    for (let i = 0; i < frames; i++) {
      const x = buf[i]!;
      const a = x < 0 ? -x : x;
      if (a > p) p = a;
      s += x * x;
    }
    this.peak[lane] = p;
    this.#sumSq[lane] = s;
  }

  /** Must be called once per quantum after all lanes were accumulated. */
  advance(frames: number): void {
    this.#count += frames;
  }

  /** Write peak and RMS into the given arrays and clear the accumulators. */
  readAndClear(peakOut: Float32Array, rmsOut: Float32Array): void {
    const n = Math.max(1, this.#count);
    for (let c = 0; c < this.peak.length; c++) {
      peakOut[c] = this.peak[c]!;
      rmsOut[c] = Math.sqrt(this.#sumSq[c]! / n);
    }
    this.peak.fill(0);
    this.#sumSq.fill(0);
    this.#count = 0;
  }
}

/** Linear gain ramp that reaches its target in a fixed time. Used for master gain, mute and transport gates. */
export class GainRamp {
  value: number;
  #target: number;
  #step = 0;

  constructor(initial: number) {
    this.value = initial;
    this.#target = initial;
  }

  get target(): number {
    return this.#target;
  }

  get idle(): boolean {
    return this.#step === 0;
  }

  /** Ramp to `target` over `frames` samples (0 = jump). */
  set(target: number, frames: number): void {
    this.#target = target;
    if (frames <= 0 || target === this.value) {
      this.value = target;
      this.#step = 0;
    } else {
      this.#step = (target - this.value) / frames;
    }
  }

  /** Advance one sample and return the value to apply to it. */
  tick(): number {
    if (this.#step !== 0) {
      this.value += this.#step;
      if ((this.#step > 0 && this.value >= this.#target) || (this.#step < 0 && this.value <= this.#target)) {
        this.value = this.#target;
        this.#step = 0;
      }
    }
    return this.value;
  }

  /** The value `frames` samples from now, without advancing. */
  peek(frames: number): number {
    if (this.#step === 0) return this.value;
    const v = this.value + this.#step * frames;
    return this.#step > 0 ? Math.min(v, this.#target) : Math.max(v, this.#target);
  }

  /** Advance `frames` samples at once (control-rate use). */
  advance(frames: number): number {
    if (this.#step !== 0) {
      this.value += this.#step * frames;
      if ((this.#step > 0 && this.value >= this.#target) || (this.#step < 0 && this.value <= this.#target)) {
        this.value = this.#target;
        this.#step = 0;
      }
    }
    return this.value;
  }
}
