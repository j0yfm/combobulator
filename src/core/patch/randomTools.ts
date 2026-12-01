/**
 * Building blocks for module randomisation strategies (Module Reference §16.3).
 *
 * A strategy proposes a fresh, sensible *suggestion* for each parameter; the
 * tools then blend it with the current value by the intensity, in the
 * parameter's own domain (octaves for frequency and time, dB for gain, the
 * control position otherwise). Intensity 1 takes the suggestion; 0.3 moves
 * 30% of the way toward it. Discrete choices (enums, switches) change with a
 * probability that grows with intensity. Locked and excluded parameters are
 * never written.
 */
import type { RandomizeContext } from '../../types/modules.ts';
import type { ParamSpec } from '../../types/parameters.ts';
import { layoutFor } from '../graph/registry.ts';
import { fromNormalized, sanitizeValue, toNormalized } from '../parameters/mapping.ts';

export interface RandomTools {
  r: () => number;
  intensity: number;
  /** Current value (after any change made earlier in this pass). */
  get(id: string): number;
  /** Is this parameter free to change? */
  free(id: string): boolean;
  /** Blend toward a suggestion (continuous parameters). */
  cont(id: string, suggestion: number): void;
  /** Switch to a suggestion with probability intensity × weight (discrete parameters). */
  disc(id: string, suggestion: number, weight?: number): void;
  /** Write an exact value (used for fix-ups that keep a constraint true). */
  set(id: string, value: number): void;
  /** Uniform in [lo, hi]. */
  range(lo: number, hi: number): number;
  /** Log-uniform in [lo, hi] (lo, hi > 0). */
  logRange(lo: number, hi: number): number;
  /** Biased toward lo: x^k scaled into [lo, hi]. */
  skew(lo: number, hi: number, k: number): number;
  pick<T>(items: readonly T[]): T;
  chance(p: number): boolean;
  readonly out: Record<string, number>;
}

export function randomTools(ctx: RandomizeContext): RandomTools {
  const layout = layoutFor(ctx.descriptor, ctx.config);
  const spec = (id: string): ParamSpec | undefined => {
    const i = layout.indexOf[id];
    return i === undefined ? undefined : layout.specs[i];
  };
  const out: Record<string, number> = {};
  const r = ctx.random;
  const t: RandomTools = {
    r,
    intensity: ctx.intensity,
    out,
    get: (id) => out[id] ?? ctx.current[id] ?? spec(id)?.default ?? 0,
    free: (id) => !!spec(id) && !ctx.excluded.has(id),
    cont(id, suggestion) {
      const s = spec(id);
      if (!s || ctx.excluded.has(id)) return;
      const n0 = toNormalized(s, t.get(id));
      const n1 = toNormalized(s, sanitizeValue(s, suggestion));
      out[id] = sanitizeValue(s, fromNormalized(s, n0 + (n1 - n0) * ctx.intensity));
    },
    disc(id, suggestion, weight = 1) {
      const s = spec(id);
      if (!s || ctx.excluded.has(id)) return;
      if (r() < ctx.intensity * weight) out[id] = sanitizeValue(s, suggestion);
    },
    set(id, value) {
      const s = spec(id);
      if (s && !ctx.excluded.has(id)) out[id] = sanitizeValue(s, value);
    },
    range: (lo, hi) => lo + r() * (hi - lo),
    logRange: (lo, hi) => lo * Math.pow(hi / lo, r()),
    skew: (lo, hi, k) => lo + Math.pow(r(), k) * (hi - lo),
    pick: (items) => items[Math.floor(r() * items.length)]!,
    chance: (p) => r() < p,
  };
  return t;
}
