/**
 * Time: multi-tap delay with filtered, saturating feedback (Module Reference §6).
 *
 * Every lane has its own delay line. Each tap reads at time × ratio, has its
 * own level, position across the lanes and feedback send. The summed sends
 * pass through a cross-feed between neighbouring lanes, low-cut and high-cut
 * filters, an optional allpass diffuser, a DC blocker and a soft saturator
 * before being written back. That chain bounds the loop's energy, so feedback
 * can exceed 100% for self-oscillation without running away.
 */
import type { JsonObject } from '../../../types/common.ts';
import type { ModuleDescriptor } from '../../../types/modules.ts';
import type { ParamSpec } from '../../../types/parameters.ts';
import { booleanParam, continuousParam, decibelParam, enumParam, frequencyParam } from '../../../core/parameters/spec.ts';
import { randomizeTime } from '../../strategies/randomize.ts';

export const TIME_GLOBALS = ['time', 'feedback', 'lowcut', 'hicut', 'drive', 'diffuse', 'cross', 'mode', 'glide', 'mix', 'gain'] as const;
export const TIME_TAP_PARAMS = ['on', 'ratio', 'level', 'pos', 'send'] as const;
export const TIME_DEFAULT_TAPS = 4;
export const TIME_MAX_TAPS = 8;
export const tapParamId = (k: number, name: (typeof TIME_TAP_PARAMS)[number]) => `tap[${k}].${name}`;

export function tapCount(config: Readonly<JsonObject>): number {
  const n = config['taps'];
  return typeof n === 'number' && Number.isFinite(n) ? Math.max(1, Math.min(TIME_MAX_TAPS, Math.round(n))) : TIME_DEFAULT_TAPS;
}

/** Maximum delay in seconds (memory: lanes × seconds × sampleRate × 4 bytes, capped at 64 MB in the kernel). */
export function maxSeconds(config: Readonly<JsonObject>): number {
  const n = config['maxSeconds'];
  return typeof n === 'number' && Number.isFinite(n) ? Math.max(0.5, Math.min(30, n)) : 10;
}

const cache = new Map<string, ParamSpec[]>();

function buildParams(taps: number, maxSec: number): ParamSpec[] {
  const ms = (v: number) => ({ ...frequencyParam({ id: 'time', label: 'Time', min: 0.5, max: maxSec * 1000, default: v, unit: 'ms', smoothingMs: 20, spanOctaves: 2, description: `Base delay time (log); taps read at time × their ratio. Up to ${maxSec} s.` }), displayPrecision: 1, display: undefined });
  const params: ParamSpec[] = [
    ms(Math.min(375, maxSec * 1000)),
    continuousParam({ id: 'feedback', label: 'Feedback', min: 0, max: 1.2, default: 0.35, precision: 2, display: 'percent', smoothing: { kind: 'linear', amount: 30 }, description: 'Amount of the taps’ sends written back into the lines. Above 100% the saturator holds the loop at a bounded, self-oscillating level.' }),
    frequencyParam({ id: 'lowcut', label: 'Low cut', min: 10, max: 2000, default: 40, smoothingMs: 30, rate: 'control', description: 'High-pass filter inside the feedback loop' }),
    frequencyParam({ id: 'hicut', label: 'High cut', min: 300, max: 20000, default: 9000, smoothingMs: 30, rate: 'control', description: 'Low-pass filter inside the feedback loop (darker repeats)' }),
    continuousParam({ id: 'drive', label: 'Drive', min: 0, max: 1, default: 0.15, precision: 2, description: 'Saturation in the feedback loop (from transparent to dense)' }),
    continuousParam({ id: 'diffuse', label: 'Diffuse', min: 0, max: 1, default: 0, precision: 2, description: 'Allpass smearing in the feedback loop: repeats blur into a wash' }),
    continuousParam({ id: 'cross', label: 'Cross', min: 0, max: 1, default: 0, precision: 2, description: 'Feeds each lane’s feedback into the next lane (ping-pong at 2 channels)' }),
    enumParam({ id: 'mode', label: 'Mode', options: ['tape', 'jump'], default: 0, description: 'Time changes: tape = glide (pitch bends); jump = crossfade to the new time (no pitch bend)' }),
    { ...frequencyParam({ id: 'glide', label: 'Glide', min: 5, max: 3000, default: 150, unit: 'ms', smoothingMs: 20, rate: 'control', description: 'Tape mode: how slowly the delay time follows changes' }), displayPrecision: 0, display: undefined },
    continuousParam({ id: 'mix', label: 'Mix', min: 0, max: 1, default: 0.4, precision: 2, display: 'percent', description: 'Dry/wet' }),
    decibelParam({ id: 'gain', label: 'Gain', min: -60, max: 12, default: 0, description: 'Output level' }),
  ];
  for (let k = 0; k < taps; k++) {
    const group = `Tap ${k + 1}`;
    const id = (n: (typeof TIME_TAP_PARAMS)[number]) => tapParamId(k, n);
    params.push(
      booleanParam({ id: id('on'), label: `T${k + 1}`, group, default: k < 2 }),
      { ...frequencyParam({ id: id('ratio'), label: 'Ratio', group, min: 0.01, max: 2, default: (k + 1) / taps, unit: 'x', smoothingMs: 20, spanOctaves: 1, description: 'Tap time as a fraction of Time' }), displayPrecision: 3, display: 'ratio' },
      decibelParam({ id: id('level'), label: 'Level', group, min: -60, max: 6, default: -3 - 3 * k, smoothingMs: 20, rate: 'control', description: 'Tap output level' }),
      continuousParam({ id: id('pos'), label: 'Pos', group, min: -1, max: 1, default: taps > 1 ? -1 + (2 * k) / (taps - 1) : 0, precision: 2, domain: 'physical', span: 2, description: 'Tap position across channels (−1 first, +1 last, equal-power)' }),
      continuousParam({ id: id('send'), label: 'Send', group, min: 0, max: 1, default: k === 0 ? 1 : 0.5, precision: 2, display: 'percent', description: 'How much of this tap feeds back' }),
    );
  }
  return params;
}

/** Parameters the kernel reads per channel (M6): per-channel offsets and channel-scoped modulation. */
export const TIME_CHANNEL_PARAMS: ReadonlySet<string> = new Set(['time', 'mix', 'feedback', 'gain']);

export const timeDescriptor: ModuleDescriptor = {
  channelParams: (id) => TIME_CHANNEL_PARAMS.has(id),
  type: 'time',
  version: 1,
  displayName: 'Time',
  description: 'Multi-tap delay: repeats, smears and self-oscillating loops, with filtered, saturating feedback and per-tap placement across channels.',
  category: 'processor',
  inputs: [{ id: 'in', label: 'In', role: 'main' }],
  outputs: [{ id: 'out', label: 'Out', role: 'main' }],
  modOutputs: [],
  assetSlots: [],
  telemetry: [],
  channels: {
    input: { kind: 'any' },
    output: { kind: 'any' },
    processing: 'per-lane',
    defaultExpansion: 'duplicate',
    defaultReduction: 'fold',
    supportsSpread: true,
  },
  morphGates: (config) => Array.from({ length: tapCount(config) }, (_, k) => ({ gate: tapParamId(k, 'on'), level: tapParamId(k, 'level') })),
  randomize: randomizeTime,
  defaultConfig: () => ({ taps: TIME_DEFAULT_TAPS, maxSeconds: 10 }),
  sanitizeConfig: (c) => ({ ...c, taps: tapCount(c), maxSeconds: maxSeconds(c) }),
  params: (config) => {
    const key = `${tapCount(config)}|${maxSeconds(config)}`;
    let p = cache.get(key);
    if (!p) {
      p = buildParams(tapCount(config), maxSeconds(config));
      cache.set(key, p);
    }
    return p;
  },
};
