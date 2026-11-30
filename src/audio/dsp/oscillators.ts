/**
 * Oscillator building blocks (DSP_NOTES §2). Pure functions and small state
 * classes; allocation-free in per-sample use.
 *
 * Phase t ∈ [0,1), phase increment dt = f / fs (0 < dt < 0.5).
 */

/** 2-sample polynomial band-limited step residual (PolyBLEP). */
export function polyBlep(t: number, dt: number): number {
  if (t < dt) {
    const x = t / dt;
    return x + x - x * x - 1;
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt;
    return x * x + x + x + 1;
  }
  return 0;
}

/** 2-sample polynomial band-limited ramp residual (PolyBLAMP), the integral of PolyBLEP. */
export function polyBlamp(t: number, dt: number): number {
  if (t < dt) {
    const x = t / dt - 1;
    return (-x * x * x) / 3;
  }
  if (t > 1 - dt) {
    const x = (t - 1) / dt + 1;
    return (x * x * x) / 3;
  }
  return 0;
}

const frac = (x: number) => x - Math.floor(x);

/** Band-limited sawtooth, −1..1, rising. */
export function sawBlep(t: number, dt: number): number {
  return 2 * t - 1 - polyBlep(t, dt);
}

/**
 * Band-limited pulse with width pw ∈ (0,1), DC removed (mean 0 for any width).
 * pw = 0.5 is a square wave.
 */
export function pulseBlep(t: number, dt: number, pw: number): number {
  let v = t < pw ? 1 : -1;
  v += polyBlep(t, dt);
  v -= polyBlep(frac(t - pw + 1), dt);
  return v - (2 * pw - 1);
}

/**
 * Band-limited triangle, −1..1. Corners at t = 0 (slope −4 → +4 per cycle)
 * and t = 0.5 (+4 → −4) are smoothed with PolyBLAMP scaled by the slope
 * change × dt.
 */
export function triangleBlamp(t: number, dt: number): number {
  const v = t < 0.5 ? 4 * t - 1 : 3 - 4 * t;
  return v + 8 * dt * polyBlamp(t, dt) - 8 * dt * polyBlamp(frac(t + 0.5), dt);
}

/** Naive (aliasing) shapes, used only by tests as a reference. */
export const naive = {
  saw: (t: number) => 2 * t - 1,
  pulse: (t: number, pw: number) => (t < pw ? 1 : -1) - (2 * pw - 1),
  triangle: (t: number) => (t < 0.5 ? 4 * t - 1 : 3 - 4 * t),
};

/**
 * Paul Kellet's refined pink-noise filter (−3 dB/octave, about ±0.05 dB from
 * 9.2 Hz to Nyquist at 44.1 kHz), applied to white noise. State per instance.
 */
export class PinkFilter {
  #b0 = 0;
  #b1 = 0;
  #b2 = 0;
  #b3 = 0;
  #b4 = 0;
  #b5 = 0;
  #b6 = 0;

  /** white ∈ [−1,1) → pink, scaled to roughly the same peak range. */
  next(white: number): number {
    this.#b0 = 0.99886 * this.#b0 + white * 0.0555179;
    this.#b1 = 0.99332 * this.#b1 + white * 0.0750759;
    this.#b2 = 0.969 * this.#b2 + white * 0.153852;
    this.#b3 = 0.8665 * this.#b3 + white * 0.3104856;
    this.#b4 = 0.55 * this.#b4 + white * 0.5329522;
    this.#b5 = -0.7616 * this.#b5 - white * 0.016898;
    const pink = this.#b0 + this.#b1 + this.#b2 + this.#b3 + this.#b4 + this.#b5 + this.#b6 + white * 0.5362;
    this.#b6 = white * 0.115926;
    return pink * 0.11;
  }

  reset(): void {
    this.#b0 = this.#b1 = this.#b2 = this.#b3 = this.#b4 = this.#b5 = this.#b6 = 0;
  }
}
