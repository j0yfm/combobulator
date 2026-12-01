/**
 * Channels (M6): explicit channel mapping inside the graph. Reduces the bus to a
 * number of source channels (fold), then places them on a number of output
 * channels (ring with spread, duplicate, distribute, direct), with a continuous,
 * modulatable rotation and per-channel output gain. Covers mono → many, stereo →
 * many, many → stereo, many → many and moving distributions.
 */
import type { ModuleDescriptor } from '../../../types/modules.ts';
import type { ParamSpec } from '../../../types/parameters.ts';
import { continuousParam, decibelParam, enumParam, integerParam } from '../../../core/parameters/spec.ts';
import { CHANNEL_FOLDS, CHANNEL_LAYOUTS } from './placement.ts';

export const CHANNELS_PARAMS: ParamSpec[] = [
  integerParam({ id: 'inputs', label: 'Inputs', min: 1, max: 32, default: 2, description: 'Source channels: the bus is folded down to this many (each bus channel i joins source i mod Inputs), so no channel is dropped. Clamped to the bus width.' }),
  enumParam({ id: 'fold', label: 'Fold', options: [...CHANNEL_FOLDS], default: 0, description: 'How bus channels combine into a source: fold (1/√k, keeps power), average (1/k), sum (1/1)' }),
  integerParam({ id: 'outputs', label: 'Outputs', min: 1, max: 32, default: 32, description: 'Channels the sources are placed on (channels above this are silent). Clamped to the bus width.' }),
  enumParam({ id: 'layout', label: 'Layout', options: [...CHANNEL_LAYOUTS], default: 0, description: 'ring: sources spaced around the outputs by Spread; duplicate: source k on every output k, k+Inputs, …; distribute: sources spread evenly, one output each; direct: source k on output k' }),
  continuousParam({ id: 'spread', label: 'Spread', min: 0, max: 1, default: 1, precision: 2, display: 'percent', description: 'Ring layout: 1 = sources evenly around all outputs, 0 = all sources at one point' }),
  continuousParam({ id: 'rotate', label: 'Rotate', min: 0, max: 1, default: 0, precision: 3, rate: 'audio', description: 'Turns the whole placement around the outputs (1 = a full turn), with equal-power crossfades between neighbouring channels. Modulate it for moving sound.' }),
  decibelParam({ id: 'gain', label: 'Gain', min: -60, max: 12, default: 0, description: 'Output gain; per-channel offsets make channel gain patterns' }),
  continuousParam({ id: 'mix', label: 'Mix', min: 0, max: 1, default: 1, precision: 2, display: 'percent', description: 'Dry/wet: 0 = bus unchanged, 1 = fully remapped' }),
];

export const CHANNELS_CHANNEL_PARAMS: ReadonlySet<string> = new Set(['gain', 'mix']);
export const CHANNELS_LEVELS = 64; // telemetry frame: 32 input peaks + 32 output peaks

export const channelsDescriptor: ModuleDescriptor = {
  channelParams: (id) => CHANNELS_CHANNEL_PARAMS.has(id),
  type: 'channels',
  version: 1,
  displayName: 'Channels',
  description: 'Channel mapping: fold the bus to source channels and place them on output channels (ring, duplicate, distribute, direct) with spread, rotation and per-channel gain.',
  category: 'processor',
  inputs: [{ id: 'in', label: 'In', role: 'main' }],
  outputs: [{ id: 'out', label: 'Out', role: 'main' }],
  modOutputs: [],
  assetSlots: [],
  telemetry: [{ key: 0, id: 'levels', kind: 'frame', maxHz: 30 }],
  channels: { input: { kind: 'any' }, output: { kind: 'any' }, processing: 'multichannel', defaultExpansion: 'duplicate', defaultReduction: 'fold', supportsSpread: true },
  randomize: (ctx) => {
    const out: Record<string, number> = {};
    if (ctx.random() < ctx.intensity) out['layout'] = Math.floor(ctx.random() * CHANNEL_LAYOUTS.length);
    out['spread'] = Math.max(0, Math.min(1, (ctx.current['spread'] ?? 1) + (ctx.random() * 2 - 1) * ctx.intensity));
    out['rotate'] = ((ctx.current['rotate'] ?? 0) + ctx.random() * ctx.intensity) % 1;
    for (const k of Object.keys(out)) if (ctx.excluded.has(k)) delete out[k];
    return out;
  },
  defaultConfig: () => ({}),
  sanitizeConfig: (c) => ({ ...c }),
  params: () => CHANNELS_PARAMS,
};
