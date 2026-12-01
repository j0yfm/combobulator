/**
 * Graph compiler (ARCHITECTURE §0 D2). Turns a validated PatchGraph into the
 * index-based CompiledGraph the engine runtime executes, plus a PlanIndex the
 * main thread uses to address parameters by index on the fast path.
 */
import type { ModuleId } from '../../types/common.ts';
import type { ChannelMapSpec } from '../../types/channels.ts';
import { MAX_ENGINE_CHANNELS } from '../../types/channels.ts';
import type { CompiledEdge, CompiledGraph, CompiledModConnection, CompiledModule, PatchGraph } from '../../types/graph.ts';
import { inactiveModConnections, modulatorOrder } from '../modulation/graph.ts';
import type { ParamLayout } from '../../types/parameters.ts';
import type { DescriptorRegistry } from './registry.ts';
import { layoutFor } from './registry.ts';
import { topoSort, validateAudioGraph } from './validate.ts';
import { dbToGain, sanitizeValue } from '../parameters/mapping.ts';
import { DEFAULT_MAP } from '../channels/map.ts';

export interface CompileSettings {
  channels: number;
  /** Maps an asset ID to its runtime asset-table index (allocated by the engine). Absent → no assets attached. */
  assetIndex?: (assetId: string) => number;
  inputMap?: ChannelMapSpec;
  outputMap?: ChannelMapSpec;
}

export interface PlanIndex {
  revision: number;
  /** moduleId → index in CompiledGraph.modules */
  moduleIndex: ReadonlyMap<string, number>;
  /** Layouts parallel to CompiledGraph.modules. */
  layouts: readonly ParamLayout[];
  /** Modulation connection ID → index in CompiledGraph.modConnections (and in telemetry modConnValues). */
  modIndex?: ReadonlyMap<string, number>;
}

export class GraphCompileError extends Error {
  readonly reason: string;
  readonly path: ModuleId[] | undefined;
  constructor(message: string, reason: string, path?: ModuleId[]) {
    super(message);
    this.reason = reason;
    this.path = path;
  }
}

export function compileGraph(
  graph: PatchGraph,
  registry: DescriptorRegistry,
  settings: CompileSettings,
  revision: number,
): { plan: CompiledGraph; index: PlanIndex } {
  const v = validateAudioGraph(graph, registry);
  if (!v.ok) throw new GraphCompileError(v.message, v.reason, v.path);

  const channels = Math.max(1, Math.min(MAX_ENGINE_CHANNELS, Math.round(settings.channels)));

  const visualIndex = new Map<string, number>();
  graph.modules.forEach((m, i) => visualIndex.set(m.id, i));
  const edgePairs: Array<[number, number]> = [];
  for (const c of graph.audio) {
    if (!c.feedback && c.from.kind === 'module' && c.to.kind === 'module') {
      edgePairs.push([visualIndex.get(c.from.moduleId)!, visualIndex.get(c.to.moduleId)!]);
    }
  }
  const order = topoSort(graph.modules.length, edgePairs).order;

  const modules: CompiledModule[] = [];
  const layouts: ParamLayout[] = [];
  const moduleIndex = new Map<string, number>();
  for (const vi of order) {
    const m = graph.modules[vi]!;
    const desc = registry.get(m.type)!;
    const config = desc.sanitizeConfig({ ...m.config });
    const layout = layoutFor(desc, config);
    const nominal = new Float64Array(layout.specs.length);
    layout.specs.forEach((s, i) => {
      const stored = m.params[s.id];
      nominal[i] = stored === undefined ? s.default : sanitizeValue(s, stored);
    });
    moduleIndex.set(m.id, modules.length);
    layouts.push(layout);
    const assetIndices: Record<string, number> = {};
    for (const slot of desc.assetSlots) {
      const binding = m.assets[slot.id];
      assetIndices[slot.id] = binding && settings.assetIndex ? settings.assetIndex(binding.assetId) : -1;
    }
    modules.push({
      id: m.id,
      type: m.type,
      config,
      nominal,
      bypass: m.bypass,
      state: m.state,
      assetIndices,
      seed: m.seed >>> 0,
      lanes: compileLanes(m.lanes, layout, desc),
    });
  }

  const portIndex = (moduleIdx: number, port: string, dir: 'in' | 'out'): number => {
    const desc = registry.get(modules[moduleIdx]!.type)!;
    return (dir === 'in' ? desc.inputs : desc.outputs).findIndex((p) => p.id === port);
  };

  const edges: CompiledEdge[] = graph.audio.map((c) => {
    const fromModule = c.from.kind === 'module' ? moduleIndex.get(c.from.moduleId)! : -1;
    const toModule = c.to.kind === 'module' ? moduleIndex.get(c.to.moduleId)! : -1;
    return {
      id: c.id,
      fromModule,
      fromPort: c.from.kind === 'module' ? portIndex(fromModule, c.from.port, 'out') : 0,
      toModule,
      toPort: c.to.kind === 'module' ? portIndex(toModule, c.to.port, 'in') : 0,
      gain: dbToGain(c.gainDb),
      feedback: c.feedback,
      channelMap: c.channelMap,
    };
  });

  // Modulation graph: modulators in dependency order, then every valid connection
  // grouped by source in that order (so one pass evaluates the whole graph).
  // Connections that can't run (missing parameter, or the one that closes a cycle in a
  // hand-edited file) are left out first, so the rest of the graph still evaluates.
  const inactive = inactiveModConnections(graph, registry);
  const runnable = inactive.size ? { ...graph, modulation: graph.modulation.filter((c) => !inactive.has(c.id)) } : graph;
  const { order: modOrder } = modulatorOrder(runnable, registry);
  const modSourceOrder = modOrder.map((id) => moduleIndex.get(id)!).filter((i) => i !== undefined);
  const modConnections: CompiledModConnection[] = [];
  const modIndex = new Map<string, number>();
  for (const srcId of modOrder) {
    for (const c of graph.modulation) {
      if (c.sourceId !== srcId || inactive.has(c.id)) continue;
      const targetModule = moduleIndex.get(c.target.moduleId)!;
      const targetParam = layouts[targetModule]!.indexOf[c.target.paramId]!;
      modIndex.set(c.id, modConnections.length);
      modConnections.push({ connection: c, sourceModule: moduleIndex.get(srcId)!, targetModule, targetParam });
    }
  }

  const plan: CompiledGraph = {
    revision,
    channels,
    inputMap: settings.inputMap ?? DEFAULT_MAP,
    outputMap: settings.outputMap ?? DEFAULT_MAP,
    modules,
    edges,
    modSourceOrder,
    modConnections,
  };
  return { plan, index: { revision, moduleIndex, layouts, modIndex } };
}

/** Per-channel offsets → layout indices; only parameters the kernel reads per channel. */
function compileLanes(lanes: Record<string, number[]> | undefined, layout: { indexOf: Record<string, number> }, desc: { channelParams?(id: string): boolean }): Array<{ param: number; offsets: number[] }> {
  const out: Array<{ param: number; offsets: number[] }> = [];
  if (!lanes || !desc.channelParams) return out;
  for (const [id, offs] of Object.entries(lanes)) {
    const i = layout.indexOf[id];
    if (i === undefined || !desc.channelParams(id) || !offs.some((v) => v !== 0)) continue;
    out.push({ param: i, offsets: offs.slice(0, 32) });
  }
  return out;
}
