/**
 * Modulation graph (ARCHITECTURE §7.4–7.5).
 *
 * Nodes are modules; an edge runs from a connection's source module to its
 * target module. Only edges into modulators create dependencies (a
 * modulator's parameters must be resolved before it ticks); audio modules are
 * sinks. The graph must be acyclic: a connection that would close a loop is
 * rejected with the loop's path.
 *
 * Pure and main-thread/audio-thread neutral: the compiler uses it to produce
 * the evaluation order, the commands and patch loader use it to validate.
 */
import type { ModConnectionId, ModuleId } from '../../types/common.ts';
import type { PatchGraph } from '../../types/graph.ts';
import type { ModConnection, ModValidation } from '../../types/modulation.ts';
import type { ParamSpec } from '../../types/parameters.ts';
import type { DescriptorRegistry } from '../graph/registry.ts';
import { layoutFor } from '../graph/registry.ts';

export function isModulatorType(registry: DescriptorRegistry, type: string): boolean {
  return registry.get(type)?.category === 'modulator';
}

/** Every modulatable parameter of a module (destination discovery). */
export function modulatableParams(registry: DescriptorRegistry, graph: PatchGraph, moduleId: string): ParamSpec[] {
  const m = graph.modules.find((x) => x.id === moduleId);
  const desc = m && registry.get(m.type);
  if (!m || !desc) return [];
  return layoutFor(desc, m.config).specs.filter((s) => s.modulation.eligible && s.serialization === 'value');
}

export const connectionsFrom = (graph: PatchGraph, sourceId: string): ModConnection[] => graph.modulation.filter((c) => c.sourceId === sourceId);
export const connectionsTo = (graph: PatchGraph, moduleId: string, paramId?: string): ModConnection[] =>
  graph.modulation.filter((c) => c.target.moduleId === moduleId && (paramId === undefined || c.target.paramId === paramId));

/** Dependency edges source → target between modulators (adjacency by module ID). */
function dependencyEdges(graph: PatchGraph, registry: DescriptorRegistry, extra?: ModConnection): Map<string, Set<string>> {
  const typeOf = new Map(graph.modules.map((m) => [m.id as string, m.type]));
  const adj = new Map<string, Set<string>>();
  const add = (c: ModConnection) => {
    const tt = typeOf.get(c.target.moduleId);
    if (!tt || !isModulatorType(registry, tt)) return;
    if (!adj.has(c.sourceId)) adj.set(c.sourceId, new Set());
    adj.get(c.sourceId)!.add(c.target.moduleId);
  };
  graph.modulation.forEach(add);
  if (extra) add(extra);
  return adj;
}

/** A path from `from` to `to` along dependency edges, or null. */
function findPath(adj: Map<string, Set<string>>, from: string, to: string): string[] | null {
  const prev = new Map<string, string>();
  const queue = [from];
  const seen = new Set([from]);
  while (queue.length) {
    const n = queue.shift()!;
    if (n === to) {
      const path = [n];
      let p = n;
      while (prev.has(p)) {
        p = prev.get(p)!;
        path.unshift(p);
      }
      return path;
    }
    for (const m of adj.get(n) ?? []) {
      if (seen.has(m)) continue;
      seen.add(m);
      prev.set(m, n);
      queue.push(m);
    }
  }
  return null;
}

/**
 * Topological evaluation order of modulators (Kahn). Returns the cycle's
 * module IDs instead when the graph has one (only possible for a patch that
 * was edited outside the app; commands never create one).
 */
export function modulatorOrder(graph: PatchGraph, registry: DescriptorRegistry): { order: ModuleId[]; cycle: ModuleId[] | null } {
  const mods = graph.modules.filter((m) => isModulatorType(registry, m.type)).map((m) => m.id as string);
  const adj = dependencyEdges(graph, registry);
  const indeg = new Map(mods.map((id) => [id, 0]));
  for (const [, ts] of adj) for (const t of ts) indeg.set(t, (indeg.get(t) ?? 0) + 1);
  // Stable: keep workspace order among ready nodes.
  const ready = mods.filter((id) => indeg.get(id) === 0);
  const order: string[] = [];
  while (ready.length) {
    const n = ready.shift()!;
    order.push(n);
    for (const t of adj.get(n) ?? []) {
      indeg.set(t, indeg.get(t)! - 1);
      if (indeg.get(t) === 0) ready.push(t);
    }
  }
  if (order.length === mods.length) return { order: order as ModuleId[], cycle: null };
  const left = mods.filter((id) => !order.includes(id));
  for (const a of left) for (const b of adj.get(a) ?? []) {
    const back = findPath(adj, b, a);
    if (back) return { order: order as ModuleId[], cycle: [a, ...back] as ModuleId[] };
  }
  return { order: order as ModuleId[], cycle: left as ModuleId[] };
}

/** Full validation of a proposed (or existing, with ignoreId) connection. */
export function validateModConnection(graph: PatchGraph, registry: DescriptorRegistry, c: ModConnection, opts: { ignoreId?: ModConnectionId } = {}): ModValidation {
  const name = (id: string) => graph.modules.find((m) => m.id === id)?.name ?? id;
  const src = graph.modules.find((m) => m.id === c.sourceId);
  if (!src) return { ok: false, reason: 'unknown-source', message: `Modulation source "${c.sourceId}" doesn't exist` };
  if (!isModulatorType(registry, src.type)) return { ok: false, reason: 'not-a-modulator', message: `${src.name} is not a modulator; only modulators can be modulation sources` };
  const dst = graph.modules.find((m) => m.id === c.target.moduleId);
  if (!dst) return { ok: false, reason: 'unknown-target', message: `Modulation target "${c.target.moduleId}" doesn't exist` };
  const desc = registry.get(dst.type);
  const spec = desc ? layoutFor(desc, dst.config).specs.find((s) => s.id === c.target.paramId) : undefined;
  if (!spec) return { ok: false, reason: 'unknown-target', message: `${dst.name} has no parameter "${c.target.paramId}"` };
  if (!spec.modulation.eligible || spec.serialization !== 'value') return { ok: false, reason: 'param-not-modulatable', message: `${dst.name} › ${spec.label} can't be modulated` };
  if (c.sourceId === c.target.moduleId) return { ok: false, reason: 'self-modulation', message: `${src.name} can't modulate its own parameters (that would be a feedback loop)` };
  if (c.mapping === 'log' && !(spec.min > 0)) return { ok: false, reason: 'invalid-mapping', message: `Log mapping needs a range above zero; ${spec.label} goes from ${spec.min}` };
  const others = opts.ignoreId ? { ...graph, modulation: graph.modulation.filter((x) => x.id !== opts.ignoreId) } : graph;
  if (isModulatorType(registry, dst.type)) {
    const adj = dependencyEdges(others, registry);
    const back = findPath(adj, c.target.moduleId, c.sourceId);
    if (back) {
      const path = [c.sourceId, ...back] as ModuleId[];
      return { ok: false, reason: 'cycle', path, message: `That would create a modulation loop: ${path.map(name).join(' → ')}` };
    }
  }
  return { ok: true };
}

/**
 * Connections that can't be evaluated right now, with the reason (for example a
 * target parameter that disappeared when Gen's component count was lowered).
 * They stay in the patch (and come back if the parameter does) but the
 * compiler leaves them out and the UI lists them as inactive.
 */
export function inactiveModConnections(graph: PatchGraph, registry: DescriptorRegistry): Map<string, string> {
  const out = new Map<string, string>();
  const kept: ModConnection[] = [];
  for (const c of graph.modulation) {
    const v = validateModConnection({ ...graph, modulation: kept }, registry, c);
    if (v.ok) kept.push(c);
    else out.set(c.id, v.message);
  }
  return out;
}
