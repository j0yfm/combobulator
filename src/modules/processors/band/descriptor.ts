/**
 * Band: spectral processing environment (Module Reference §4, DSP_NOTES §4).
 * A streaming STFT (WOLA, exact reconstruction for any window) whose frames
 * are reshaped, gated, smeared, frozen, shifted, stretched, striped and
 * diffused, then resynthesised. Not a graphic EQ: magnitudes and phases are
 * both manipulated, and every parameter is modulatable.
 * Parameter order is append-only (saved patches; the kernel reads by index).
 */
import type { JsonObject } from '../../../types/common.ts';
import type { ModuleDescriptor } from '../../../types/modules.ts';
import { booleanParam, continuousParam, decibelParam, enumParam, frequencyParam } from '../../../core/parameters/spec.ts';
import { randomizeBand } from '../../strategies/randomize.ts';

/** Window names, in the order of fft.ts makeWindow(kind). */
export const WINDOWS = ['hann', 'hamming', 'blackman', 'blackman-harris', 'triangle'] as const;
export const BAND_FFT_SIZES = [256, 512, 1024, 2048, 4096] as const;
export const BAND_SPECTRUM_BINS = 128;

export function bandFftSize(config: Readonly<JsonObject>): number {
  const n = Number(config['fftSize']);
  return (BAND_FFT_SIZES as readonly number[]).includes(n) ? n : 2048;
}

const PARAMS = [
  frequencyParam({ id: 'freq', label: 'Freq', min: 20, max: 20000, default: 1000, smoothingMs: 30, rate: 'control', spanOctaves: 4, description: 'Centre of the selected band (log)' }),
  continuousParam({ id: 'width', label: 'Width', min: 0.1, max: 10, default: 2, precision: 2, unit: 'oct', curve: 2, domain: 'physical', span: 3, description: 'Bandwidth in octaves' }),
  decibelParam({ id: 'inGain', label: 'In band', min: -60, max: 24, default: 0, smoothingMs: 30, rate: 'control', description: 'Gain inside the band' }),
  decibelParam({ id: 'outGain', label: 'Out band', min: -60, max: 24, default: -24, smoothingMs: 30, rate: 'control', description: 'Gain outside the band (the minimum removes it)' }),
  continuousParam({ id: 'soft', label: 'Softness', min: 0, max: 1, default: 0.5, precision: 2, description: 'Edge softness: 0 = brick-wall band, 1 = gentle bell' }),
  continuousParam({ id: 'tilt', label: 'Tilt', min: -12, max: 12, default: 0, precision: 1, unit: 'dB', domain: 'physical', span: 6, description: 'Spectral tilt in dB per octave around 1 kHz' }),
  continuousParam({ id: 'shift', label: 'Shift', min: -2000, max: 2000, default: 0, precision: 0, unit: 'Hz', domain: 'physical', span: 500, description: 'Moves every partial by the same number of Hz (inharmonic), phase-vocoder resynthesis' }),
  { ...frequencyParam({ id: 'stretch', label: 'Stretch', min: 0.25, max: 4, default: 1, unit: 'x', smoothingMs: 30, rate: 'control', spanOctaves: 1, description: 'Scales the spectrum (×2 = everything an octave up, keeping duration)' }), displayPrecision: 3, display: 'ratio' },
  continuousParam({ id: 'blur', label: 'Blur', min: 0, max: 1, default: 0, precision: 2, description: 'Temporal smearing of magnitudes (spectral sustain)' }),
  booleanParam({ id: 'freeze', label: 'Freeze', default: false, description: 'Hold the current spectrum indefinitely (phases keep turning, so it sustains)' }),
  continuousParam({ id: 'gate', label: 'Gate', min: -80, max: 0, default: -80, precision: 0, unit: 'dB', domain: 'physical', span: 30, description: 'Spectral gate threshold, relative to the loudest bin of each frame (−80 = off)' }),
  enumParam({ id: 'gateMode', label: 'Gate keeps', options: ['loud', 'quiet'], default: 0, description: 'loud: removes bins below the threshold (thinning); quiet: removes bins above it (residue)' }),
  continuousParam({ id: 'stripes', label: 'Stripes', min: 0, max: 12, default: 0, precision: 2, curve: 2, domain: 'physical', span: 4, description: 'Periodic spectral mask: stripes per octave (0 = off)' }),
  continuousParam({ id: 'stripeDepth', label: 'Depth', min: 0, max: 1, default: 0.8, precision: 2, display: 'percent', description: 'Depth of the stripe notches' }),
  continuousParam({ id: 'stripePhase', label: 'Phase', min: 0, max: 1, default: 0, precision: 3, wrap: true, description: 'Position of the stripes (modulate it to sweep them)' }),
  continuousParam({ id: 'drift', label: 'Drift', min: -4, max: 4, default: 0, precision: 2, unit: 'Hz', domain: 'physical', span: 2, description: 'Automatic stripe movement in cycles per second (spectral movement)' }),
  continuousParam({ id: 'diffuse', label: 'Diffuse', min: 0, max: 1, default: 0, precision: 2, description: 'Randomises phases: from clear to washed-out and noisy' }),
  continuousParam({ id: 'mix', label: 'Mix', min: 0, max: 1, default: 1, precision: 2, display: 'percent', description: 'Dry/wet (the dry path is delayed to match the STFT latency)' }),
  decibelParam({ id: 'gain', label: 'Gain', min: -60, max: 12, default: 0, description: 'Output level' }),
  enumParam({ id: 'window', label: 'Window', options: [...WINDOWS], default: 0, description: 'Analysis/synthesis window (all reconstruct exactly)' }),
];

/** Parameters the kernel reads per channel (M6): per-channel offsets and channel-scoped modulation. */
export const BAND_CHANNEL_PARAMS: ReadonlySet<string> = new Set(['freq', 'width', 'inGain', 'outGain', 'tilt', 'shift', 'stretch', 'blur', 'stripePhase', 'mix', 'gain']);

export const bandDescriptor: ModuleDescriptor = {
  channelParams: (id) => BAND_CHANNEL_PARAMS.has(id),
  type: 'band',
  version: 1,
  displayName: 'Band',
  description: 'Spectral processor: select, shape, gate, smear, freeze, shift, stretch, stripe and diffuse the spectrum (STFT with exact reconstruction).',
  category: 'processor',
  inputs: [{ id: 'in', label: 'In', role: 'main' }],
  outputs: [{ id: 'out', label: 'Out', role: 'main' }],
  modOutputs: [],
  assetSlots: [],
  telemetry: [{ key: 0, id: 'spectrum', kind: 'frame', maxHz: 30, size: BAND_SPECTRUM_BINS * 2 + 2 }],
  channels: { input: { kind: 'any' }, output: { kind: 'any' }, processing: 'per-lane', defaultExpansion: 'duplicate', defaultReduction: 'fold', supportsSpread: true },
  randomize: randomizeBand,
  defaultConfig: () => ({ fftSize: 2048 }),
  sanitizeConfig: (c) => ({ ...c, fftSize: bandFftSize(c) }),
  params: () => PARAMS,
};
