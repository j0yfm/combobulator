/**
 * ParamSpec builders. Modules declare parameters with these, so every
 * parameter gets complete, consistent metadata (Module Reference §1.1)
 * without repeating boilerplate.
 */
import type { ParamSpec, ParamUnit, ParamSmoothing, ParamRate, ModDomain } from '../../types/parameters.ts';

interface Common {
  id: string;
  label: string;
  shortLabel?: string;
  description?: string;
  group?: string;
}

const NO_SMOOTH: ParamSmoothing = { kind: 'none', amount: 0 };

function base(c: Common): Pick<ParamSpec, 'id' | 'label' | 'shortLabel' | 'description' | 'group'> {
  const out: Pick<ParamSpec, 'id' | 'label' | 'shortLabel' | 'description' | 'group'> = { id: c.id, label: c.label };
  if (c.shortLabel !== undefined) out.shortLabel = c.shortLabel;
  if (c.description !== undefined) out.description = c.description;
  if (c.group !== undefined) out.group = c.group;
  return out;
}

/** Frequency-like quantity: log mapping, octave-domain modulation, log-domain smoothing. */
export function frequencyParam(
  c: Common & { min: number; max: number; default: number; unit?: ParamUnit; smoothingMs?: number; rate?: ParamRate; spanOctaves?: number },
): ParamSpec {
  return {
    ...base(c),
    type: 'continuous',
    unit: c.unit ?? 'Hz',
    min: c.min,
    max: c.max,
    default: c.default,
    mapping: { kind: 'log' },
    displayPrecision: 1,
    display: 'hz-or-khz',
    smoothing: { kind: 'exponential', amount: c.smoothingMs ?? 20 },
    rate: c.rate ?? 'audio',
    modulation: { eligible: true, domain: 'octaves', span: c.spanOctaves ?? 4, range: 'clamp' },
    channelVariant: true,
    randomization: { enabled: true, maxDeviation: 0.5 },
    morph: 'mapped',
    serialization: 'value',
  };
}

/** Gain in dB. `min` is treated as −∞ (silence). Smoothed linearly in dB. */
export function decibelParam(
  c: Common & { min: number; max: number; default: number; smoothingMs?: number; rate?: ParamRate; randomize?: boolean },
): ParamSpec {
  return {
    ...base(c),
    type: 'continuous',
    unit: 'dB',
    min: c.min,
    max: c.max,
    default: c.default,
    mapping: { kind: 'decibel', silenceBelowMin: true },
    displayPrecision: 1,
    display: 'db-with-inf',
    smoothing: { kind: 'linear', amount: c.smoothingMs ?? 20 },
    rate: c.rate ?? 'audio',
    modulation: { eligible: true, domain: 'decibels', span: 24, range: 'clamp' },
    channelVariant: true,
    randomization: { enabled: c.randomize ?? false, maxDeviation: 0.25 },
    morph: 'mapped',
    serialization: 'value',
  };
}

/** Generic continuous parameter, linear or power mapping. */
export function continuousParam(
  c: Common & {
    min: number;
    max: number;
    default: number;
    unit?: ParamUnit;
    curve?: number;
    precision?: number;
    smoothing?: ParamSmoothing;
    rate?: ParamRate;
    domain?: ModDomain;
    span?: number;
    wrap?: boolean;
    display?: string;
  },
): ParamSpec {
  return {
    ...(c.display ? { display: c.display } : {}),
    ...base(c),
    type: 'continuous',
    unit: c.unit ?? '',
    min: c.min,
    max: c.max,
    default: c.default,
    mapping: c.curve !== undefined && c.curve !== 1 ? { kind: 'power', curve: c.curve } : { kind: 'linear' },
    displayPrecision: c.precision ?? 2,
    smoothing: c.smoothing ?? { kind: 'linear', amount: 20 },
    rate: c.rate ?? 'control',
    modulation: { eligible: true, domain: c.domain ?? 'normalized', span: c.span ?? 1, range: c.wrap ? 'wrap' : 'clamp' },
    channelVariant: true,
    randomization: { enabled: true, maxDeviation: 0.5 },
    morph: 'mapped',
    serialization: 'value',
  };
}

export function enumParam(c: Common & { options: string[]; default: number; exclude?: number[] }): ParamSpec {
  const randomization: ParamSpec['randomization'] = { enabled: true };
  if (c.exclude) randomization.exclude = c.exclude;
  return {
    ...base(c),
    type: 'enum',
    unit: '',
    min: 0,
    max: c.options.length - 1,
    default: c.default,
    mapping: { kind: 'stepped' },
    options: c.options,
    displayPrecision: 0,
    smoothing: NO_SMOOTH,
    rate: 'control',
    modulation: { eligible: true, domain: 'stepped', span: 1, range: 'clamp' },
    channelVariant: false,
    randomization,
    morph: 'step-at-midpoint',
    serialization: 'value',
  };
}

export function integerParam(c: Common & { min: number; max: number; default: number; unit?: ParamUnit }): ParamSpec {
  return {
    ...base(c),
    type: 'integer',
    unit: c.unit ?? '',
    min: c.min,
    max: c.max,
    default: c.default,
    mapping: { kind: 'stepped' },
    displayPrecision: 0,
    smoothing: NO_SMOOTH,
    rate: 'control',
    modulation: { eligible: true, domain: 'stepped', span: 1, range: 'clamp' },
    channelVariant: false,
    randomization: { enabled: true },
    morph: 'step-at-midpoint',
    serialization: 'value',
  };
}

export function booleanParam(c: Common & { default: boolean }): ParamSpec {
  return {
    ...base(c),
    type: 'boolean',
    unit: '',
    min: 0,
    max: 1,
    default: c.default ? 1 : 0,
    mapping: { kind: 'stepped' },
    options: ['off', 'on'],
    displayPrecision: 0,
    smoothing: NO_SMOOTH,
    rate: 'control',
    modulation: { eligible: true, domain: 'stepped', span: 1, range: 'clamp' },
    channelVariant: false,
    randomization: { enabled: false },
    morph: 'step-at-end',
    serialization: 'value',
  };
}

export function triggerParam(c: Common): ParamSpec {
  return {
    ...base(c),
    type: 'trigger',
    unit: '',
    min: 0,
    max: 1,
    default: 0,
    mapping: { kind: 'stepped' },
    displayPrecision: 0,
    smoothing: NO_SMOOTH,
    rate: 'control',
    modulation: { eligible: false, domain: 'stepped', span: 1, range: 'clamp' },
    channelVariant: false,
    randomization: { enabled: false },
    morph: 'step-at-start',
    serialization: 'none',
  };
}

/** Structural self-check, used by tests and descriptor registration. Returns a list of problems. */
export function checkSpec(spec: ParamSpec): string[] {
  const p: string[] = [];
  if (!spec.id) p.push('missing id');
  if (!(spec.min <= spec.max)) p.push(`${spec.id}: min > max`);
  if (spec.default < spec.min || spec.default > spec.max) p.push(`${spec.id}: default out of range`);
  if (spec.mapping.kind === 'log' && spec.min <= 0) p.push(`${spec.id}: log mapping needs min > 0`);
  if (spec.modulation.domain === 'octaves' && spec.min <= 0) p.push(`${spec.id}: octave domain needs min > 0`);
  if (spec.type === 'enum' && (!spec.options || spec.options.length !== spec.max - spec.min + 1))
    p.push(`${spec.id}: enum options do not match range`);
  if ((spec.type === 'enum' || spec.type === 'boolean' || spec.type === 'integer') && spec.smoothing.kind !== 'none')
    p.push(`${spec.id}: discrete parameter must not be smoothed`);
  if (spec.type === 'trigger' && spec.serialization !== 'none') p.push(`${spec.id}: triggers are not serialised`);
  return p;
}
