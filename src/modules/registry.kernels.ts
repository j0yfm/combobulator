/**
 * Kernel registry: imported only by the engine worklet bundle (never by UI code; see the boundary check).
 * A static map, because dynamic import() isn't available in AudioWorkletGlobalScope.
 */
import type { DspKernel } from '../types/dsp.ts';
import type { ModulatorKernel } from '../types/modulation.ts';
import { AgitationKernel } from './modulators/agitation/kernel.ts';
import { ControlKernel } from './modulators/control/kernel.ts';
import { PeakKernel } from './modulators/peak/kernel.ts';
import type { RuntimeModuleRegistry } from '../audio/runtime/EngineRuntime.ts';
import { descriptorRegistry } from './registry.descriptors.ts';
import { TestSignalKernel } from './generators/test-signal/kernel.ts';
import { GenKernel } from './generators/gen/kernel.ts';
import { GainKernel } from './processors/gain/kernel.ts';
import { PlayKernel } from './generators/play/kernel.ts';
import { TimeKernel } from './processors/time/kernel.ts';

const factories: Record<string, () => DspKernel> = {
  gen: () => new GenKernel(),
  gain: () => new GainKernel(),
  play: () => new PlayKernel(),
  time: () => new TimeKernel(),
  'test-signal': () => new TestSignalKernel(),
};

const modulators: Record<string, () => ModulatorKernel<unknown>> = {
  agitation: () => new AgitationKernel() as ModulatorKernel<unknown>,
  control: () => new ControlKernel() as ModulatorKernel<unknown>,
  peak: () => new PeakKernel() as ModulatorKernel<unknown>,
};

export const runtimeRegistry: RuntimeModuleRegistry = {
  descriptors: descriptorRegistry,
  createKernel: (type) => factories[type]?.() ?? null,
  createModulator: (type) => modulators[type]?.() ?? null,
};
