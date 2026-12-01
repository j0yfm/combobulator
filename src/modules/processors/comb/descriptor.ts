/**
 * Comb: resonant comb-filter bank (Module Reference §8, DSP_NOTES §8).
 * Up to 8 comb voices per channel, tuned by a frequency relationship to a
 * base frequency. Resonance is a decay time (T60), so feedback can never
 * reach 1; damping, polarity, a feedforward/feedback blend, per-channel
 * detune and voice distribution across channels make it work as a
 * resonator, a notch comb or an experimental spectral shaper.
 * Parameter order is append-only.
 */
import type { ModuleDescriptor } from '../../../types/modules.ts';
import { continuousParam, decibelParam, enumParam, frequencyParam, integerParam } from '../../../core/parameters/spec.ts';
import { randomizeComb } from '../../strategies/randomize.ts';

export const COMB_MAX_VOICES = 8;
export const COMB_RELATIONS = ['unison', 'harmonic', 'odd', 'octaves', 'fifths', 'ratio', 'stretched'] as const;

/** Frequency multiplier of voice k (0-based) for a relationship (shared with the view). */
export function combVoiceRatio(relation: number, k: number, interval: number, stretch: number): number {
  switch (relation) {
    case 0:
      return 1;
    case 2:
      return 2 * k + 1;
    case 3:
      return Math.pow(2, k);
    case 4:
      return Math.pow(1.5, k);
    case 5:
      return Math.pow(interval, k);
    case 6:
      return Math.pow(k + 1, stretch);
    default:
      return k + 1;
  }
}

const PARAMS = [
  frequencyParam({ id: 'freq', label: 'Freq', min: 20, max: 5000, default: 110, smoothingMs: 30, spanOctaves: 4, description: 'Base frequency of the first voice (delay = sample rate / frequency)' }),
  integerParam({ id: 'voices', label: 'Voices', min: 1, max: COMB_MAX_VOICES, default: 4, description: 'Number of comb voices per channel' }),
  enumParam({ id: 'relation', label: 'Relation', options: [...COMB_RELATIONS], default: 1, description: 'How the voices are tuned against the base: unison (detuned by Spread), harmonic (1,2,3…), odd (1,3,5…), octaves, fifths, ratio (× Interval each), stretched (k^Stretch: bell-like, metallic)' }),
  { ...frequencyParam({ id: 'interval', label: 'Interval', min: 1.01, max: 4, default: 1.5, unit: 'x', smoothingMs: 30, rate: 'control', spanOctaves: 1, description: 'Ratio between neighbouring voices (ratio relation)' }), displayPrecision: 3, display: 'ratio' },
  continuousParam({ id: 'stretch', label: 'Stretch', min: 0.5, max: 2, default: 1.2, precision: 3, domain: 'physical', span: 0.5, description: 'Exponent of the stretched relation: voice k at (k+1)^Stretch' }),
  { ...frequencyParam({ id: 'decay', label: 'Decay', min: 10, max: 30000, default: 1500, unit: 'ms', smoothingMs: 30, rate: 'control', spanOctaves: 3, description: 'Resonance: time for a voice to ring down by 60 dB (feedback derived from it, always below 1)' }), displayPrecision: 0 },
  enumParam({ id: 'polarity', label: 'Polarity', options: ['positive', 'negative'], default: 0, description: 'Negative feedback: resonates at odd harmonics of each voice (hollow, clarinet-like)' }),
  frequencyParam({ id: 'damping', label: 'Damping', min: 200, max: 20000, default: 8000, smoothingMs: 30, rate: 'control', spanOctaves: 3, description: 'Low-pass inside the loops: highs die away faster (darker, string-like)' }),
  continuousParam({ id: 'structure', label: 'Structure', min: 0, max: 1, default: 1, precision: 2, description: '0 = feedforward comb (notches: a spectral shaper); 1 = feedback comb (peaks: a resonator)' }),
  continuousParam({ id: 'spread', label: 'Spread', min: 0, max: 100, default: 8, precision: 1, unit: 'ct', domain: 'physical', span: 50, description: 'Detune across channels (first to last channel, ± this many cents)' }),
  continuousParam({ id: 'distribute', label: 'Distribute', min: 0, max: 1, default: 0.6, precision: 2, display: 'percent', description: 'Places the voices across the channels (equal-power), from all centred to fully spread' }),
  continuousParam({ id: 'tilt', label: 'Voice tilt', min: -12, max: 6, default: -3, precision: 1, unit: 'dB', domain: 'physical', span: 6, description: 'Level change per voice (negative: higher voices quieter)' }),
  decibelParam({ id: 'drive', label: 'Drive', min: -24, max: 24, default: 0, rate: 'control', description: 'Input level into the combs (with a soft limit inside the loops)' }),
  continuousParam({ id: 'mix', label: 'Mix', min: 0, max: 1, default: 0.6, precision: 2, display: 'percent', description: 'Dry/wet' }),
  decibelParam({ id: 'gain', label: 'Gain', min: -60, max: 12, default: 0, description: 'Output level' }),
];

/** Parameters the kernel reads per channel (M6): per-channel offsets and channel-scoped modulation. */
export const COMB_CHANNEL_PARAMS: ReadonlySet<string> = new Set(['freq', 'gain', 'decay', 'damping', 'structure', 'mix']);

export const combDescriptor: ModuleDescriptor = {
  channelParams: (id) => COMB_CHANNEL_PARAMS.has(id),
  type: 'comb',
  version: 1,
  displayName: 'Comb',
  description: 'Resonant comb bank: tuned voices with decay, damping, polarity and stereo distribution; a resonator or a spectral shaper.',
  category: 'processor',
  inputs: [{ id: 'in', label: 'In', role: 'main' }],
  outputs: [{ id: 'out', label: 'Out', role: 'main' }],
  modOutputs: [],
  assetSlots: [],
  telemetry: [],
  channels: { input: { kind: 'any' }, output: { kind: 'any' }, processing: 'per-lane', defaultExpansion: 'duplicate', defaultReduction: 'fold', supportsSpread: true },
  randomize: randomizeComb,
  defaultConfig: () => ({}),
  sanitizeConfig: (c) => c,
  params: () => PARAMS,
};
