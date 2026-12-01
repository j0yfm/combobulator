/**
 * Viz: audio analysis (Module Reference §9, DSP_NOTES §9). A pass-through
 * module (audio out = audio in, bit-exact) with analysis taps: oscilloscope,
 * waveform history, spectrum, spectrogram, peak/RMS meters and channel
 * correlation. Analysis runs only while the view is open (subscription), at
 * up to 30 frames per second, and only for the selected channel(s).
 * Parameter order is append-only.
 */
import type { ModuleDescriptor } from '../../../types/modules.ts';
import { booleanParam, continuousParam, enumParam, frequencyParam } from '../../../core/parameters/spec.ts';
import { randomizeNothing } from '../../strategies/randomize.ts';

export const VIZ_CHANNELS = ['all', 'sum', 'side', ...Array.from({ length: 32 }, (_, i) => String(i + 1))] as const;
export const VIZ_VIEWS = ['scope', 'waveform', 'spectrum', 'spectrogram', 'meters'] as const;
export const VIZ_SCOPE_POINTS = 512;
export const VIZ_SPEC_BINS = 256;
export const VIZ_FFT = 4096;
/** Frame header length (see the kernel for the layout). */
export const VIZ_HEADER = 8;

const PARAMS = [
  booleanParam({ id: 'freeze', label: 'Freeze', default: false, description: 'Stop updating the displays (audio keeps passing through); modulatable, so a Peak can freeze it' }),
  enumParam({ id: 'channel', label: 'Channel', options: [...VIZ_CHANNELS], default: 0, description: 'Which signal to analyse: all channels separately, their sum, the difference of the first two (side), or one channel' }),
  { ...frequencyParam({ id: 'timebase', label: 'Timebase', min: 2, max: 500, default: 20, unit: 'ms', smoothingMs: 0, rate: 'control', spanOctaves: 2, description: 'Oscilloscope window length' }), displayPrecision: 1 },
  booleanParam({ id: 'trigger', label: 'Trigger', default: true, description: 'Oscilloscope trigger on rising zero crossings (stable display of periodic signals)' }),
  continuousParam({ id: 'smoothing', label: 'Smoothing', min: 0, max: 0.95, default: 0.6, precision: 2, description: 'Spectrum averaging between frames' }),
];

export const vizDescriptor: ModuleDescriptor = {
  type: 'viz',
  version: 1,
  displayName: 'Viz',
  description: 'Analysis: oscilloscope, waveform, spectrum, spectrogram, peak/RMS meters and correlation. Passes audio through unchanged.',
  category: 'analysis',
  inputs: [{ id: 'in', label: 'In', role: 'main' }],
  outputs: [{ id: 'out', label: 'Out', role: 'main' }],
  modOutputs: [],
  assetSlots: [],
  telemetry: [{ key: 0, id: 'analysis', kind: 'frame', maxHz: 30 }],
  channels: { input: { kind: 'any' }, output: { kind: 'any' }, processing: 'multichannel', defaultExpansion: 'duplicate', defaultReduction: 'fold', supportsSpread: false },
  randomize: randomizeNothing,
  defaultConfig: () => ({ view: 'scope' }),
  sanitizeConfig: (c) => ({ ...c, view: (VIZ_VIEWS as readonly string[]).includes(String(c['view'])) ? String(c['view']) : 'scope' }),
  params: () => PARAMS,
};
