/**
 * Control: a macro (Module Reference §11). One value drives any number of
 * destinations; each connection shapes it again independently (amount,
 * polarity, mapping, curve, range, smoothing). Source-level shaping:
 *
 *   value → glide → mapping (with scaling) → lerp(min, max) → polarity → + offset → clamp
 *
 * Parameter order is append-only (saved patches; the kernel reads by index).
 */
import type { ModuleDescriptor } from '../../../types/modules.ts';
import { continuousParam, enumParam } from '../../../core/parameters/spec.ts';
import { randomizeControl } from '../../strategies/randomize.ts';

export const CONTROL_MAPPINGS = ['linear', 'exponential', 'logarithmic', 's-curve', 'steps'] as const;

const PARAMS = [
  continuousParam({ id: 'value', label: 'Value', min: 0, max: 1, default: 0.5, precision: 3, display: 'percent', description: 'The macro value' }),
  continuousParam({ id: 'min', label: 'Min', min: 0, max: 1, default: 0, precision: 2, display: 'percent', description: 'Output at Value = 0 (before polarity and offset)' }),
  continuousParam({ id: 'max', label: 'Max', min: 0, max: 1, default: 1, precision: 2, display: 'percent', description: 'Output at Value = 1 (Min > Max inverts)' }),
  continuousParam({ id: 'curve', label: 'Scaling', min: -1, max: 1, default: 0, precision: 2, domain: 'physical', span: 1, description: 'Strength of the mapping curve (linear: − fast start, + slow start; steps: number of steps)' }),
  continuousParam({ id: 'glide', label: 'Smoothing', min: 0, max: 2000, default: 30, precision: 0, unit: 'ms', curve: 3, description: 'Shared smoothing of the macro value' }),
  enumParam({ id: 'mapping', label: 'Mapping', options: [...CONTROL_MAPPINGS], default: 0, description: 'Response of the macro: linear (power bend), exponential, logarithmic, S-curve or steps' }),
  enumParam({ id: 'polarity', label: 'Polarity', options: ['unipolar', 'bipolar'], default: 0, description: 'Output 0…1 (unipolar) or −1…1 (bipolar: Value 0.5 is the centre)' }),
  continuousParam({ id: 'offset', label: 'Offset', min: -1, max: 1, default: 0, precision: 2, domain: 'physical', span: 1, description: 'Added to the output (then kept within its range)' }),
];

export const controlDescriptor: ModuleDescriptor = {
  type: 'control',
  version: 1,
  displayName: 'Control',
  description: 'Macro modulator: one value, many destinations. Shape it here (mapping, range, polarity, offset, smoothing), then scale each destination independently on its connection.',
  category: 'modulator',
  inputs: [],
  outputs: [],
  modOutputs: [{ id: 'out', label: 'Out', polarity: 'unipolar', polarityParam: 'polarity' }],
  assetSlots: [],
  telemetry: [],
  channels: { input: { kind: 'any' }, output: { kind: 'any' }, processing: 'multichannel', defaultExpansion: 'duplicate', defaultReduction: 'fold', supportsSpread: false },
  randomize: randomizeControl,
  defaultConfig: () => ({}),
  sanitizeConfig: (c) => c,
  params: () => PARAMS,
};
