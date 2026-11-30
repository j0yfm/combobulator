/**
 * Test Signal: the single audible source for Milestone 1A. It exists to
 * verify the engine (parameter smoothing, routing, metering, safety). It is
 * not one of the instrument's modules; Gen replaces it as the real generator
 * in Milestone 1B/2.
 */
import type { ModuleDescriptor } from '../../../types/modules.ts';
import { decibelParam, enumParam, frequencyParam } from '../../../core/parameters/spec.ts';

export const TEST_SIGNAL_WAVEFORMS = ['sine', 'noise'] as const;

const PARAMS = [
  enumParam({ id: 'waveform', label: 'Waveform', options: [...TEST_SIGNAL_WAVEFORMS], default: 0, description: 'Sine, or white noise (independent per channel)' }),
  frequencyParam({ id: 'frequency', label: 'Frequency', min: 20, max: 20000, default: 220, smoothingMs: 30, description: 'Sine frequency (log mapping, octave-domain smoothing)' }),
  decibelParam({ id: 'level', label: 'Level', min: -60, max: 0, default: -18, smoothingMs: 20, description: 'Output level; the minimum means silence' }),
];

export const testSignalDescriptor: ModuleDescriptor = {
  type: 'test-signal',
  version: 1,
  displayName: 'Test Signal',
  description: 'Engine verification tone: a sine or white noise on every channel.',
  category: 'generator',
  inputs: [],
  outputs: [{ id: 'out', label: 'Out', role: 'main' }],
  modOutputs: [],
  assetSlots: [],
  telemetry: [],
  channels: {
    input: { kind: 'any' },
    output: { kind: 'any' },
    processing: 'multichannel',
    defaultExpansion: 'duplicate',
    defaultReduction: 'fold',
    supportsSpread: false,
  },
  defaultConfig: () => ({}),
  sanitizeConfig: (c) => c,
  params: () => PARAMS,
};
