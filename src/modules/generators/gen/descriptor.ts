/**
 * Gen: multi-component experimental sound generator (Module Reference §2).
 *
 * C independent components, each with enable, waveform (band-limited sine,
 * triangle, saw, square, pulse; white and pink noise), frequency, or a ratio
 * to a lower-numbered reference component, fine tune, amplitude, phase offset,
 * pulse width and lane position. At generator level: gain, detune spread,
 * position spread and automatic headroom. A parameter-aware randomisation
 * strategy (descriptor.randomize) supports sound discovery.
 *
 * Not yet: audio-rate FM/AM between components and from a sidechain input
 * (Reference §2.8–2.9). The parameters are modulation-ready for the
 * modulation engine (Milestone 3).
 */
import type { JsonObject } from '../../../types/common.ts';
import type { ModuleDescriptor, RandomizeContext } from '../../../types/modules.ts';
import type { ParamSpec } from '../../../types/parameters.ts';
import { booleanParam, continuousParam, decibelParam, enumParam, frequencyParam } from '../../../core/parameters/spec.ts';

export const GEN_WAVEFORMS = ['sine', 'triangle', 'saw', 'square', 'pulse', 'white', 'pink'] as const;
export const GEN_MAX_COMPONENTS = 16;
export const GEN_DEFAULT_COMPONENTS = 8;

/** Global parameters come first; then one block per component, in this order. */
export const GEN_GLOBALS = ['gain', 'spread', 'headroom', 'detune'] as const;
export const GEN_COMPONENT_PARAMS = ['on', 'wave', 'freq', 'ratio', 'ref', 'fine', 'amp', 'phase', 'width', 'pos'] as const;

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
    continuousParam({
      id: 'detune',
      label: 'Detune',
      min: 0,
      max: 100,
      default: 0,
      unit: 'ct',
      precision: 1,
      domain: 'physical',
      span: 50,
      description: 'Spreads the components symmetrically in pitch: the first goes down, the last goes up by this many cents',
    }),
  ];
  for (let c = 0; c < count; c++) {
    const group = `Component ${c + 1}`;
    const p = (name: (typeof GEN_COMPONENT_PARAMS)[number]) => componentParamId(c, name);
    params.push(
      booleanParam({ id: p('on'), label: 'On', group, default: c === 0, description: 'Component enable (fades in and out to avoid clicks)' }),
      enumParam({ id: p('wave'), label: 'Wave', group, options: [...GEN_WAVEFORMS], default: 0, description: 'Waveform; periodic shapes are band-limited' }),
      frequencyParam({ id: p('freq'), label: 'Freq', group, min: 0.1, max: 20000, default: 110 * (c + 1), smoothingMs: 25, spanOctaves: 4, description: 'Frequency (log). Ignored while the component follows a reference.' }),
      {
        ...frequencyParam({
        id: p('ratio'),
        label: 'Ratio',
        group,
        min: 1 / 64,
        max: 64,
        default: 1,
        unit: 'x',
        smoothingMs: 25,
        spanOctaves: 2,
        description: 'Frequency as a multiple of the reference component (harmonic, inharmonic or near-unison relationships)',
        }),
        displayPrecision: 3,
        display: 'ratio',
      },
      enumParam({
        id: p('ref'),
        label: 'Ref',
        group,
        options: ['free', ...Array.from({ length: c }, (_, i) => `C${i + 1}`)],
        default: 0,
        description: 'free = own frequency; Cn = follow component n × ratio (only lower-numbered components, so references never loop)',
      }),
      continuousParam({ id: p('fine'), label: 'Fine', group, min: -100, max: 100, default: 0, unit: 'ct', precision: 1, smoothing: { kind: 'linear', amount: 20 }, domain: 'physical', span: 100, description: 'Fine tune in cents' }),
      decibelParam({ id: p('amp'), label: 'Amp', group, min: -60, max: 0, default: -12, randomize: true, description: 'Component amplitude; the minimum is silence' }),
      continuousParam({ id: p('phase'), label: 'Phase', group, min: 0, max: 360, default: 0, unit: 'deg', precision: 0, rate: 'audio', smoothing: { kind: 'linear', amount: 10 }, domain: 'physical', span: 180, wrap: true, description: 'Phase offset; moving it continuously acts as phase modulation' }),
      continuousParam({ id: p('width'), label: 'Width', group, min: 0.01, max: 0.99, default: 0.5, precision: 2, description: 'Pulse width (pulse waveform only)' }),
      continuousParam({ id: p('pos'), label: 'Pos', group, min: 0, max: 1, default: 0.5, precision: 2, description: 'Position across output channels: 0 = first channel, 1 = last, equal-power in between' }),
    );
  }
  return params;
}

/**
 * Randomisation strategy (Reference §2.11): picks a relationship family, then
 * builds frequencies, waveforms, levels and positions around it. Total linear
 * amplitude is kept near 1, so randomising explores timbre instead of maximising loudness.
 * Intensity sets how many components take part and how far values move.
 */
const FAMILIES = ['harmonic', 'inharmonic', 'cluster', 'spread', 'sub'] as const;

function randomizeGen(ctx: RandomizeContext): Record<string, number> {
  const r = ctx.random;
  const out: Record<string, number> = {};
  const set = (id: string, v: number) => {
    if (!ctx.excluded.has(id)) out[id] = v;
  };
  const count = componentCount(ctx.config);
  const family = FAMILIES[Math.floor(r() * FAMILIES.length)]!;
  const base = 40 * Math.pow(2, r() * 5 * Math.max(0.3, ctx.intensity)); // 40 Hz – 1.3 kHz
  const active = Math.max(1, Math.min(count, Math.round(1 + r() * (count - 1) * ctx.intensity)));
  const amps: number[] = [];
  for (let c = 0; c < count; c++) {
    const id = (n: (typeof GEN_COMPONENT_PARAMS)[number]) => componentParamId(c, n);
    const on = c < active;
    set(id('on'), on ? 1 : 0);
    if (!on) continue;
    let mult: number;
    switch (family) {
      case 'harmonic':
        mult = c + 1;
        break;
      case 'inharmonic':
        mult = c === 0 ? 1 : 1 + c * (1.1 + r() * 0.9) + r() * 0.37;
        break;
      case 'cluster':
        mult = Math.pow(2, ((r() * 2 - 1) * 60 * ctx.intensity) / 1200);
        break;
      case 'sub':
        mult = 1 / (c + 1);
        break;
      default:
        mult = Math.pow(2, (r() * 2 - 1) * 4 * ctx.intensity);
    }
    // Express relationships as ratios to component 1, so moving C1 moves the whole structure.
    if (c === 0) {
      set(id('ref'), 0);
      set(id('freq'), base);
    } else {
      set(id('ref'), 1);
      set(id('ratio'), Math.max(1 / 64, Math.min(64, mult)));
    }
    const waves = [0, 0, 0, 1, 1, 2, 4, 6];
    set(id('wave'), waves[Math.floor(r() * waves.length)]!);
    set(id('fine'), (r() * 2 - 1) * 8 * ctx.intensity);
    set(id('phase'), r() * 360);
    set(id('width'), 0.1 + r() * 0.8);
    set(id('pos'), r());
    amps.push(0.3 + r() * 0.7);
  }
  const sum = amps.reduce((a, b) => a + b, 0) || 1;
  let k = 0;
  for (let c = 0; c < active; c++) set(componentParamId(c, 'amp'), 20 * Math.log10(Math.max(0.001, amps[k++]! / sum)));
  set('spread', r() * ctx.intensity);
  set('detune', r() < 0.5 ? 0 : r() * 30 * ctx.intensity);
  return out;
}

/** Parameters the kernel reads per channel (M6): per-channel offsets and channel-scoped modulation. */
export const GEN_CHANNEL_PARAMS: ReadonlySet<string> = new Set(['gain']);

export const genDescriptor: ModuleDescriptor = {
  channelParams: (id) => GEN_CHANNEL_PARAMS.has(id),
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
  randomize: randomizeGen,
  morphGates: (config) => Array.from({ length: componentCount(config) }, (_, c) => ({ gate: componentParamId(c, 'on'), level: componentParamId(c, 'amp') })),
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
