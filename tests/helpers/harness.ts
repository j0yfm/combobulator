/** Runtime harness: drives EngineRuntime block by block under Node. */
import type { EngineReport } from '../../src/types/protocol.ts';
import type { PatchGraph } from '../../src/types/graph.ts';
import { EngineRuntime } from '../../src/audio/runtime/EngineRuntime.ts';
import { compileGraph, type PlanIndex } from '../../src/core/graph/compile.ts';
import { testRuntimeRegistry } from './testModules.ts';
import type { DescriptorRegistry } from '../../src/core/graph/registry.ts';
import type { RuntimeModuleRegistry } from '../../src/audio/runtime/EngineRuntime.ts';

export const SR = 48000;
export const Q = 128;

export interface Harness {
  rt: EngineRuntime;
  reports: EngineReport[];
  registry: RuntimeModuleRegistry & { kernels?: unknown[] };
  descriptors: DescriptorRegistry;
  revision: number;
  index: PlanIndex | null;
  apply(graph: PatchGraph, opts?: { channels?: number; fadeMs?: number }): PlanIndex;
  /** Render `quanta` blocks; returns one concatenated buffer per hardware lane. */
  render(quanta: number, input?: Float32Array[]): Float32Array[];
  renderSeconds(s: number): Float32Array[];
}

export function createHarness(opts: { hwOut?: number; outputDefaults?: boolean; registry?: RuntimeModuleRegistry } = {}): Harness {
  const reports: EngineReport[] = [];
  const registry = opts.registry ?? testRuntimeRegistry();
  const descriptors = registry.descriptors;
  const hwOut = opts.hwOut ?? 2;
  const rt = new EngineRuntime({ sampleRate: SR, maxFrames: Q, hardwareOutputChannels: hwOut, registry, post: (m) => reports.push(m) });
  const h: Harness = {
    rt,
    reports,
    registry,
    descriptors,
    revision: 0,
    index: null,
    apply(graph, o = {}) {
      h.revision++;
      const { plan, index } = compileGraph(graph, descriptors, { channels: o.channels ?? 2 }, h.revision);
      rt.handle({ type: 'graph/apply', plan, fadeMs: o.fadeMs ?? 15 });
      h.index = index;
      return index;
    },
    render(quanta, input) {
      const out = Array.from({ length: hwOut }, () => new Float32Array(quanta * Q));
      const block = Array.from({ length: hwOut }, () => new Float32Array(Q));
      for (let q = 0; q < quanta; q++) {
        const ins = input ? input.map((ch) => ch.subarray(q * Q, (q + 1) * Q)) : [];
        rt.process(ins, block);
        for (let c = 0; c < hwOut; c++) out[c]!.set(block[c]!, q * Q);
      }
      return out;
    },
    renderSeconds(s) {
      return h.render(Math.ceil((s * SR) / Q));
    },
  };
  // Start with protection on and neutral settings, like the real engine does at init.
  if (opts.outputDefaults !== false) {
    rt.handle({ type: 'output/config', gainDb: 0, mute: false, limiter: { enabled: true, ceilingDb: -1, releaseMs: 150 }, dcBlock: true });
  }
  return h;
}
