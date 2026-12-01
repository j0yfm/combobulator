/**
 * Pitch: experimental pitch processing (Module Reference §5, DSP_NOTES §5).
 * Three algorithms (Mode):
 *   granular  two Hann-windowed read heads on a delay line (time domain, low latency)
 *   spectral  phase-vocoder frequency scaling (and optional Hz shift) on an STFT
 *   shift     single-sideband frequency shifting (Hilbert transformer + quadrature oscillator)
 * Pitch ratio = Ratio × 2^((Transpose + Fine/100)/12); Shift adds Hz (spectral and shift modes).
 * Parameter order is append-only.
 */
import type { JsonObject } from '../../../types/common.ts';
import type { ModuleDescriptor } from '../../../types/modules.ts';
import { continuousParam, decibelParam, enumParam, frequencyParam } from '../../../core/parameters/spec.ts';
import { randomizePitch } from '../../strategies/randomize.ts';

export const PITCH_MODES = ['granular', 'spectral', 'shift'] as const;
export const PITCH_FFT_SIZES = [512, 1024, 2048, 4096] as const;

export function pitchFftSize(config: Readonly<JsonObject>): number {
  const n = Number(config['fftSize']);
  return (PITCH_FFT_SIZES as readonly number[]).includes(n) ? n : 2048;
}

/** The combined pitch ratio (also used by the view). */
export function pitchRatio(transpose: number, fine: number, ratio: number): number {
  return ratio * Math.pow(2, (transpose + fine / 100) / 12);
}

const PARAMS = [
  enumParam({ id: 'mode', label: 'Mode', options: [...PITCH_MODES], default: 0, description: 'granular: grains on a delay line (low latency, grainy); spectral: phase vocoder (cleaner on tones, smeared transients, latency = FFT size); shift: frequency shifter (adds Hz to every partial: inharmonic)' }),
  continuousParam({ id: 'transpose', label: 'Transpose', min: -48, max: 48, default: 0, precision: 2, unit: 'st', domain: 'physical', span: 12, smoothing: { kind: 'linear', amount: 20 }, description: 'Semitones (granular, spectral)' }),
  continuousParam({ id: 'fine', label: 'Fine', min: -100, max: 100, default: 0, precision: 1, unit: 'ct', domain: 'physical', span: 50, smoothing: { kind: 'linear', amount: 20 }, description: 'Cents' }),
  { ...frequencyParam({ id: 'ratio', label: 'Ratio', min: 0.125, max: 8, default: 1, unit: 'x', smoothingMs: 20, rate: 'control', spanOctaves: 1, description: 'Pitch ratio (frequency scaling), multiplied with Transpose' }), displayPrecision: 3, display: 'ratio' },
  continuousParam({ id: 'shift', label: 'Shift', min: -5000, max: 5000, default: 0, precision: 1, unit: 'Hz', curve: 1, domain: 'physical', span: 500, smoothing: { kind: 'linear', amount: 20 }, description: 'Frequency shift in Hz (spectral and shift modes); negative shifts go down, through zero' }),
  { ...frequencyParam({ id: 'grain', label: 'Grain', min: 10, max: 200, default: 60, unit: 'ms', smoothingMs: 50, rate: 'control', spanOctaves: 1, description: 'Grain length (granular mode): longer = smoother on tones, more smearing' }), displayPrecision: 0 },
  continuousParam({ id: 'jitter', label: 'Jitter', min: 0, max: 1, default: 0, precision: 2, display: 'percent', description: 'Random grain offsets (granular): breaks up the phasing of the two heads' }),
  continuousParam({ id: 'mix', label: 'Mix', min: 0, max: 1, default: 1, precision: 2, display: 'percent', description: 'Dry/wet (the dry path is delayed to match spectral mode latency)' }),
  decibelParam({ id: 'gain', label: 'Gain', min: -60, max: 12, default: 0, description: 'Output level' }),
];

/** Parameters the kernel reads per channel (M6): per-channel offsets and channel-scoped modulation. */
export const PITCH_CHANNEL_PARAMS: ReadonlySet<string> = new Set(['transpose', 'fine', 'ratio', 'shift', 'mix', 'gain']);

export const pitchDescriptor: ModuleDescriptor = {
  channelParams: (id) => PITCH_CHANNEL_PARAMS.has(id),
  type: 'pitch',
  version: 1,
  displayName: 'Pitch',
  description: 'Pitch shifting and frequency shifting: granular, phase-vocoder and single-sideband modes, all modulatable.',
  category: 'processor',
  inputs: [{ id: 'in', label: 'In', role: 'main' }],
  outputs: [{ id: 'out', label: 'Out', role: 'main' }],
  modOutputs: [],
  assetSlots: [],
  telemetry: [],
  channels: { input: { kind: 'any' }, output: { kind: 'any' }, processing: 'per-lane', defaultExpansion: 'duplicate', defaultReduction: 'fold', supportsSpread: true },
  randomize: randomizePitch,
  defaultConfig: () => ({ fftSize: 2048 }),
  sanitizeConfig: (c) => ({ ...c, fftSize: pitchFftSize(c) }),
  params: () => PARAMS,
};
