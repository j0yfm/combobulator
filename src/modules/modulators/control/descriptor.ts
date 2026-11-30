/**
 * Control: a macro (Module Reference §11). One knob drives any number of
 * destinations; every connection shapes it independently (amount, polarity,
 * mapping, curve, range, smoothing). Continuous, unipolar 0..1.
 */
import type { ModuleDescriptor } from '../../../types/modules.ts';
import { continuousParam } from '../../../core/parameters/spec.ts';

const PARAMS = [
  continuousParam({ id: 'value', label: 'Value', min: 0, max: 1, default: 0.5, precision: 3, display: 'percent', description: 'The macro value' }),
  continuousParam({ id: 'min', label: 'Min', min: 0, max: 1, default: 0, precision: 2, display: 'percent', description: 'Output at Value = 0' }),
  continuousParam({ id: 'max', label: 'Max', min: 0, max: 1, default: 1, precision: 2, display: 'percent', description: 'Output at Value = 1' }),
  continuousParam({ id: 'curve', label: 'Curve', min: -1, max: 1, default: 0, precision: 2, domain: 'physical', span: 1, description: 'Response: − fast start, + slow start' }),
  continuousParam({ id: 'glide', label: 'Glide', min: 0, max: 2000, default: 30, precision: 0, unit: 'ms', curve: 3, description: 'Shared smoothing of the macro value' }),
];

export const controlDescriptor: ModuleDescriptor = {
  type: 'control',
  version: 1,
  displayName: 'Control',
  description: 'Macro modulator: one value, many destinations, each connection shaped independently.',
  category: 'modulator',
  inputs: [],
  outputs: [],
  modOutputs: [{ id: 'out', label: 'Out', polarity: 'unipolar' }],
  assetSlots: [],
  telemetry: [],
  channels: { input: { kind: 'any' }, output: { kind: 'any' }, processing: 'multichannel', defaultExpansion: 'duplicate', defaultReduction: 'fold', supportsSpread: false },
  defaultConfig: () => ({}),
  sanitizeConfig: (c) => c,
  params: () => PARAMS,
};
