/**
 * Immutable patch-graph operations. Every function returns a new PatchGraph
 * and never mutates its input, which keeps undo/redo and engine diffing simple.
 */
import type { AudioConnectionId, JsonObject, ModuleId, Seed } from '../../types/common.ts';
import type { AudioConnection, AudioEndpoint, ModuleInstance, PatchGraph } from '../../types/graph.ts';
import type { ModuleDescriptor } from '../../types/modules.ts';
import type { ParamValues } from '../../types/parameters.ts';
import type { DescriptorRegistry } from './registry.ts';
import { layoutFor } from './registry.ts';
import { resolveValues } from '../parameters/ParameterSet.ts';
import { sanitizeValue } from '../parameters/mapping.ts';
import { validateAudioGraph } from './validate.ts';

export function createGraph(): PatchGraph {
  return { modules: [], audio: [], modulation: [] };
}

export function newId(prefix: string): string {
  const uuid =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${uuid.slice(0, 8)}`;
}

/** 32-bit seed from a string (FNV-1a), used to derive per-module seeds deterministically. */
export function hashSeed(text: string, base: Seed = 0x811c9dc5): Seed {
  let h = base >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export function createModuleInstance(
  desc: ModuleDescriptor,
  opts: { id?: string; name?: string; seed?: Seed; config?: JsonObject; params?: ParamValues } = {},
): ModuleInstance {
  const id = (opts.id ?? newId(desc.type)) as ModuleId;
  const config = desc.sanitizeConfig({ ...desc.defaultConfig(), ...(opts.config ?? {}) });
  const { values } = resolveValues(layoutFor(desc, config), opts.params ?? {});
  return {
    id,
    type: desc.type,
    version: desc.version,
    name: opts.name ?? desc.displayName,
    config,
    params: values,
    bypass: false,
    collapsed: false,
    state: null,
    assets: Object.fromEntries(desc.assetSlots.map((s) => [s.id, null])),
    snapshots: [],
    seed: opts.seed ?? hashSeed(id),
  };
}

export function addModule(graph: PatchGraph, instance: ModuleInstance, index = graph.modules.length): PatchGraph {
  if (graph.modules.some((m) => m.id === instance.id)) throw new Error(`Module ${instance.id} already exists`);
  const modules = graph.modules.slice();
  modules.splice(Math.max(0, Math.min(index, modules.length)), 0, instance);
  return { ...graph, modules };
}

const touches = (e: AudioEndpoint, id: ModuleId) => e.kind === 'module' && e.moduleId === id;

/** Remove a module plus every audio and modulation connection that references it. */
export function removeModule(graph: PatchGraph, id: ModuleId): PatchGraph {
  return {
    modules: graph.modules.filter((m) => m.id !== id),
    audio: graph.audio.filter((c) => !touches(c.from, id) && !touches(c.to, id)),
    modulation: graph.modulation.filter((c) => c.sourceId !== id && c.target.moduleId !== id),
  };
}

export function moveModule(graph: PatchGraph, id: ModuleId, toIndex: number): PatchGraph {
  const from = graph.modules.findIndex((m) => m.id === id);
  if (from < 0) throw new Error(`Unknown module ${id}`);
  const modules = graph.modules.slice();
  const [m] = modules.splice(from, 1);
  modules.splice(Math.max(0, Math.min(toIndex, modules.length)), 0, m!);
  return { ...graph, modules };
}

export function updateModule(graph: PatchGraph, id: ModuleId, fn: (m: ModuleInstance) => ModuleInstance): PatchGraph {
  let found = false;
  const modules = graph.modules.map((m) => {
    if (m.id !== id) return m;
    found = true;
    return fn(m);
  });
  if (!found) throw new Error(`Unknown module ${id}`);
  return { ...graph, modules };
}

/** Set one nominal parameter value (sanitised). Returns the graph and the stored value. */
export function setModuleParam(
  graph: PatchGraph,
  registry: DescriptorRegistry,
  id: ModuleId,
  paramId: string,
  value: number,
): { graph: PatchGraph; value: number } {
  let stored = value;
  const next = updateModule(graph, id, (m) => {
    const desc = registry.get(m.type);
    if (!desc) throw new Error(`Unknown module type ${m.type}`);
    const layout = layoutFor(desc, m.config);
    const i = layout.indexOf[paramId];
    const spec = i === undefined ? undefined : layout.specs[i];
    if (!spec) throw new Error(`Unknown parameter ${paramId} on ${m.type}`);
    stored = sanitizeValue(spec, value);
    return { ...m, params: { ...m.params, [paramId]: stored } };
  });
  return { graph: next, value: stored };
}

export function setBypass(graph: PatchGraph, id: ModuleId, bypass: boolean): PatchGraph {
  return updateModule(graph, id, (m) => ({ ...m, bypass }));
}

/** Add an audio connection; throws with the validator's message if the result would be invalid. */
export function connectAudio(
  graph: PatchGraph,
  registry: DescriptorRegistry,
  conn: Omit<AudioConnection, 'id'> & { id?: string },
): PatchGraph {
  const c: AudioConnection = { ...conn, id: (conn.id ?? edgeId(conn.from, conn.to)) as AudioConnectionId };
  const next = { ...graph, audio: [...graph.audio, c] };
  const v = validateAudioGraph(next, registry);
  if (!v.ok) throw new Error(v.message);
  return next;
}

export function disconnectAudio(graph: PatchGraph, id: AudioConnectionId): PatchGraph {
  return { ...graph, audio: graph.audio.filter((c) => c.id !== id) };
}

export function endpointKey(e: AudioEndpoint): string {
  return e.kind === 'module' ? `${e.moduleId}.${e.port}` : e.kind;
}

/** Deterministic edge ID: the same endpoints always give the same ID, so re-chaining only crossfades edges that really changed. */
export function edgeId(from: AudioEndpoint, to: AudioEndpoint): AudioConnectionId {
  return `a:${endpointKey(from)}>${endpointKey(to)}` as AudioConnectionId;
}

/**
 * Serial-chain auto-routing for the left-to-right workspace (Governing Spec §5).
 * Walk the modules in visual order, carrying the set of current signal sources:
 *  - a module with a main input receives every current source, then becomes the only source
 *  - a generator (main output, no main input) is added alongside the current sources (summed downstream)
 *  - modulators (no main ports) are skipped
 * Every remaining source finally connects to the engine output. Explicit,
 * edges (anything whose ID lacks the chain prefix: feedback, sidechain,
 * input monitoring) are preserved.
 */
export function autoChain(graph: PatchGraph, registry: DescriptorRegistry, opts: { includeInput?: boolean } = {}): PatchGraph {
  const preserved = graph.audio.filter((c) => !isChainEdge(c));
  // Endpoint pairs the user already connected by hand: the chain never duplicates them.
  const manualPairs = new Set(preserved.map((c) => `${endpointKey(c.from)}>${endpointKey(c.to)}`));
  const edges: AudioConnection[] = [];
  const add = (from: AudioEndpoint, to: AudioEndpoint) => {
    if (!manualPairs.has(`${endpointKey(from)}>${endpointKey(to)}`)) edges.push(chainEdge(from, to));
  };
  let sources: AudioEndpoint[] = opts.includeInput ? [{ kind: 'engine-input' }] : [];
  for (const m of graph.modules) {
    const d = registry.get(m.type);
    if (!d) continue;
    const mainIn = d.inputs.find((p) => p.role === 'main');
    const mainOut = d.outputs.find((p) => p.role === 'main');
    if (mainIn) {
      const to: AudioEndpoint = { kind: 'module', moduleId: m.id, port: mainIn.id };
      for (const from of sources) add(from, to);
      sources = [];
    }
    if (mainOut) sources.push({ kind: 'module', moduleId: m.id, port: mainOut.id });
  }
  for (const from of sources) add(from, { kind: 'engine-output' });
  return { ...graph, audio: [...preserved, ...edges] };
}

function chainEdge(from: AudioEndpoint, to: AudioEndpoint): AudioConnection {
  return { id: (CHAIN_PREFIX + edgeId(from, to)) as AudioConnectionId, from, to, gainDb: 0, channelMap: null, feedback: false };
}

/** Auto-chain edges carry a recognisable ID prefix; anything else was made explicitly and is preserved. */
export const CHAIN_PREFIX = 'chain:';
export function isChainEdge(c: AudioConnection): boolean {
  return c.id.startsWith(CHAIN_PREFIX);
}
