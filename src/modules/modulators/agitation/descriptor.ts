/**
 * Agitation: stochastic modulation source (Module Reference §10, DSP_NOTES §10).
 * Shared source parameters; every connection runs its own trajectory with its
 * own random stream, so one Agitation driving five parameters moves them five
 * different ways.
 */
import type { ModuleDescriptor } from '../../../types/modules.ts';
import { continuousParam, enumParam, frequencyParam } from '../../../core/parameters/spec.ts';

export const AGITATION_MODES = ['wander', 'walk', 'glide', 'noise', 'drift', 'intermittent', 'agitate', 'pulse-rate'] as const;
export const AGITATION_DISTRIBUTIONS = ['uniform', 'gaussian', 'bimodal', 'heavy'] as const;

const PARAMS = [
  enumParam({ id: 'mode', label: 'Mode', options: [...AGITATION_MODES], default: 0, description: 'Trajectory type: wander (mean-reverting drift), walk (bounded random walk), glide (eased random targets), noise (filtered random), drift (slow 1/f), intermittent (bursts between holds), agitate (spiky jitter), pulse-rate (glide whose rate itself wanders)' }),
  { ...frequencyParam({ id: 'rate', label: 'Rate', min: 0.01, max: 50, default: 0.5, smoothingMs: 50, rate: 'control', spanOctaves: 4, description: 'How fast the trajectories move (log, 0.01–50 Hz)' }), displayPrecision: 2 },
  continuousParam({ id: 'depth', label: 'Depth', min: 0, max: 1, default: 1, precision: 2, display: 'percent', description: 'Output excursion (scales every connection)' }),
  continuousParam({ id: 'smooth', label: 'Smooth', min: 0, max: 1, default: 0.5, precision: 2, description: 'Rounding of the motion (easing for glide, filtering for the others)' }),
  continuousParam({ id: 'variability', label: 'Variability', min: 0, max: 1, default: 0.3, precision: 2, description: 'Irregularity of timing (glide intervals, burst lengths, rate wandering)' }),
  enumParam({ id: 'distribution', label: 'Distribution', options: [...AGITATION_DISTRIBUTIONS], default: 0, description: 'How new random values are drawn' }),
  continuousParam({ id: 'bias', label: 'Bias', min: -1, max: 1, default: 0, precision: 2, domain: 'physical', span: 1, description: 'Pulls values toward the centre (−) or the extremes (+)' }),
];

export const agitationDescriptor: ModuleDescriptor = {
  type: 'agitation',
  version: 1,
  displayName: 'Agitation',
  description: 'Stochastic modulator: never-repeating wander, walks, glides, drift, bursts and jitter. Every destination gets its own independent trajectory.',
  category: 'modulator',
  inputs: [],
  outputs: [],
  modOutputs: [{ id: 'out', label: 'Out', polarity: 'bipolar' }],
  assetSlots: [],
  telemetry: [],
  channels: { input: { kind: 'any' }, output: { kind: 'any' }, processing: 'multichannel', defaultExpansion: 'duplicate', defaultReduction: 'fold', supportsSpread: false },
  defaultConfig: () => ({}),
  sanitizeConfig: (c) => c,
  params: () => PARAMS,
};
