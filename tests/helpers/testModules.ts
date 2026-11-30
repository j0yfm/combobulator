/**
 * Test-only modules used to exercise the runtime (routing, crossfades, fault
 * containment). They are never shipped in the app.
 */
import type { ModuleDescriptor } from '../../src/types/modules.ts';
import type { DspKernel, ProcessBlock } from '../../src/types/dsp.ts';
import { booleanParam, continuousParam, decibelParam } from '../../src/core/parameters/spec.ts';
import { createDescriptorRegistry } from '../../src/core/graph/registry.ts';
import { testSignalDescriptor } from '../../src/modules/generators/test-signal/descriptor.ts';
import { TestSignalKernel } from '../../src/modules/generators/test-signal/kernel.ts';
import type { RuntimeModuleRegistry } from '../../src/audio/runtime/EngineRuntime.ts';

const channels: ModuleDescriptor['channels'] = {
  input: { kind: 'any' },
  output: { kind: 'any' },
  processing: 'per-lane',
  defaultExpansion: 'duplicate',
  defaultReduction: 'fold',
  supportsSpread: false,
};

function desc(type: string, category: ModuleDescriptor['category'], hasInput: boolean, params: ModuleDescriptor['params']): ModuleDescriptor {
  return {
    type,
    version: 1,
    displayName: type,
    description: 'test module',
    category,
    inputs: hasInput ? [{ id: 'in', label: 'In', role: 'main' }] : [],
    outputs: [{ id: 'out', label: 'Out', role: 'main' }],
    modOutputs: [],
    assetSlots: [],
    telemetry: [],
    channels,
    defaultConfig: () => ({}),
    sanitizeConfig: (c) => c,
    params,
  };
}

const gainParams = [decibelParam({ id: 'gain', label: 'Gain', min: -60, max: 12, default: 0, smoothingMs: 5 }), booleanParam({ id: 'invert', label: 'Invert', default: false })];
const dcParams = [continuousParam({ id: 'value', label: 'Value', min: -4, max: 4, default: 0.5, smoothing: { kind: 'none', amount: 0 } })];
const armParams = [booleanParam({ id: 'armed', label: 'Armed', default: false })];

export const tGain = desc('t-gain', 'processor', true, () => gainParams);
export const tDc = desc('t-dc', 'generator', false, () => dcParams);
export const tNan = desc('t-nan', 'generator', false, () => armParams);
export const tThrow = desc('t-throw', 'generator', false, () => armParams);

class GainKernel implements DspKernel {
  readonly latencyFrames = 0;
  resets = 0;
  init() {}
  configure() {}
  reset() {
    this.resets++;
  }
  process(b: ProcessBlock) {
    const g = b.params.buffer(0);
    const inv = b.params.value(1) >= 0.5 ? -1 : 1;
    const inp = b.inputs[0]!;
    const out = b.outputs[0]!;
    for (let c = 0; c < out.channels; c++) {
      const s = inp.data[c]!;
      const d = out.data[c]!;
      for (let i = 0; i < b.frames; i++) d[i] = s[i]! * Math.pow(10, g[i]! / 20) * inv;
    }
  }
}

class DcKernel implements DspKernel {
  readonly latencyFrames = 0;
  init() {}
  configure() {}
  reset() {}
  process(b: ProcessBlock) {
    const v = b.params.value(0);
    for (const ch of b.outputs[0]!.data) ch.fill(v, 0, b.frames);
  }
}

class NanKernel implements DspKernel {
  readonly latencyFrames = 0;
  init() {}
  configure() {}
  reset() {}
  process(b: ProcessBlock) {
    const v = b.params.value(0) >= 0.5 ? Number.NaN : 0.25;
    for (const ch of b.outputs[0]!.data) ch.fill(v, 0, b.frames);
  }
}

class ThrowKernel implements DspKernel {
  readonly latencyFrames = 0;
  init() {}
  configure() {}
  reset() {}
  process(b: ProcessBlock) {
    if (b.params.value(0) >= 0.5) throw new Error('boom');
    for (const ch of b.outputs[0]!.data) ch.fill(0.25, 0, b.frames);
  }
}

export const testDescriptors = createDescriptorRegistry([testSignalDescriptor, tGain, tDc, tNan, tThrow]);

export function testRuntimeRegistry(): RuntimeModuleRegistry & { kernels: DspKernel[] } {
  const kernels: DspKernel[] = [];
  const make: Record<string, () => DspKernel> = {
    'test-signal': () => new TestSignalKernel(),
    't-gain': () => new GainKernel(),
    't-dc': () => new DcKernel(),
    't-nan': () => new NanKernel(),
    't-throw': () => new ThrowKernel(),
  };
  return {
    descriptors: testDescriptors,
    kernels,
    createKernel: (type) => {
      const k = make[type]?.() ?? null;
      if (k) kernels.push(k);
      return k;
    },
  };
}
