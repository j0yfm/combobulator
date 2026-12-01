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
import type { ParamSpec } from '../../types/parameters.ts';
import type { PatchGraph } from '../../types/graph.ts';
import type { ModTarget } from '../../types/modulation.ts';
import { hashSeed } from '../graph/ops.ts';
import { createModConnection, modConnectionId, sanitizeModConnection } from '../modulation/connection.ts';
import { isModulatorType, modulatableParams, validateModConnection } from '../modulation/graph.ts';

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
  /** Parameters never changed (the user's locks plus any extra exclusions). */
  excluded?: ReadonlySet<string>;
  /**
   * Randomise only these parameters ("selected parameter randomisation"). A
   * parameter chosen explicitly is randomised even if its spec leaves it out
   * by default (an output gain, say), within its spec's sub-range and maximum step.
   */
  only?: ReadonlySet<string>;
}

/** Per-module seed derived from a pass seed, so a module's result doesn't depend on module order. */
export const moduleSeed = (seed: Seed, moduleId: string): Seed => hashSeed(moduleId, seed);

/** A fresh seed (main thread). */
export const freshSeed = (): Seed => (Math.random() * 2 ** 32) >>> 0;

function genericValue(spec: ParamSpec, cur: number, random: () => number, intensity: number, force: boolean): number | undefined {
  const r = spec.randomization;
  if ((!r.enabled && !force) || spec.serialization !== 'value' || spec.type === 'trigger') return undefined;
  if (spec.type === 'enum' || spec.type === 'integer' || spec.type === 'boolean') {
    if (random() > intensity) return undefined;
    const allowed: number[] = [];
    for (let v = spec.min; v <= spec.max; v++) if (!r.exclude?.includes(v)) allowed.push(v);
    return allowed.length ? allowed[Math.floor(random() * allowed.length)]! : undefined;
  }
  const lo = r.min !== undefined ? toNormalized(spec, r.min) : 0;
  const hi = r.max !== undefined ? toNormalized(spec, r.max) : 1;
  const dev = (r.maxDeviation ?? 1) * intensity;
  const n = Math.min(hi, Math.max(lo, toNormalized(spec, cur) + (random() * 2 - 1) * dev));
  return sanitizeValue(spec, fromNormalized(spec, n));
}

export function randomizeValues(doc: PatchDocument, registry: DescriptorRegistry, id: ModuleId, opts: RandomizeOptions): ParamValues {
  const m = doc.graph.modules.find((x) => x.id === id);
  const desc = m && registry.get(m.type);
  if (!m || !desc) throw new CommandError(`Unknown module ${id}`, 'unknown-module');
  const random = seededRandom(opts.seed);
  const intensity = Math.max(0, Math.min(1, opts.intensity));
  const excluded = new Set(opts.excluded ?? []);
  const only = opts.only;
  if (only) for (const s of layoutFor(desc, m.config).specs) if (!only.has(s.id)) excluded.add(s.id);
  const layout = layoutFor(desc, m.config);
  const next: ParamValues = { ...m.params };
  if (intensity === 0) return next;
  const touched = new Set<string>();

  if (desc.randomize) {
    const proposed = desc.randomize({ random, intensity, excluded, current: m.params, config: m.config, descriptor: desc });
    for (const [k, v] of Object.entries(proposed)) {
      const i = layout.indexOf[k];
      const spec = i === undefined ? undefined : layout.specs[i];
      if (spec && v !== undefined && !excluded.has(k) && spec.serialization === 'value') {
        next[k] = sanitizeValue(spec, v);
        touched.add(k);
      }
    }
    if (!only) return next;
  }
  // Generic: every allowed parameter, or (selected mode) every selected one the strategy didn't set.
  for (const spec of layout.specs) {
    if (excluded.has(spec.id) || touched.has(spec.id)) continue;
    const v = genericValue(spec, m.params[spec.id] ?? spec.default, random, intensity, !!only);
    if (v !== undefined) next[spec.id] = v;
  }
  return next;
}

/** The user's locks for a module, merged with extra exclusions. */
export function lockedParams(doc: PatchDocument, id: ModuleId, extra?: ReadonlySet<string>): Set<string> {
  return new Set([...(doc.random.locked[id] ?? []), ...(extra ?? [])]);
}

/** Randomise one module (honours the patch's locks; records the seed). */
export function randomizeModule(doc: PatchDocument, registry: DescriptorRegistry, id: ModuleId, opts: RandomizeOptions): PatchDocument {
  const o: RandomizeOptions = { ...opts, seed: moduleSeed(opts.seed, id), excluded: lockedParams(doc, id, opts.excluded) };
  const params = randomizeValues(doc, registry, id, o);
  return { ...doc, graph: updateModule(doc.graph, id, (m) => ({ ...m, params })), random: { ...doc.random, lastSeed: opts.seed >>> 0 }, modifiedAt: Date.now() };
}

export interface PatchRandomizeOptions {
  seed: Seed;
  intensity: number;
  /** Modules to include (default: all except the patch's skip list). */
  modules?: readonly ModuleId[];
  /** Override the patch's modulation settings. */
  modulation?: { vary: boolean; add: number };
}

/**
 * Randomise the whole patch: every included module with its own strategy and
 * its own derived seed, then (per the patch's settings) the modulation.
 * Structure (modules, connections) is never changed, except that new
 * modulation connections may be added when `modulation.add` > 0.
 */
export function randomizePatch(doc: PatchDocument, registry: DescriptorRegistry, opts: PatchRandomizeOptions): PatchDocument {
  const skip = new Set(doc.random.skipModules);
  const ids = opts.modules ?? doc.graph.modules.filter((m) => !skip.has(m.id)).map((m) => m.id);
  let graph = doc.graph;
  for (const id of ids) {
    if (!graph.modules.some((m) => m.id === id)) continue;
    const params = randomizeValues({ ...doc, graph }, registry, id, { seed: moduleSeed(opts.seed, id), intensity: opts.intensity, excluded: lockedParams(doc, id) });
    graph = updateModule(graph, id, (m) => ({ ...m, params }));
  }
  let next: PatchDocument = { ...doc, graph };
  const mod = opts.modulation ?? doc.random.modulation;
  if (mod.vary || mod.add > 0) next = randomizeModulation(next, registry, { seed: hashSeed('modulation', opts.seed), intensity: opts.intensity, vary: mod.vary, add: mod.add, modules: ids });
  return { ...next, random: { ...doc.random, lastSeed: opts.seed >>> 0 }, modifiedAt: Date.now() };
}

export interface ModRandomizeOptions {
  seed: Seed;
  intensity: number;
  /** Vary amount, offset and polarity of existing connections. */
  vary: boolean;
  /** 0..1: chance per modulator of adding one new connection. */
  add: number;
  /** Limit to connections whose target module is in this list. */
  modules?: readonly ModuleId[];
}

/**
 * Modulation randomisation. Existing connections keep their source and
 * target; their amount moves by up to ±0.5 × intensity (keeping its sign
 * unless intensity is high), offset by ±0.3 × intensity, and polarity flips
 * occasionally. New connections go only to eligible, unlocked parameters of
 * included modules, never create a cycle (each is validated), and start
 * modest (|amount| 0.1–0.4).
 */
export function randomizeModulation(doc: PatchDocument, registry: DescriptorRegistry, opts: ModRandomizeOptions): PatchDocument {
  const r = seededRandom(opts.seed);
  const k = Math.max(0, Math.min(1, opts.intensity));
  const included = opts.modules ? new Set<string>(opts.modules) : null;
  const locked = (c: { target: { moduleId: string; paramId: string } }) => doc.random.locked[c.target.moduleId]?.includes(c.target.paramId) ?? false;
  let modulation = doc.graph.modulation;
  if (opts.vary && k > 0) {
    modulation = modulation.map((c) => {
      if ((included && !included.has(c.target.moduleId)) || locked(c)) return c;
      let amount = c.amount + (r() * 2 - 1) * 0.5 * k;
      if (k < 0.7 && Math.sign(amount) !== Math.sign(c.amount) && c.amount !== 0) amount = Math.sign(c.amount) * Math.max(0.05, Math.abs(amount));
      const flip = r() < 0.15 * k;
      return sanitizeModConnection({
        ...c,
        amount: Math.max(-1, Math.min(1, amount)),
        offset: Math.max(-1, Math.min(1, c.offset + (r() * 2 - 1) * 0.3 * k)),
        polarity: flip ? (c.polarity === 'bipolar' ? 'unipolar' : 'bipolar') : c.polarity,
      });
    });
  }
  let graph: PatchGraph = { ...doc.graph, modulation };
  if (opts.add > 0) {
    const sources = graph.modules.filter((m) => isModulatorType(registry, m.type));
    const targets = graph.modules.filter((m) => !isModulatorType(registry, m.type) && (!included || included.has(m.id)));
    for (const src of sources) {
      if (r() >= opts.add || !targets.length) continue;
      for (let attempt = 0; attempt < 8; attempt++) {
        const t = targets[Math.floor(r() * targets.length)]!;
        const params = modulatableParams(registry, graph, t.id).filter((p) => !(doc.random.locked[t.id] ?? []).includes(p.id) && p.type !== 'boolean');
        if (!params.length) continue;
        const p = params[Math.floor(r() * params.length)]!;
        if (graph.modulation.some((c) => c.sourceId === src.id && c.target.moduleId === t.id && c.target.paramId === p.id)) continue;
        const target = { moduleId: t.id, paramId: p.id } as ModTarget;
        const id = modConnectionId(src.id, target, new Set(graph.modulation.map((c) => c.id)));
        const amount = (r() < 0.5 ? -1 : 1) * (0.1 + r() * 0.3);
        const c = createModConnection(id, src.id, target, doc.random.masterSeed, { amount });
        if (!validateModConnection(graph, registry, c).ok) continue;
        graph = { ...graph, modulation: [...graph.modulation, c] };
        break;
      }
    }
  }
  return { ...doc, graph, modifiedAt: Date.now() };
}
