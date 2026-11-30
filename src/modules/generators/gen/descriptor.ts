/**
 * Gen: multi-component experimental sound generator (Module Reference §2).
 *
 * Milestone 1B scope (the "oscillator core"): C independent components, each
 * with enable, waveform (band-limited sine, triangle, saw, square, pulse;
 * white and pink noise), frequency, fine tune, amplitude, phase offset, pulse
 * width and lane position. At generator level: gain, spread and automatic
 * headroom.
 *
 * Planned for Milestone 2 (Reference §2.4, 2.7–2.9, 2.11): ratio mode with
 * reference components, audio-rate FM/AM/PM between components and from a
 * sidechain input, mute/solo convenience, and the randomisation strategy.
 */
import type { JsonObject } from '../../../types/common.ts';
import type { ModuleDescriptor } from '../../../types/modules.ts';
import type { ParamSpec } from '../../../types/parameters.ts';
import { booleanParam, continuousParam, decibelParam, enumParam, frequencyParam } from '../../../core/parameters/spec.ts';

export const GEN_WAVEFORMS = ['sine', 'triangle', 'saw', 'square', 'pulse', 'white', 'pink'] as const;
export const GEN_MAX_COMPONENTS = 16;
export const GEN_DEFAULT_COMPONENTS = 8;

/** Global parameters come first; then one block per component, in this order. */
export const GEN_GLOBALS = ['gain', 'spread', 'headroom'] as const;
export const GEN_COMPONENT_PARAMS = ['on', 'wave', 'freq', 'fine', 'amp', 'phase', 'width', 'pos'] as const;

export const componentParamId = (c: number, name: (typeof GEN_COMPONENT_PARAMS)[number]) => `component[${c}].${name}`;

function componentCount(config: Readonly<JsonObject>): number {
  const n = config['components'];
  return typeof n === 'number' && Number.isFinite(n) ? Math.max(1, Math.min(GEN_MAX_COMPONENTS, Math.round(n))) : GEN_DEFAULT_COMPONENTS;
}

const cache = new Map<number, ParamSpec[]>();

function buildParams(count: number): ParamSpec[] {
  const params: ParamSpec[] = [
    decibelParam({ id: 'gain', label: 'Gain', min: -60, max: 12, default: 0, description: 'Generator output level' }),
    continuousParam({
      id: 'spread',
      label: 'Spread',
      min: 0,
      max: 1,
      default: 0,
      precision: 2,
      description: 'Moves components from their own positions toward an even distribution across all channels',
    }),
    booleanParam({ id: 'headroom', label: 'Headroom', default: true, description: 'Automatically lowers the level when the active components would sum above full scale' }),
  ];
  for (let c = 0; c < count; c++) {
    const group = `Component ${c + 1}`;
    const p = (name: (typeof GEN_COMPONENT_PARAMS)[number]) => componentParamId(c, name);
    params.push(
      booleanParam({ id: p('on'), label: 'On', group, default: c === 0, description: 'Component enable (fades in and out to avoid clicks)' }),
      enumParam({ id: p('wave'), label: 'Wave', group, options: [...GEN_WAVEFORMS], default: 0, description: 'Waveform; periodic shapes are band-limited' }),
      frequencyParam({ id: p('freq'), label: 'Freq', group, min: 0.1, max: 20000, default: 110 * (c + 1), smoothingMs: 25, spanOctaves: 4, description: 'Frequency (log)' }),
      continuousParam({ id: p('fine'), label: 'Fine', group, min: -100, max: 100, default: 0, unit: 'ct', precision: 1, smoothing: { kind: 'linear', amount: 20 }, domain: 'physical', span: 100, description: 'Fine tune in cents' }),
      decibelParam({ id: p('amp'), label: 'Amp', group, min: -60, max: 0, default: -12, randomize: true, description: 'Component amplitude; the minimum is silence' }),
      continuousParam({ id: p('phase'), label: 'Phase', group, min: 0, max: 360, default: 0, unit: 'deg', precision: 0, rate: 'audio', smoothing: { kind: 'linear', amount: 10 }, domain: 'physical', span: 180, wrap: true, description: 'Phase offset; moving it continuously acts as phase modulation' }),
      continuousParam({ id: p('width'), label: 'Width', group, min: 0.01, max: 0.99, default: 0.5, precision: 2, description: 'Pulse width (pulse waveform only)' }),
      continuousParam({ id: p('pos'), label: 'Pos', group, min: 0, max: 1, default: 0.5, precision: 2, description: 'Position across output channels: 0 = first channel, 1 = last, equal-power in between' }),
    );
  }
  return params;
}

export const genDescriptor: ModuleDescriptor = {
  type: 'gen',
  version: 1,
  displayName: 'Gen',
  description: 'Multi-component generator: independent band-limited oscillators and noise sources, each placed across the output channels.',
  category: 'generator',
  inputs: [],
  outputs: [{ id: 'out', label: 'Out', role: 'main' }],
  modOutputs: [],
  assetSlots: [],
  telemetry: [],
  channels: {
    input: { kind: 'any' },
    output: { kind: 'any' },
    processing: 'multichannel',
    defaultExpansion: 'duplicate',
    defaultReduction: 'fold',
    supportsSpread: true,
  },
  defaultConfig: () => ({ components: GEN_DEFAULT_COMPONENTS }),
  sanitizeConfig: (c) => ({ ...c, components: componentCount(c) }),
  params: (config) => {
    const n = componentCount(config);
    let p = cache.get(n);
    if (!p) {
      p = buildParams(n);
      cache.set(n, p);
    }
    return p;
  },
};
