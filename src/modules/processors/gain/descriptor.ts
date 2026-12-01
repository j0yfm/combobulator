/**
 * Gain: amplitude and channel manipulation (Module Reference §7).
 *
 * Signal path per quantum:
 *   input × inputGain → width (1 = unchanged, 0 = all lanes replaced by their mean)
 *   → rotate (lane i → lane (i + r) mod N) → per-lane trim, mute and invert
 *   → balance → output gain → global invert → dry/wet mix with the untouched input
 *
 * Per-lane controls: `laneControls` (config, default 8) sets of trim and mute.
 * With more engine lanes than controls, lane i uses control (i mod laneControls),
 * so every lane is always governed by a control and none is silently ignored.
 */
import type { JsonObject } from '../../../types/common.ts';
import type { ModuleDescriptor } from '../../../types/modules.ts';
import type { ParamSpec } from '../../../types/parameters.ts';
import { booleanParam, continuousParam, decibelParam, integerParam } from '../../../core/parameters/spec.ts';
import { randomizeGain } from '../../strategies/randomize.ts';

export const GAIN_GLOBALS = ['input', 'gain', 'balance', 'width', 'rotate', 'invert', 'mix'] as const;
export const GAIN_LANE_PARAMS = ['trim', 'mute'] as const;
export const GAIN_DEFAULT_LANE_CONTROLS = 8;
export const laneParamId = (lane: number, name: (typeof GAIN_LANE_PARAMS)[number]) => `lane[${lane}].${name}`;

function laneControls(config: Readonly<JsonObject>): number {
  const n = config['laneControls'];
  return typeof n === 'number' && Number.isFinite(n) ? Math.max(1, Math.min(32, Math.round(n))) : GAIN_DEFAULT_LANE_CONTROLS;
}

const cache = new Map<number, ParamSpec[]>();

function buildParams(n: number): ParamSpec[] {
  const params: ParamSpec[] = [
    decibelParam({ id: 'input', label: 'Input', min: -60, max: 24, default: 0, description: 'Input gain before all channel processing' }),
    decibelParam({ id: 'gain', label: 'Gain', min: -60, max: 24, default: 0, description: 'Output gain; the minimum is silence' }),
    continuousParam({ id: 'balance', label: 'Pan', min: -1, max: 1, default: 0, precision: 2, domain: 'physical', span: 2, rate: 'audio', description: 'Pan / stereo balance with an equal-power law: the side opposite the direction is attenuated, reaching silence at the end of travel (generalised to any channel count)' }),
    continuousParam({ id: 'width', label: 'Width', min: 0, max: 1, default: 1, precision: 2, description: '1 = channels unchanged; 0 = every channel carries the mean of all channels' }),
    integerParam({ id: 'rotate', label: 'Rotate', min: 0, max: 31, default: 0, description: 'Shifts channel i to channel i + rotate (wrapping around)' }),
    booleanParam({ id: 'invert', label: 'Invert', default: false, description: 'Polarity inversion of the processed signal' }),
    continuousParam({ id: 'mix', label: 'Mix', min: 0, max: 1, default: 1, precision: 2, display: 'percent', description: 'Dry/wet: 0 = input unchanged, 1 = fully processed' }),
  ];
  for (let l = 0; l < n; l++) {
    const group = `Channel ${l + 1}`;
    params.push(
      decibelParam({ id: laneParamId(l, 'trim'), label: `Ch ${l + 1}`, group, min: -60, max: 12, default: 0, description: `Channel ${l + 1} trim` }),
      booleanParam({ id: laneParamId(l, 'mute'), label: `Mute ${l + 1}`, group, default: false, description: `Mute channel ${l + 1}` }),
    );
  }
  return params;
}

export const gainDescriptor: ModuleDescriptor = {
  type: 'gain',
  version: 1,
  displayName: 'Gain',
  description: 'Level and channel control: input and output gain, per-channel trim and mute, balance, width, channel rotation, polarity and dry/wet.',
  category: 'processor',
  inputs: [{ id: 'in', label: 'In', role: 'main' }],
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
    supportsSpread: false,
  },
  morphGates: (config) => Array.from({ length: laneControls(config) }, (_, l) => ({ gate: laneParamId(l, 'mute'), level: laneParamId(l, 'trim'), open: 0 })),
  randomize: randomizeGain,
  defaultConfig: () => ({ laneControls: GAIN_DEFAULT_LANE_CONTROLS }),
  sanitizeConfig: (c) => ({ ...c, laneControls: laneControls(c) }),
  params: (config) => {
    const n = laneControls(config);
    let p = cache.get(n);
    if (!p) {
      p = buildParams(n);
      cache.set(n, p);
    }
    return p;
  },
};
