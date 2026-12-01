/** Modulation connection defaults, sanitising and (de)serialisation. */
import type { ModConnectionId, ModuleId, Seed } from '../../types/common.ts';
import type { ModConnection, ModCurve, ModMapping, ModTarget } from '../../types/modulation.ts';
import { hashSeed } from '../graph/ops.ts';

export const MOD_DEFAULTS = {
  amount: 0.5,
  offset: 0,
  smoothingMs: 0,
  phase: 0,
  rateScale: 1,
} as const;

const MAPPINGS: readonly ModMapping[] = ['parameter', 'normalized', 'linear', 'log'];

export function modConnectionId(sourceId: string, target: ModTarget, existing: ReadonlySet<string>): ModConnectionId {
  const base = `m:${sourceId}>${target.moduleId}.${target.paramId}`;
  let id = base;
  for (let k = 2; existing.has(id); k++) id = `${base}#${k}`;
  return id as ModConnectionId;
}

export function createModConnection(id: ModConnectionId, sourceId: ModuleId, target: ModTarget, masterSeed: Seed, overrides: Partial<ModConnection> = {}): ModConnection {
  return sanitizeModConnection({
    id,
    sourceId,
    sourceOutput: 0,
    target,
    enabled: true,
    mode: 'relative',
    amount: MOD_DEFAULTS.amount,
    polarity: 'bipolar',
    invert: false,
    offset: MOD_DEFAULTS.offset,
    curve: { kind: 'parameter' },
    mapping: 'parameter',
    rangeMin: null,
    rangeMax: null,
    smoothingMs: MOD_DEFAULTS.smoothingMs,
    perChannel: false,
    lanes: null,
    seed: hashSeed(id, masterSeed),
    phase: MOD_DEFAULTS.phase,
    rateScale: MOD_DEFAULTS.rateScale,
    ...overrides,
  });
}

const num = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const optNum = (v: unknown, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null);

function sanitizeCurve(c: unknown): ModCurve {
  if (!c || typeof c !== 'object') return { kind: 'parameter' };
  const o = c as Record<string, unknown>;
  if (o['kind'] === 'linear') return { kind: 'linear' };
  if (o['kind'] === 'exponential') return { kind: 'exponential', amount: num(o['amount'], 0, -1, 1) };
  if (o['kind'] === 'stepped') return { kind: 'stepped', steps: Math.round(num(o['steps'], 4, 2, 64)) };
  return { kind: 'parameter' };
}

/**
 * Coerce any (possibly old or hand-edited) connection object into a valid
 * ModConnection, filling missing fields with defaults. Returns null when the
 * identity fields (id, source, target) are unusable.
 */
export function sanitizeModConnection(raw: unknown): ModConnection {
  const o = (raw ?? {}) as Record<string, unknown>;
  const t = (o['target'] ?? {}) as Record<string, unknown>;
  let rangeMin = optNum(o['rangeMin'], -4, 4);
  let rangeMax = optNum(o['rangeMax'], -4, 4);
  if (rangeMin !== null && rangeMax !== null && rangeMin > rangeMax) [rangeMin, rangeMax] = [rangeMax, rangeMin];
  return {
    id: String(o['id'] ?? '') as ModConnectionId,
    sourceId: String(o['sourceId'] ?? '') as ModuleId,
    sourceOutput: Math.max(0, Math.round(num(o['sourceOutput'], 0, 0, 15))),
    target: { moduleId: String(t['moduleId'] ?? '') as ModuleId, paramId: String(t['paramId'] ?? '') as ModTarget['paramId'] },
    enabled: o['enabled'] !== false,
    mode: o['mode'] === 'absolute' ? 'absolute' : 'relative',
    amount: num(o['amount'], MOD_DEFAULTS.amount, -1, 1),
    polarity: o['polarity'] === 'unipolar' ? 'unipolar' : 'bipolar',
    invert: o['invert'] === true,
    offset: num(o['offset'], 0, -1, 1),
    curve: sanitizeCurve(o['curve']),
    mapping: MAPPINGS.includes(o['mapping'] as ModMapping) ? (o['mapping'] as ModMapping) : 'parameter',
    rangeMin,
    rangeMax,
    smoothingMs: num(o['smoothingMs'], 0, 0, 5000),
    perChannel: o['perChannel'] === true,
    lanes: Array.isArray(o['lanes']) ? [...new Set((o['lanes'] as unknown[]).filter((x): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x < 32))].sort((a, b) => a - b) : null,
    seed: (typeof o['seed'] === 'number' && Number.isFinite(o['seed']) ? (o['seed'] as number) >>> 0 : hashSeed(String(o['id'] ?? ''))) as Seed,
    phase: num(o['phase'], 0, 0, 1),
    rateScale: num(o['rateScale'], 1, 0.125, 8),
  };
}

/** Settings a user may edit (everything but identity and seed). */
export type ModSettingsPatch = Partial<Omit<ModConnection, 'id' | 'sourceId' | 'target' | 'seed' | 'sourceOutput'>>;
