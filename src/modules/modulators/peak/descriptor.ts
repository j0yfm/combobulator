/**
 * Peak: event-driven envelope modulator (Module Reference §12, DSP_NOTES §12).
 * Triggers: the Trigger button (shared: every instance fires) and an internal
 * clock that runs per connection (its own phase, rate scale, probability
 * draws and timing jitter), so one Peak can pulse several destinations in
 * related but independent rhythms. Audio-sidechain and module-event triggers
 * are listed in PROJECT_STATUS as later work.
 */
import type { ModuleDescriptor } from '../../../types/modules.ts';
import { booleanParam, continuousParam, enumParam, frequencyParam } from '../../../core/parameters/spec.ts';

const ms = (id: string, label: string, min: number, max: number, def: number, description: string) => ({
  ...frequencyParam({ id, label, min, max, default: def, unit: 'ms', smoothingMs: 20, rate: 'control', spanOctaves: 3, description }),
  displayPrecision: 1,
});

const PARAMS = [
  ms('attack', 'Attack', 0.5, 10000, 10, 'Rise time'),
  continuousParam({ id: 'hold', label: 'Hold', min: 0, max: 5000, default: 0, precision: 0, unit: 'ms', curve: 3, description: 'Time at the peak before decaying' }),
  ms('decay', 'Decay', 1, 20000, 250, 'Fall time to the sustain level'),
  continuousParam({ id: 'sustain', label: 'Sustain', min: 0, max: 1, default: 0.3, precision: 2, display: 'percent', description: 'Level held for the Gate time' }),
  ms('gate', 'Gate', 1, 20000, 100, 'How long the sustain level is held after each trigger’s decay'),
  ms('release', 'Release', 1, 20000, 400, 'Fall time to zero'),
  continuousParam({ id: 'curve', label: 'Curve', min: -1, max: 1, default: 0.3, precision: 2, domain: 'physical', span: 1, description: 'Envelope shape: − logarithmic (fast rise), + exponential (snappy)' }),
  booleanParam({ id: 'clock', label: 'Clock', default: true, description: 'Internal clock triggers (independent per destination)' }),
  { ...frequencyParam({ id: 'clockRate', label: 'Clock rate', min: 0.02, max: 30, default: 1, smoothingMs: 50, rate: 'control', spanOctaves: 3, description: 'Clock frequency (each destination can scale it with its Rate ×)' }), displayPrecision: 2 },
  continuousParam({ id: 'probability', label: 'Probability', min: 0, max: 1, default: 1, precision: 2, display: 'percent', description: 'Chance that each clock tick fires (drawn per destination)' }),
  continuousParam({ id: 'jitter', label: 'Jitter', min: 0, max: 1, default: 0, precision: 2, display: 'percent', description: 'Random timing of clock ticks (per destination)' }),
  continuousParam({ id: 'variation', label: 'Variation', min: 0, max: 1, default: 0, precision: 2, display: 'percent', description: 'Per-trigger random scaling of stage times (±50% at full), drawn per destination' }),
  enumParam({ id: 'retrigger', label: 'Retrigger', options: ['restart', 'legato'], default: 1, description: 'restart: from zero; legato: rise from the current level (no jump)' }),
];

export const peakDescriptor: ModuleDescriptor = {
  type: 'peak',
  version: 1,
  displayName: 'Peak',
  description: 'Envelope modulator fired by events: the Trigger button or an internal clock with probability and jitter, independent for every destination.',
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
