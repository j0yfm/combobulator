/**
 * Parameter mapping maths (Module Reference §1.2–1.3, ARCHITECTURE §4).
 * Pure functions, allocation-free, safe on the audio thread.
 */
import type { ParamSpec } from '../../types/parameters.ts';

const LOG2 = Math.log(2);

export function clamp(x: number, lo: number, hi: number): number {
  return x < lo ? lo : x > hi ? hi : x;
}

/** True for parameter types that hold whole-number values. */
export function isDiscrete(spec: ParamSpec): boolean {
  return spec.type === 'integer' || spec.type === 'enum' || spec.type === 'boolean' || spec.type === 'trigger';
}

/** Coerce any input into a legal physical value: finite, in range, quantised for discrete types. */
export function sanitizeValue(spec: ParamSpec, value: number): number {
  if (!Number.isFinite(value)) return spec.default;
  const v = clamp(value, spec.min, spec.max);
  return isDiscrete(spec) ? Math.round(v) : v;
}

/** Physical → normalised position n ∈ [0, 1]. */
export function toNormalized(spec: ParamSpec, value: number): number {
  const { min, max } = spec;
  if (max === min) return 0;
  const v = clamp(value, min, max);
  const m = spec.mapping;
  switch (m.kind) {
    case 'log':
      return Math.log(v / min) / Math.log(max / min);
    case 'power': {
      const t = (v - min) / (max - min);
      return Math.pow(t, 1 / m.curve);
    }
    case 'linear':
    case 'decibel':
    case 'stepped':
      return (v - min) / (max - min);
  }
}

/** Normalised position → physical value (quantised for discrete types). */
export function fromNormalized(spec: ParamSpec, n: number): number {
  const { min, max } = spec;
  const t = clamp(n, 0, 1);
  const m = spec.mapping;
  let v: number;
  switch (m.kind) {
    case 'log':
      v = min * Math.pow(max / min, t);
      break;
    case 'power':
      v = min + Math.pow(t, m.curve) * (max - min);
      break;
    case 'linear':
    case 'decibel':
    case 'stepped':
      v = min + t * (max - min);
      break;
  }
  if (isDiscrete(spec)) v = Math.round(v);
  return clamp(v, min, max);
}

/**
 * Physical → modulation domain (DSP_NOTES §13).
 * octaves: log2(p); decibels and physical: p; normalized and stepped: n(p).
 */
export function toDomain(spec: ParamSpec, value: number): number {
  switch (spec.modulation.domain) {
    case 'octaves':
      return Math.log(Math.max(value, 1e-12)) / LOG2;
    case 'decibels':
    case 'physical':
      return value;
    case 'normalized':
    case 'stepped':
      return toNormalized(spec, value);
  }
}

export function fromDomain(spec: ParamSpec, d: number): number {
  switch (spec.modulation.domain) {
    case 'octaves':
      return Math.pow(2, d);
    case 'decibels':
    case 'physical':
      return d;
    case 'normalized':
    case 'stepped':
      return fromNormalized(spec, d);
  }
}

/** Domain-space bounds equivalent to [min, max]. */
export function domainMin(spec: ParamSpec): number {
  return spec.modulation.domain === 'normalized' || spec.modulation.domain === 'stepped' ? 0 : toDomain(spec, spec.min);
}
export function domainMax(spec: ParamSpec): number {
  return spec.modulation.domain === 'normalized' || spec.modulation.domain === 'stepped' ? 1 : toDomain(spec, spec.max);
}

/** Apply the parameter's range policy to a domain value. */
export function applyRangePolicy(spec: ParamSpec, d: number): number {
  const lo = domainMin(spec);
  const hi = domainMax(spec);
  if (!Number.isFinite(d)) return lo;
  const span = hi - lo;
  if (span <= 0) return lo;
  switch (spec.modulation.range) {
    case 'clamp':
      return clamp(d, lo, hi);
    case 'wrap': {
      let r = (d - lo) % span;
      if (r < 0) r += span;
      return lo + r;
    }
    case 'fold': {
      const period = 2 * span;
      let r = (d - lo) % period;
      if (r < 0) r += period;
      return lo + (r <= span ? r : period - r);
    }
  }
}

/**
 * Nominal + summed domain contributions → modulated value (ARCHITECTURE §4.2).
 * With contribution 0 this returns the sanitised nominal value exactly.
 */
export function computeModulated(spec: ParamSpec, nominal: number, contribution: number): number {
  if (contribution === 0) return sanitizeValue(spec, nominal);
  const d = applyRangePolicy(spec, toDomain(spec, nominal) + contribution);
  return sanitizeValue(spec, fromDomain(spec, d));
}

/** dB → linear amplitude, honouring "min means silence" for decibel-mapped parameters. */
export function dbToGain(db: number): number {
  return Math.pow(10, db / 20);
}
export function gainToDb(g: number): number {
  return g > 0 ? 20 * Math.log10(g) : -Infinity;
}

/** Linear amplitude for a decibel-mapped parameter's physical value. */
export function decibelParamToGain(spec: ParamSpec, db: number): number {
  if (spec.mapping.kind === 'decibel' && spec.mapping.silenceBelowMin && db <= spec.min) return 0;
  return dbToGain(db);
}
