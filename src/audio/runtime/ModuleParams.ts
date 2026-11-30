/**
 * Audio-thread parameter state for one module instance (ARCHITECTURE §4.2).
 *
 *   nominal     set by the main thread (param/set, graph apply)
 *   contrib     Σ modulation in the parameter's own domain    } written by the
 *   accNorm     Σ in normalised units                          } ModulationRuntime
 *   accLin      Σ in physical units (linear)                   } each quantum
 *   accOct      Σ in octaves                                   } (core/modulation/math.ts)
 *   absSum/absW weighted absolute targets                      }
 *   modulated   computeModulatedAcc(nominal, accumulators)
 *   effective   modulated after smoothing; what kernels read
 *
 * Audio-rate parameters whose modulated value moves are interpolated across
 * the quantum (in the smoothing space: log2 for octave-domain parameters)
 * before smoothing, so control-rate modulation never steps audio-rate
 * destinations. Discrete parameters under modulation are quantised with
 * hysteresis (±0.6 of a step), so a modulator hovering near a boundary
 * doesn't chatter.
 *
 * update() runs once per quantum and is allocation-free.
 */
import type { ParamLayout, ParamReader, ParamSpec } from '../../types/parameters.ts';
import { fromDomain, isDiscrete, sanitizeValue, toDomain } from '../../core/parameters/mapping.ts';
import { computeModulatedAcc } from '../../core/modulation/math.ts';

const SMOOTH_NONE = 0;
const SMOOTH_LINEAR = 1;
const SMOOTH_EXP = 2;
const SMOOTH_SLEW = 3;

export class ModuleParams implements ParamReader {
  readonly layout: ParamLayout;
  readonly count: number;
  readonly nominal: Float64Array;
  readonly contrib: Float64Array;
  readonly accNorm: Float64Array;
  readonly accLin: Float64Array;
  readonly accOct: Float64Array;
  readonly absSum: Float64Array;
  readonly absW: Float64Array;
  /** 1 while at least one modulation connection targets the parameter (set by the runtime). */
  readonly modTargeted: Uint8Array;
  readonly modulated: Float64Array;
  readonly effective: Float64Array;

  #specs: readonly ParamSpec[];
  #sampleRate: number;
  #kind: Uint8Array;
  #audioRate: Uint8Array;
  /** Per-sample buffers (all params; control-rate ones are filled lazily on request). */
  #buffers: Float32Array[];
  #bufferValue: Float64Array; // value a control-rate buffer was last filled with (NaN = stale)
  #changed: Uint8Array;
  // Smoothing state
  #target: Float64Array; // smoothing target (physical, or domain value for exponential)
  #current: Float64Array; // smoother position (same space as target)
  #step: Float64Array; // linear: per-sample step; slew: max per-sample step
  #coef: Float64Array; // exponential: per-sample one-pole coefficient
  #logDomain: Uint8Array; // exponential smoothing in log2 space
  #settled: Uint8Array;
  #discrete: Uint8Array;
  #prevModulated: Float64Array;

  constructor(layout: ParamLayout, nominal: ArrayLike<number>, sampleRate: number, maxFrames: number) {
    this.layout = layout;
    this.#specs = layout.specs;
    this.count = layout.specs.length;
    this.#sampleRate = sampleRate;
    const n = this.count;
    this.nominal = new Float64Array(n);
    this.contrib = new Float64Array(n);
    this.accNorm = new Float64Array(n);
    this.accLin = new Float64Array(n);
    this.accOct = new Float64Array(n);
    this.absSum = new Float64Array(n);
    this.absW = new Float64Array(n);
    this.modTargeted = new Uint8Array(n);
    this.#discrete = new Uint8Array(n);
    this.#prevModulated = new Float64Array(n);
    this.modulated = new Float64Array(n);
    this.effective = new Float64Array(n);
    this.#kind = new Uint8Array(n);
    this.#audioRate = new Uint8Array(n);
    this.#buffers = [];
    this.#bufferValue = new Float64Array(n).fill(Number.NaN);
    this.#changed = new Uint8Array(n);
    this.#target = new Float64Array(n);
    this.#current = new Float64Array(n);
    this.#step = new Float64Array(n);
    this.#coef = new Float64Array(n);
    this.#logDomain = new Uint8Array(n);
    this.#settled = new Uint8Array(n);

    for (let i = 0; i < n; i++) {
      const s = this.#specs[i]!;
      const v = sanitizeValue(s, nominal[i] ?? s.default);
      this.nominal[i] = v;
      this.modulated[i] = v;
      this.effective[i] = v;
      this.#prevModulated[i] = v;
      this.#discrete[i] = isDiscrete(s) ? 1 : 0;
      this.#audioRate[i] = s.rate === 'audio' ? 1 : 0;
      this.#buffers.push(new Float32Array(maxFrames));
      const k = s.smoothing.kind;
      this.#kind[i] = k === 'linear' ? SMOOTH_LINEAR : k === 'exponential' ? SMOOTH_EXP : k === 'slew' ? SMOOTH_SLEW : SMOOTH_NONE;
      if (this.#kind[i] === SMOOTH_EXP) {
        this.#logDomain[i] = s.modulation.domain === 'octaves' && s.min > 0 ? 1 : 0;
        const tauSamples = Math.max(1, (s.smoothing.amount / 1000) * sampleRate);
        this.#coef[i] = Math.exp(-1 / tauSamples);
      }
      if (this.#kind[i] === SMOOTH_SLEW) this.#step[i] = s.smoothing.amount / sampleRate;
      const pos = this.#toSmoothSpace(i, v);
      this.#current[i] = pos;
      this.#target[i] = pos;
      this.#settled[i] = 0; // fill buffers on first update
    }
  }

  /** Carry effective values over from a previous instance (config change), matching by parameter ID. */
  inheritFrom(prev: ModuleParams): void {
    for (let i = 0; i < this.count; i++) {
      const j = prev.layout.indexOf[this.#specs[i]!.id];
      if (j === undefined) continue;
      this.nominal[i] = sanitizeValue(this.#specs[i]!, prev.nominal[j]!);
      this.effective[i] = sanitizeValue(this.#specs[i]!, prev.effective[j]!);
      this.#current[i] = this.#toSmoothSpace(i, this.effective[i]!);
      this.#settled[i] = 0;
    }
  }

  /** Zero every modulation accumulator (start of the modulation pass). */
  clearModulation(): void {
    this.contrib.fill(0);
    this.accNorm.fill(0);
    this.accLin.fill(0);
    this.accOct.fill(0);
    this.absSum.fill(0);
    this.absW.fill(0);
  }

  #modulatedValue(i: number): number {
    const s = this.#specs[i]!;
    const nom = this.nominal[i]!;
    if (this.modTargeted[i] === 0 && this.contrib[i] === 0) return sanitizeValue(s, nom);
    if (this.#discrete[i] === 0) return computeModulatedAcc(s, nom, this.contrib[i]!, this.accNorm[i]!, this.accLin[i]!, this.accOct[i]!, this.absSum[i]!, this.absW[i]!);
    // Discrete: continuous result, quantised with hysteresis around the last output.
    const c = computeModulatedAcc(s, nom, this.contrib[i]!, this.accNorm[i]!, this.accLin[i]!, this.accOct[i]!, this.absSum[i]!, this.absW[i]!, false);
    const last = this.modulated[i]!;
    return Math.abs(c - last) < 0.6 ? last : sanitizeValue(s, Math.round(c));
  }

  setNominal(index: number, value: number): void {
    if (index < 0 || index >= this.count) return;
    this.nominal[index] = sanitizeValue(this.#specs[index]!, value);
  }

  /** Jump straight to the current modulated values with no smoothing (after reset or panic). */
  snap(): void {
    for (let i = 0; i < this.count; i++) {
      const s = this.#specs[i]!;
      const m = this.#modulatedValue(i);
      this.modulated[i] = m;
      this.#prevModulated[i] = m;
      this.effective[i] = m;
      const p = this.#toSmoothSpace(i, m);
      this.#current[i] = p;
      this.#target[i] = p;
      this.#settled[i] = 0;
    }
  }

  /** Per-quantum evaluation: nominal and contribution → modulated → smoothed effective (plus audio-rate buffers). */
  update(frames: number): void {
    const sr = this.#sampleRate;
    for (let i = 0; i < this.count; i++) {
      const s = this.#specs[i]!;
      const prevEff = this.effective[i]!;
      const m = this.#modulatedValue(i);
      const prevM = this.#prevModulated[i]!;
      this.modulated[i] = m;
      this.#prevModulated[i] = m;
      const kind = this.#kind[i]!;
      const audio = this.#audioRate[i] === 1;
      const buf = this.#buffers[i]!;

      // Moving modulation on an audio-rate parameter: interpolate across the quantum.
      // The smoother advances once per quantum (closed form), and the buffer moves
      // from the start to the end position: linearly, or geometrically in log space
      // (one pow per quantum, then multiplies), so modulation never steps.
      if (audio && this.modTargeted[i] === 1 && m !== prevM && this.#discrete[i] === 0) {
        const p1 = this.#toSmoothSpace(i, m);
        const start = this.#current[i]!;
        const cur = kind === SMOOTH_EXP || kind === SMOOTH_SLEW ? this.#advance(i, kind, start, p1, frames) : p1;
        if (this.#logDomain[i]) {
          let v = this.#fromSmoothSpace(i, start);
          const r = Math.pow(2, (cur - start) / frames);
          for (let k = 0; k < frames; k++) buf[k] = v *= r;
        } else {
          const step = (cur - start) / frames;
          for (let k = 0; k < frames; k++) buf[k] = start + step * (k + 1);
        }
        this.#current[i] = cur;
        this.#target[i] = p1;
        this.#settled[i] = 0;
        const eff = this.#fromSmoothSpace(i, cur);
        this.effective[i] = eff;
        this.#bufferValue[i] = Number.NaN;
        this.#changed[i] = eff !== prevEff ? 1 : 0;
        continue;
      }

      if (kind === SMOOTH_NONE) {
        this.effective[i] = m;
        if (audio && this.#bufferValue[i] !== m) {
          buf.fill(m);
          this.#bufferValue[i] = m;
        }
        this.#changed[i] = m !== prevEff ? 1 : 0;
        continue;
      }

      const tgt = this.#toSmoothSpace(i, m);
      if (tgt !== this.#target[i]) {
        this.#target[i] = tgt;
        this.#settled[i] = 0;
        if (kind === SMOOTH_LINEAR) {
          const rampSamples = Math.max(1, (s.smoothing.amount / 1000) * sr);
          this.#step[i] = (tgt - this.#current[i]!) / rampSamples;
        }
      }

      if (this.#settled[i] === 1) {
        this.#changed[i] = 0;
        continue;
      }

      let cur = this.#current[i]!;
      if (cur === tgt) {
        // Reached the target during an earlier quantum: finalise with a constant buffer, then idle.
        // Use the modulated value itself so settled values are exact (no log/exp round-off).
        const eff = m;
        this.effective[i] = eff;
        if (audio) buf.fill(eff);
        this.#settled[i] = 1;
        this.#changed[i] = eff !== prevEff ? 1 : 0;
        continue;
      }

      if (audio) {
        for (let k = 0; k < frames; k++) {
          cur = this.#advance(i, kind, cur, tgt, 1);
          buf[k] = this.#fromSmoothSpace(i, cur);
        }
      } else {
        cur = this.#advance(i, kind, cur, tgt, frames);
      }
      this.#current[i] = cur;
      const eff = this.#fromSmoothSpace(i, cur);
      this.effective[i] = eff;
      this.#changed[i] = eff !== prevEff ? 1 : 0;
    }
  }

  #advance(i: number, kind: number, cur: number, tgt: number, n: number): number {
    if (cur === tgt) return cur;
    switch (kind) {
      case SMOOTH_LINEAR: {
        const next = cur + this.#step[i]! * n;
        return (this.#step[i]! > 0 ? next >= tgt : next <= tgt) ? tgt : next;
      }
      case SMOOTH_EXP: {
        const c = n === 1 ? this.#coef[i]! : Math.pow(this.#coef[i]!, n);
        const next = tgt + (cur - tgt) * c;
        // Snap once within a negligible distance (relative in log space: 1e-5 octave ≈ 0.0007 cents).
        return Math.abs(next - tgt) < 1e-5 * (this.#logDomain[i] ? 1 : Math.max(1e-3, Math.abs(tgt))) ? tgt : next;
      }
      case SMOOTH_SLEW: {
        const max = this.#step[i]! * n;
        const d = tgt - cur;
        return d > max ? cur + max : d < -max ? cur - max : tgt;
      }
      default:
        return tgt;
    }
  }

  #toSmoothSpace(i: number, v: number): number {
    return this.#logDomain[i] ? toDomain(this.#specs[i]!, v) : v;
  }
  #fromSmoothSpace(i: number, v: number): number {
    return this.#logDomain[i] ? fromDomain(this.#specs[i]!, v) : v;
  }

  /* ---------------- ParamReader ---------------- */

  value(index: number): number {
    return this.effective[index] ?? 0;
  }

  laneValue(index: number, _lane: number): number {
    // Per-lane values arrive with the multichannel milestone (M6). Every lane shares the value until then.
    return this.effective[index] ?? 0;
  }

  buffer(index: number, _lane?: number): Float32Array {
    const buf = this.#buffers[index]!;
    if (this.#audioRate[index] === 1) return buf; // filled by update()
    // Control-rate parameter requested as a buffer: fill lazily with the scalar.
    const v = this.effective[index]!;
    if (this.#bufferValue[index] !== v) {
      buf.fill(v);
      this.#bufferValue[index] = v;
    }
    return buf;
  }

  changed(index: number): boolean {
    return this.#changed[index] === 1;
  }
}
