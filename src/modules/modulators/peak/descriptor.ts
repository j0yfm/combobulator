/**
 * Peak: event-driven envelope modulator (Module Reference §12, DSP_NOTES §12).
 *
 * Trigger sources:
 *   user      the Trigger button (fires every destination)
 *   audio     the Trig audio input: envelope follower → threshold (Sensitivity)
 *             with hysteresis and a hold-off time
 *   events    another module's events (config.listen / listenEvent: Play's loop-wrap…)
 *   modulation  the Trig in parameter: a rising crossing of 0.5 fires (connect
 *             any modulator to it: Agitation, Control, another Peak)
 *   clock     an internal clock per destination (own phase, rate ×, jitter)
 * Every trigger except the button passes each destination's own Probability
 * draw, and Variation rescales each destination's stage times per trigger.
 * Parameter order is append-only (saved patches; the kernel reads by index).
 */
import type { ModuleDescriptor } from '../../../types/modules.ts';
import { booleanParam, continuousParam, enumParam, frequencyParam } from '../../../core/parameters/spec.ts';
import { randomizePeak } from '../../strategies/randomize.ts';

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
  enumParam({ id: 'retrigger', label: 'Retrigger', options: ['restart', 'legato', 'ignore'], default: 1, description: 'restart: from zero; legato: rise from the current level (no jump); ignore: triggers during an envelope are ignored' }),
  continuousParam({ id: 'level', label: 'Peak level', min: 0, max: 1, default: 1, precision: 2, display: 'percent', description: 'Height of the envelope' }),
  continuousParam({ id: 'sensitivity', label: 'Sensitivity', min: 0, max: 1, default: 0.5, precision: 2, display: 'percent', description: 'Audio trigger threshold: 0% = 0 dBFS, 50% = −30 dBFS, 100% = −60 dBFS' }),
  { ...frequencyParam({ id: 'holdoff', label: 'Hold-off', min: 5, max: 2000, default: 80, unit: 'ms', smoothingMs: 0, rate: 'control', spanOctaves: 2, description: 'Minimum time between audio triggers' }), displayPrecision: 0 },
  continuousParam({ id: 'trigIn', label: 'Trig in', min: 0, max: 1, default: 0, precision: 2, smoothing: { kind: 'none', amount: 0 }, description: 'Modulation trigger input: fires when it rises through 50% (modulate it from any modulator)' }),
  booleanParam({ id: 'audio', label: 'Audio trig', default: true, description: 'Fire from the Trig audio input' }),
];

export const peakDescriptor: ModuleDescriptor = {
  type: 'peak',
  version: 1,
  displayName: 'Peak',
  description: 'Envelope modulator fired by events: the Trigger button or an internal clock with probability and jitter, independent for every destination.',
  category: 'modulator',
  inputs: [{ id: 'trig', label: 'Trig', role: 'sidechain' }],
  outputs: [],
  modOutputs: [{ id: 'out', label: 'Out', polarity: 'unipolar' }],
  assetSlots: [],
  telemetry: [],
  channels: { input: { kind: 'any' }, output: { kind: 'any' }, processing: 'multichannel', defaultExpansion: 'duplicate', defaultReduction: 'fold', supportsSpread: false },
  randomize: randomizePeak,
  defaultConfig: () => ({ listen: '', listenEvent: '' }),
  sanitizeConfig: (c) => ({ ...c, listen: typeof c['listen'] === 'string' ? c['listen'] : '', listenEvent: typeof c['listenEvent'] === 'string' ? c['listenEvent'] : '' }),
  params: () => PARAMS,
};
