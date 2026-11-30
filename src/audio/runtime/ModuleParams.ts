/**
 * Audio-thread parameter state for one module instance (ARCHITECTURE §4.2).
 *
 *   nominal     set by the main thread (param/set, graph apply)
 *   contrib     summed modulation contribution in the parameter's domain;
 *               written by the modulation runtime (Milestone 3), 0 until then
 *   modulated   computeModulated(nominal, contrib)
 *   effective   modulated after smoothing; what kernels read
 *
 * update() runs once per quantum and is allocation-free.
 */
import type { ParamLayout, ParamReader, ParamSpec } from '../../types/parameters.ts';
import { computeModulated, fromDomain, sanitizeValue, toDomain } from '../../core/parameters/mapping.ts';

const SMOOTH_NONE = 0;
const SMOOTH_LINEAR = 1;
const SMOOTH_EXP = 2;
const SMOOTH_SLEW = 3;

export class ModuleParams implements ParamReader {
  readonly layout: ParamLayout;
  readonly count: number;
  readonly nominal: Float64Array;
  readonly contrib: Float64Array;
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

  constructor(layout: ParamLayout, nominal: ArrayLike<number>, sampleRate: number, maxFrames: number) {
    this.layout = layout;
    this.#specs = layout.specs;
    this.count = layout.specs.length;
    this.#sampleRate = sampleRate;
    const n = this.count;
    this.nominal = new Float64Array(n);
    this.contrib = new Float64Array(n);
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

  setNominal(index: number, value: number): void {
    if (index < 0 || index >= this.count) return;
    this.nominal[index] = sanitizeValue(this.#specs[index]!, value);
  }

  /** Jump straight to the current modulated values with no smoothing (after reset or panic). */
  snap(): void {
    for (let i = 0; i < this.count; i++) {
      const s = this.#specs[i]!;
      const m = computeModulated(s, this.nominal[i]!, this.contrib[i]!);
      this.modulated[i] = m;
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
      const m = computeModulated(s, this.nominal[i]!, this.contrib[i]!);
      this.modulated[i] = m;
      const kind = this.#kind[i]!;
      const audio = this.#audioRate[i] === 1;
      const buf = this.#buffers[i]!;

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
