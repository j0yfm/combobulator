/**
 * Modulation mathematics (ARCHITECTURE §7.2–7.3). Pure, allocation-free,
 * shared by the audio thread (runtime) and the main thread (UI ranges, tests).
 *
 * One connection:
 *   s0  native source value: −1..1 (bipolar) or 0..1 (unipolar)
 *   s1  converted to the connection's polarity; invert flips it (bipolar −s, unipolar 1 − s)
 *   s2  curve: parameter/linear (identity), exponential (bend), stepped (quantise)
 *   x   amount · s2 + offset, clipped to [rangeMin, rangeMax] when set
 *   relative: contribution = x · span, added in the connection's space
 *   absolute: target = lerp(lo, hi, unipolar(s2)) in normalised units, weighted by |amount|
 *
 * Accumulation per destination parameter (computeModulatedAcc):
 *   1. base: nominal, or the weighted mean of absolute targets blended with nominal
 *   2. + Σ parameter-domain contributions (octaves / dB / physical / normalised)
 *   3. + Σ normalised contributions
 *   4. + Σ linear contributions (physical units)
 *   5. × 2^(Σ octave contributions)
 *   6. range policy (clamp / wrap / fold) in the parameter's domain; discrete values are quantised.
 * Within each stage contributions are summed, so the order of connections never matters.
 */
import type { ParamSpec } from '../../types/parameters.ts';
import type { ModConnection, ModCurve, ModMapping, ModPolarity } from '../../types/modulation.ts';
import { applyRangePolicy, clamp, fromDomain, isDiscrete, toDomain, toNormalized } from '../parameters/mapping.ts';

/** Accumulation spaces. */
export const SPACE_PARAM = 0;
export const SPACE_NORM = 1;
export const SPACE_LIN = 2;
export const SPACE_OCT = 3;
export const SPACE_ABS = 4;

/** Curve codes for the audio thread (no string compares on the hot path). */
export const CURVE_LINEAR = 0;
export const CURVE_EXP = 1;
export const CURVE_STEPPED = 2;

export function curveCode(c: ModCurve): { code: number; param: number } {
  switch (c.kind) {
    case 'exponential':
      return { code: CURVE_EXP, param: clamp(c.amount, -1, 1) };
    case 'stepped':
      return { code: CURVE_STEPPED, param: Math.max(2, Math.round(c.steps)) };
    default:
      return { code: CURVE_LINEAR, param: 0 };
  }
}

/** Polarity conversion, invert and curve: native source value → shaped value. */
export function shapeSource(v: number, native: ModPolarity, polarity: ModPolarity, invert: boolean, curve: number, curveParam: number): number {
  let s = v;
  if (native !== polarity) s = polarity === 'bipolar' ? 2 * s - 1 : (s + 1) * 0.5;
  if (invert) s = polarity === 'bipolar' ? -s : 1 - s;
  if (curve === CURVE_EXP && curveParam !== 0) {
    // Bend: |s|^k with k = 2^(3·amount) (amount > 0: slow start; < 0: fast start); sign kept.
    const k = Math.pow(2, 3 * curveParam);
    s = s < 0 ? -Math.pow(-s, k) : Math.pow(s, k);
  } else if (curve === CURVE_STEPPED) {
    const n = curveParam - 1;
    s = polarity === 'bipolar' ? (Math.round(((s + 1) / 2) * n) / n) * 2 - 1 : Math.round(s * n) / n;
  }
  return s;
}

/**
 * Space and span (contribution at amount 1) for a connection's mapping on a parameter.
 * Returns span 0 when the mapping can't apply (log mapping on a range that includes 0).
 */
export function mappingSpace(spec: ParamSpec, mapping: ModMapping): { space: number; span: number } {
  switch (mapping) {
    case 'normalized':
      return { space: SPACE_NORM, span: 1 };
    case 'linear':
      return { space: SPACE_LIN, span: spec.max - spec.min };
    case 'log':
      return spec.min > 0 && spec.max > spec.min ? { space: SPACE_OCT, span: Math.log2(spec.max / spec.min) } : { space: SPACE_OCT, span: 0 };
    default:
      return { space: SPACE_PARAM, span: spec.modulation.span };
  }
}

/** Scaled, offset and range-clipped value (units of the span; −1..1 typical). */
export function scaleShaped(s: number, amount: number, offset: number, rangeMin: number, rangeMax: number): number {
  const x = amount * s + offset;
  return x < rangeMin ? rangeMin : x > rangeMax ? rangeMax : x;
}

/** Absolute target in normalised units for a shaped value (unipolar view of s). */
export function absoluteTarget(s: number, polarity: ModPolarity, lo: number, hi: number): number {
  const u = polarity === 'bipolar' ? (s + 1) * 0.5 : s;
  return lo + clamp(u, 0, 1) * (hi - lo);
}

/** Accumulated contributions for one destination parameter. */
export interface ModAccumulator {
  param: number;
  norm: number;
  lin: number;
  oct: number;
  absSum: number;
  absWeight: number;
}

export const emptyAccumulator = (): ModAccumulator => ({ param: 0, norm: 0, lin: 0, oct: 0, absSum: 0, absWeight: 0 });

/** Nominal + accumulated contributions → a valid modulated value (see the header for the stages). */
export function computeModulatedAcc(spec: ParamSpec, nominal: number, param: number, norm: number, lin: number, oct: number, absSum: number, absWeight: number, quantize = true): number {
  let v = nominal;
  if (absWeight > 0) {
    const nomN = toNormalized(spec, nominal);
    const n = (absSum + Math.max(0, 1 - absWeight) * nomN) / Math.max(1, absWeight);
    v = fromNormalizedContinuous(spec, n);
  }
  if (param === 0 && norm === 0 && lin === 0 && oct === 0) return sanitizeFinite(spec, v, quantize);
  const normDomain = spec.modulation.domain === 'normalized' || spec.modulation.domain === 'stepped';
  if (param !== 0) v = normDomain ? extendFromNormalized(spec, toNormalized(spec, v) + param) : fromDomain(spec, toDomain(spec, v) + param);
  if (norm !== 0) v = fromNormalizedContinuous(spec, toNormalized(spec, v) + norm);
  if (lin !== 0) v = v + lin;
  if (oct !== 0 && v > 0) v = v * Math.pow(2, oct);
  if (!Number.isFinite(v)) return spec.default;
  // Clamp: exact bounds in physical units (no domain round-off).
  if (spec.modulation.range === 'clamp') return sanitizeFinite(spec, v, quantize);
  // Wrap and fold act in the parameter's domain, then back to a valid physical value.
  const d = applyRangePolicy(spec, toDomainUnclamped(spec, v));
  const out = normDomain ? fromNormalizedContinuous(spec, d) : fromDomain(spec, d);
  return sanitizeFinite(spec, out, quantize);
}

/** toDomain without clamping first, so wrap and fold see the true excursion. */
function toDomainUnclamped(spec: ParamSpec, v: number): number {
  const dom = spec.modulation.domain;
  if (dom === 'normalized' || dom === 'stepped') {
    // Normalised position extended linearly beyond the ends.
    if (v < spec.min) return -((spec.min - v) / (spec.max - spec.min || 1));
    if (v > spec.max) return 1 + (v - spec.max) / (spec.max - spec.min || 1);
  }
  return toDomain(spec, v);
}

function sanitizeFinite(spec: ParamSpec, v: number, quantize = true): number {
  if (!Number.isFinite(v)) return spec.default;
  const c = clamp(v, spec.min, spec.max);
  return quantize && isDiscrete(spec) ? Math.round(c) : c;
}

/** Normalised → physical, extended linearly beyond [0, 1] so wrap and fold policies see the excursion. */
function extendFromNormalized(spec: ParamSpec, n: number): number {
  if (n < 0) return spec.min + n * (spec.max - spec.min);
  if (n > 1) return spec.max + (n - 1) * (spec.max - spec.min);
  return fromNormalizedContinuous(spec, n);
}

/** fromNormalized without the discrete rounding (the caller quantises, with hysteresis). */
function fromNormalizedContinuous(spec: ParamSpec, n: number): number {
  const t = clamp(n, 0, 1);
  const m = spec.mapping;
  if (m.kind === 'log') return spec.min * Math.pow(spec.max / spec.min, t);
  if (m.kind === 'power') return spec.min + Math.pow(t, m.curve) * (spec.max - spec.min);
  return spec.min + t * (spec.max - spec.min);
}

/**
 * Extremes a destination can reach from its nominal value under the given
 * connections (for the UI's range band): each connection swept across its full
 * shaped range, assuming all reach their extremes together.
 */
export function modulationRange(spec: ParamSpec, nominal: number, conns: readonly ModConnection[], nativePolarityOf: (c: ModConnection) => ModPolarity): [number, number] {
  const lo = emptyAccumulator();
  const hi = emptyAccumulator();
  for (const c of conns) {
    if (!c.enabled) continue;
    const cc = curveCode(c.curve);
    const native = nativePolarityOf(c);
    // Every stage is monotonic, so the extremes come from the native range's ends.
    const ends = [native === 'bipolar' ? -1 : 0, 1].map((v) => shapeSource(v, native, c.polarity, c.invert, cc.code, cc.param));
    const rmin = c.rangeMin ?? -Infinity;
    const rmax = c.rangeMax ?? Infinity;
    if (c.mode === 'absolute') {
      const t = ends.map((s) => absoluteTarget(s, c.polarity, c.rangeMin ?? 0, c.rangeMax ?? 1));
      const w = Math.min(1, Math.abs(c.amount));
      lo.absSum += w * Math.min(...t);
      hi.absSum += w * Math.max(...t);
      lo.absWeight += w;
      hi.absWeight += w;
      continue;
    }
    const { space, span } = mappingSpace(spec, c.mapping);
    const xs = ends.map((s) => scaleShaped(s, c.amount, c.offset, rmin, rmax) * span);
    const a = Math.min(...xs);
    const b = Math.max(...xs);
    const add = (acc: ModAccumulator, v: number) => {
      if (space === SPACE_PARAM) acc.param += v;
      else if (space === SPACE_NORM) acc.norm += v;
      else if (space === SPACE_LIN) acc.lin += v;
      else acc.oct += v;
    };
    add(lo, a);
    add(hi, b);
  }
  const vlo = computeModulatedAcc(spec, nominal, lo.param, lo.norm, lo.lin, lo.oct, lo.absSum, lo.absWeight);
  const vhi = computeModulatedAcc(spec, nominal, hi.param, hi.norm, hi.lin, hi.oct, hi.absSum, hi.absWeight);
  if (spec.modulation.range !== 'clamp') return [spec.min, spec.max];
  return [Math.min(vlo, vhi), Math.max(vlo, vhi)];
}
