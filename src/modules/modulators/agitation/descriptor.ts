/**
 * Agitation: stochastic modulation source (Module Reference §10, DSP_NOTES §10).
 * Shared source parameters; every connection runs its own trajectory with its
 * own random stream, so one Agitation driving five parameters moves them five
 * different ways.
 */
import type { ModuleDescriptor } from '../../../types/modules.ts';
import type { ParamSpec } from '../../../types/parameters.ts';
import { continuousParam, enumParam, frequencyParam, integerParam } from '../../../core/parameters/spec.ts';
import { randomizeAgitation } from '../../strategies/randomize.ts';

export const AGITATION_MODES = ['wander', 'walk', 'glide', 'noise', 'drift', 'intermittent', 'agitate', 'pulse-rate'] as const;
export const AGITATION_DISTRIBUTIONS = ['uniform', 'gaussian', 'bimodal', 'heavy'] as const;
export const AGITATION_RANGES = ['bipolar', 'positive', 'negative'] as const;
/** Mode labels as shown in the UI (IDs stay stable for saved patches). */
export const AGITATION_MODE_LABELS = ['smooth wander', 'random walk', 'interpolated random', 'noise', 'slow drift', 'intermittent', 'rapid agitation', 'variable rate'] as const;

const seedBase = integerParam({ id: 'seed', label: 'Seed', min: 0, max: 9999, default: 1, description: 'Random seed. Any number gives the same trajectories every time (each destination still its own); 0 = free (different every start).' });
const seedParam: ParamSpec = { ...seedBase, modulation: { ...seedBase.modulation, eligible: false }, randomization: { enabled: false } };

/** Parameter order is append-only (saved patches address parameters by ID; the kernel by index). */
const PARAMS = [
  enumParam({ id: 'mode', label: 'Mode', options: [...AGITATION_MODE_LABELS], default: 0, description: 'Trajectory: smooth wander (mean-reverting drift), random walk (bounded), interpolated random (eased random targets), noise (filtered random), slow drift (1/f-like), intermittent (bursts between holds), rapid agitation (spiky jitter), variable rate (interpolated random whose speed itself wanders)' }),
  { ...frequencyParam({ id: 'rate', label: 'Rate', min: 0.01, max: 50, default: 0.5, smoothingMs: 50, rate: 'control', spanOctaves: 4, description: 'How fast the trajectories move (log, 0.01–50 Hz). Not a period: nothing repeats.' }), displayPrecision: 2 },
  continuousParam({ id: 'depth', label: 'Amplitude', min: 0, max: 1, default: 1, precision: 2, display: 'percent', description: 'Output excursion (scales every destination)' }),
  continuousParam({ id: 'smooth', label: 'Smoothness', min: 0, max: 1, default: 0.5, precision: 2, description: 'Rounding of the motion (easing for interpolated modes, filtering for the others)' }),
  continuousParam({ id: 'variability', label: 'Variability', min: 0, max: 1, default: 0.3, precision: 2, description: 'Irregularity of timing: interval lengths, burst lengths, how far the rate wanders' }),
  enumParam({ id: 'distribution', label: 'Distribution', options: [...AGITATION_DISTRIBUTIONS], default: 0, description: 'How new random values are drawn: uniform, gaussian (mostly central), bimodal (two clusters), heavy-tailed (mostly small, occasional large)' }),
  continuousParam({ id: 'bias', label: 'Shape', min: -1, max: 1, default: 0, precision: 2, domain: 'physical', span: 1, description: 'Output shaping: − rounds values toward the centre, + pushes them toward the extremes' }),
  continuousParam({ id: 'randomness', label: 'Randomness', min: 0, max: 1, default: 1, precision: 2, display: 'percent', description: 'How far each new random step departs from the current value: 100% = independent values, low = small, correlated steps' }),
  enumParam({ id: 'range', label: 'Range', options: [...AGITATION_RANGES], default: 0, description: 'Output range: bipolar (−1…1), positive (0…1) or negative (−1…0), before Amplitude' }),
  seedParam,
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
  randomize: randomizeAgitation,
  defaultConfig: () => ({}),
  sanitizeConfig: (c) => c,
  params: () => PARAMS,
};
