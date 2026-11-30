/**
 * Audio-graph validation (Governing Spec §5; Module Reference §20.4).
 * The modulation graph gets its own validator in Milestone 3.
 */
import type { ModuleId } from '../../types/common.ts';
import type { AudioEndpoint, GraphValidation, PatchGraph } from '../../types/graph.ts';
import { FEEDBACK_EDGE_MAX_DB } from '../../types/graph.ts';
import type { DescriptorRegistry } from './registry.ts';

export interface TopoResult {
  ok: boolean;
  /** Node indices in processing order (valid when ok). */
  order: number[];
  /** Node indices forming one cycle (when not ok). */
  cycle: number[];
}

/**
 * Kahn's algorithm with a stable tie-break: among ready nodes, the lowest
 * index goes first, so the order follows the visual chain where possible.
 */
export function topoSort(nodeCount: number, edges: ReadonlyArray<readonly [number, number]>): TopoResult {
  const indeg = new Array<number>(nodeCount).fill(0);
  const adj: number[][] = Array.from({ length: nodeCount }, () => []);
  for (const [a, b] of edges) {
    if (a < 0 || b < 0 || a >= nodeCount || b >= nodeCount) continue;
    adj[a]!.push(b);
    indeg[b] = (indeg[b] ?? 0) + 1;
  }
  const ready: number[] = [];
  for (let i = 0; i < nodeCount; i++) if (indeg[i] === 0) ready.push(i);
  const order: number[] = [];
  while (ready.length) {
    ready.sort((x, y) => x - y);
    const n = ready.shift()!;
    order.push(n);
    for (const m of adj[n]!) {
      indeg[m] = (indeg[m] ?? 0) - 1;
      if (indeg[m] === 0) ready.push(m);
    }
  }
  if (order.length === nodeCount) return { ok: true, order, cycle: [] };
  return { ok: false, order, cycle: findCycle(nodeCount, adj, indeg) };
}

function findCycle(n: number, adj: number[][], indeg: number[]): number[] {
  // Only nodes with remaining in-degree can be on a cycle; DFS from one of them.
  const color = new Array<number>(n).fill(0);
  const stack: number[] = [];
  const dfs = (u: number): number[] | null => {
    color[u] = 1;
    stack.push(u);
    for (const v of adj[u]!) {
      if ((indeg[v] ?? 0) <= 0) continue;
      if (color[v] === 1) return stack.slice(stack.indexOf(v));
      if (color[v] === 0) {
        const r = dfs(v);
        if (r) return r;
      }
    }
    stack.pop();
    color[u] = 2;
    return null;
  };
  for (let i = 0; i < n; i++) if ((indeg[i] ?? 0) > 0 && color[i] === 0) {
    const r = dfs(i);
    if (r) return r;
  }
  return [];
}

export function validateAudioGraph(graph: PatchGraph, registry: DescriptorRegistry): GraphValidation {
  const index = new Map<string, number>();
  graph.modules.forEach((m, i) => index.set(m.id, i));

  for (const m of graph.modules) {
    if (!registry.get(m.type)) return { ok: false, reason: 'unknown-module', message: `Unknown module type "${m.type}"`, path: [m.id] };
  }

  const portExists = (e: AudioEndpoint, dir: 'in' | 'out'): GraphValidation => {
    if (e.kind === 'engine-input') return dir === 'out' ? { ok: true } : { ok: false, reason: 'port-direction', message: 'The engine input can only be a source' };
    if (e.kind === 'engine-output') return dir === 'in' ? { ok: true } : { ok: false, reason: 'port-direction', message: 'The engine output can only be a destination' };
    const i = index.get(e.moduleId);
    if (i === undefined) return { ok: false, reason: 'unknown-module', message: `Connection references missing module ${e.moduleId}` };
    const d = registry.get(graph.modules[i]!.type)!;
    const ports = dir === 'in' ? d.inputs : d.outputs;
    if (!ports.some((p) => p.id === e.port)) {
      return { ok: false, reason: 'unknown-port', message: `${d.displayName} has no ${dir === 'in' ? 'input' : 'output'} "${e.port}"`, path: [e.moduleId] };
    }
    return { ok: true };
  };

  const seen = new Set<string>();
  const edges: Array<[number, number]> = [];
  for (const c of graph.audio) {
    const a = portExists(c.from, 'out');
    if (!a.ok) return a;
    const b = portExists(c.to, 'in');
    if (!b.ok) return b;
    const key = JSON.stringify([c.from, c.to]);
    if (seen.has(key)) return { ok: false, reason: 'duplicate-connection', message: 'These two ports are already connected' };
    seen.add(key);
    if (c.feedback && c.gainDb > FEEDBACK_EDGE_MAX_DB) {
      return { ok: false, reason: 'feedback-gain-too-high', message: `Feedback connections are limited to ${FEEDBACK_EDGE_MAX_DB} dB` };
    }
    if (!c.feedback && c.from.kind === 'module' && c.to.kind === 'module') {
      edges.push([index.get(c.from.moduleId)!, index.get(c.to.moduleId)!]);
    }
  }

  const topo = topoSort(graph.modules.length, edges);
  if (!topo.ok) {
    const path = topo.cycle.map((i) => graph.modules[i]!.id) as ModuleId[];
    const names = topo.cycle.map((i) => graph.modules[i]!.name).join(' → ');
    return {
      ok: false,
      reason: 'cycle-without-feedback',
      path,
      message: `This would create a loop (${names}). Loops need an explicit feedback connection.`,
    };
  }
  return { ok: true };
}
