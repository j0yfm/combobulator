/**
 * Parameter-aware randomisation (Governing Spec §12; Module Reference §16).
 * Pure and seeded: the same seed, intensity and document always give the same result.
 *
 *  - A module's own strategy (descriptor.randomize) is used when present.
 *  - Otherwise each parameter is moved according to its ParamSpec.randomization:
 *      excluded parameters (spec.enabled = false, or the user's exclusions) never change
 *      continuous: a step in the normalised domain of up to ±maxDeviation × intensity
 *        (log parameters move in octaves, dB in dB), kept inside the optional sub-range
 *      enum, integer: a random allowed value (with probability = intensity)
 */
import type { ModuleId, Seed } from '../../types/common.ts';
import type { PatchDocument } from '../../types/patch.ts';
import type { ParamValues } from '../../types/parameters.ts';
import type { DescriptorRegistry } from '../graph/registry.ts';
import { layoutFor } from '../graph/registry.ts';
import { fromNormalized, sanitizeValue, toNormalized } from '../parameters/mapping.ts';
import { updateModule } from '../graph/ops.ts';
import { CommandError } from './commands.ts';

/** mulberry32: tiny seeded PRNG for main-thread randomisation. */
export function seededRandom(seed: Seed): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface RandomizeOptions {
  seed: Seed;
  /** 0..1 */
  intensity: number;
  excluded?: ReadonlySet<string>;
}

export function randomizeValues(doc: PatchDocument, registry: DescriptorRegistry, id: ModuleId, opts: RandomizeOptions): ParamValues {
  const m = doc.graph.modules.find((x) => x.id === id);
  const desc = m && registry.get(m.type);
  if (!m || !desc) throw new CommandError(`Unknown module ${id}`, 'unknown-module');
  const random = seededRandom(opts.seed);
  const intensity = Math.max(0, Math.min(1, opts.intensity));
  const excluded = opts.excluded ?? new Set<string>();
  const layout = layoutFor(desc, m.config);
  const next: ParamValues = { ...m.params };
  if (intensity === 0) return next;

  if (desc.randomize) {
    const proposed = desc.randomize({ random, intensity, excluded, current: m.params, config: m.config });
    for (const [k, v] of Object.entries(proposed)) {
      const i = layout.indexOf[k];
      const spec = i === undefined ? undefined : layout.specs[i];
      if (spec && v !== undefined && !excluded.has(k)) next[k] = sanitizeValue(spec, v);
    }
    return next;
  }

  for (const spec of layout.specs) {
    const r = spec.randomization;
    if (!r.enabled || excluded.has(spec.id) || spec.serialization !== 'value') continue;
    const cur = m.params[spec.id] ?? spec.default;
    if (spec.type === 'enum' || spec.type === 'integer' || spec.type === 'boolean') {
      if (random() > intensity) continue;
      const allowed: number[] = [];
      for (let v = spec.min; v <= spec.max; v++) if (!r.exclude?.includes(v)) allowed.push(v);
      if (allowed.length) next[spec.id] = allowed[Math.floor(random() * allowed.length)]!;
      continue;
    }
    const lo = r.min !== undefined ? toNormalized(spec, r.min) : 0;
    const hi = r.max !== undefined ? toNormalized(spec, r.max) : 1;
    const dev = (r.maxDeviation ?? 1) * intensity;
    const n = Math.min(hi, Math.max(lo, toNormalized(spec, cur) + (random() * 2 - 1) * dev));
    next[spec.id] = sanitizeValue(spec, fromNormalized(spec, n));
  }
  return next;
}

export function randomizeModule(doc: PatchDocument, registry: DescriptorRegistry, id: ModuleId, opts: RandomizeOptions): PatchDocument {
  const params = randomizeValues(doc, registry, id, opts);
  return { ...doc, graph: updateModule(doc.graph, id, (m) => ({ ...m, params })), modifiedAt: Date.now() };
}
