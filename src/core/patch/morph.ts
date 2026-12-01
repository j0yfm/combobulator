/**
 * Snapshot morphing (Governing Spec §12; Module Reference §15). Pure: a plan is
 * built once from two states, then evaluated at any position 0..1. The app's
 * MorphController drives the position over time (or from a slider) and commits
 * each evaluated state; the engine's parameter smoothing turns those steps
 * into continuous movement.
 *
 * Interpolation follows each parameter's spec (`ParamSpec.morph` and mapping):
 *   mapped, linear mapping    straight line in physical units (mix, pan, shape)
 *   mapped, log mapping       geometric: equal ratios per step (frequency, time, rate, ratio)
 *   mapped, decibel mapping   straight line in dB (gain, level), never in amplitude
 *   mapped, power mapping     straight line in the control's own (skewed) position
 *   stepped / enum / integer  switch at the start, midpoint or end (ParamSpec.morph)
 *   gated levels              see ModuleDescriptor.morphGates: the switch stays on
 *                             and the level fades from or to silence
 *
 * Different module sets, configs or connections ("structural" differences)
 * can't be interpolated. They switch once, at `switchAt` (the midpoint), and
 * the engine crossfades the two graphs (ARCHITECTURE §27). Before the switch
 * every state has the source structure; after it, the target structure. Both
 * are validated when the plan is made, so a morph never produces an invalid
 * graph. Modulation connections present on one side only fade their amount to
 * 0 before the switch, or up from 0 after it.
 */
import type { ModuleInstance, PatchGraph } from '../../types/graph.ts';
import type { ModConnection } from '../../types/modulation.ts';
import type { ModuleDescriptor } from '../../types/modules.ts';
import type { MorphCurve } from '../../types/patch.ts';
import type { ParamSpec } from '../../types/parameters.ts';
import type { DescriptorRegistry } from '../graph/registry.ts';
import { layoutFor } from '../graph/registry.ts';
import { validateAudioGraph } from '../graph/validate.ts';
import { validateModConnection } from '../modulation/graph.ts';
import { fromNormalized, sanitizeValue, toNormalized } from '../parameters/mapping.ts';

export interface MorphState {
  graph: PatchGraph;
  channels: number;
}

type LaneKind = 'mapped' | 'step-at-start' | 'step-at-midpoint' | 'step-at-end' | 'gate' | 'gated-level';

interface Lane {
  paramId: string;
  spec: ParamSpec;
  a: number;
  b: number;
  kind: LaneKind;
  /** Gate lanes: the value that lets sound through. */
  open?: number;
}

export interface MorphPlan {
  from: MorphState;
  to: MorphState;
  /** Modules, configs, connections or bus width differ: they switch once, at `switchAt`. */
  structural: boolean;
  switchAt: number;
  /** Per matched module (same ID and type on both sides): the parameters that differ. */
  lanes: Map<string, Lane[]>;
  /** Per-channel offsets that differ between the two sides (M6), interpolated linearly per channel. */
  channelOffsets: Map<string, { a: Record<string, number[]>; b: Record<string, number[]> }>;
  /** Modulation connections present on both sides (same ID, source and target). */
  sharedMods: Map<string, { a: ModConnection; b: ModConnection }>;
  /** Human-readable summary of what will happen (shown in the morph panel). */
  summary: { params: number; modulesIn: string[]; modulesOut: string[]; configChanges: string[]; modsIn: number; modsOut: number; channels: [number, number] | null };
}

export type PlanResult = { ok: true; plan: MorphPlan } | { ok: false; reason: string };

/** Position after the curve. */
export function shapePosition(curve: MorphCurve, t: number): number {
  const x = Math.max(0, Math.min(1, t));
  switch (curve) {
    case 'smooth':
      return x * x * (3 - 2 * x);
    case 'exponential': {
      const k = 4;
      return (Math.pow(2, k * x) - 1) / (Math.pow(2, k) - 1);
    }
    default:
      return x;
  }
}

/** One parameter at position t (0..1) between a and b, in the spec's own domain. */
export function interpolateParam(spec: ParamSpec, a: number, b: number, t: number, behavior: LaneKind = spec.morph as LaneKind): number {
  if (t <= 0) return a;
  if (t >= 1) return b;
  switch (behavior) {
    case 'step-at-start':
      return b;
    case 'step-at-midpoint':
      return t < 0.5 ? a : b;
    case 'step-at-end':
      return a;
    default: {
      if (spec.type === 'trigger') return a;
      const na = toNormalized(spec, a);
      const nb = toNormalized(spec, b);
      return sanitizeValue(spec, fromNormalized(spec, na + (nb - na) * t));
    }
  }
}

function structureSignature(s: MorphState): string {
  return JSON.stringify({
    c: s.channels,
    m: s.graph.modules.map((m) => [m.id, m.type, m.config, m.assets]),
    a: s.graph.audio,
    mod: s.graph.modulation.map((c) => [c.id, c.sourceId, c.target.moduleId, c.target.paramId]),
  });
}

function validate(state: MorphState, registry: DescriptorRegistry, label: string): string | null {
  for (const m of state.graph.modules) if (!registry.get(m.type)) return `${label} contains a module type this version doesn't have (${m.type})`;
  const v = validateAudioGraph(state.graph, registry);
  if (!v.ok) return `${label} isn't a valid graph: ${v.message}`;
  for (const c of state.graph.modulation) {
    const mv = validateModConnection({ ...state.graph, modulation: state.graph.modulation.filter((x) => x.id !== c.id) }, registry, c);
    if (!mv.ok) return `${label} has an invalid modulation connection: ${mv.message}`;
  }
  return null;
}

function moduleLanes(desc: ModuleDescriptor, a: ModuleInstance, b: ModuleInstance): Lane[] {
  const la = layoutFor(desc, a.config);
  const lb = layoutFor(desc, b.config);
  const sameConfig = JSON.stringify(a.config) === JSON.stringify(b.config);
  const lanes: Lane[] = [];
  const handled = new Set<string>();
  // Gates first: a switch that changes keeps sounding through the morph while its level fades.
  if (sameConfig && desc.morphGates) {
    for (const g of desc.morphGates(a.config)) {
      const gi = lb.indexOf[g.gate];
      const li = lb.indexOf[g.level];
      if (gi === undefined || li === undefined) continue;
      const open = g.open ?? 1;
      const ga = a.params[g.gate];
      const gb = b.params[g.gate];
      if (ga === undefined || gb === undefined || ga === gb) continue;
      const lspec = lb.specs[li]!;
      const la0 = a.params[g.level] ?? lspec.default;
      const lb0 = b.params[g.level] ?? lspec.default;
      lanes.push({ paramId: g.gate, spec: lb.specs[gi]!, a: ga, b: gb, kind: 'gate', open });
      lanes.push({ paramId: g.level, spec: lspec, a: ga === open ? la0 : lspec.min, b: gb === open ? lb0 : lspec.min, kind: 'gated-level' });
      handled.add(g.gate).add(g.level);
    }
  }
  for (const spec of lb.specs) {
    if (handled.has(spec.id) || spec.serialization !== 'value' || spec.type === 'trigger') continue;
    const ia = la.indexOf[spec.id];
    if (ia === undefined) continue;
    const va = a.params[spec.id];
    const vb = b.params[spec.id];
    if (va === undefined || vb === undefined || va === vb) continue;
    lanes.push({ paramId: spec.id, spec, a: va, b: vb, kind: spec.morph as LaneKind });
  }
  return lanes;
}

const modKey = (c: ModConnection) => `${c.id}|${c.sourceId}|${c.target.moduleId}|${c.target.paramId}`;

/**
 * Plan a morph between two states. Refused (with a reason) when either state
 * isn't a valid graph, so nothing invalid is ever sent to the engine.
 */
export function planMorph(from: MorphState, to: MorphState, registry: DescriptorRegistry, opts: { switchAt?: number } = {}): PlanResult {
  const err = validate(from, registry, 'The starting state') ?? validate(to, registry, 'The target state');
  if (err) return { ok: false, reason: err };
  const fromMods = new Map(from.graph.modules.map((m) => [m.id as string, m]));
  const toMods = new Map(to.graph.modules.map((m) => [m.id as string, m]));
  const lanes = new Map<string, Lane[]>();
  const channelOffsets = new Map<string, { a: Record<string, number[]>; b: Record<string, number[]> }>();
  const configChanges: string[] = [];
  let params = 0;
  for (const b of to.graph.modules) {
    const a = fromMods.get(b.id);
    if (!a || a.type !== b.type) continue;
    const desc = registry.get(b.type)!;
    const l = moduleLanes(desc, a, b);
    if (l.length) lanes.set(b.id, l);
    params += l.length;
    if (JSON.stringify(a.lanes ?? {}) !== JSON.stringify(b.lanes ?? {})) {
      channelOffsets.set(b.id, { a: a.lanes ?? {}, b: b.lanes ?? {} });
      params += new Set([...Object.keys(a.lanes ?? {}), ...Object.keys(b.lanes ?? {})]).size;
    }
    if (JSON.stringify(a.config) !== JSON.stringify(b.config)) configChanges.push(b.name);
  }
  const modulesIn = to.graph.modules.filter((m) => fromMods.get(m.id)?.type !== m.type).map((m) => m.name);
  const modulesOut = from.graph.modules.filter((m) => toMods.get(m.id)?.type !== m.type).map((m) => m.name);
  const fromC = new Map(from.graph.modulation.map((c) => [modKey(c), c]));
  const toC = new Map(to.graph.modulation.map((c) => [modKey(c), c]));
  const sharedMods = new Map<string, { a: ModConnection; b: ModConnection }>();
  for (const [k, b] of toC) {
    const a = fromC.get(k);
    if (a) sharedMods.set(b.id, { a, b });
  }
  const structural = structureSignature(from) !== structureSignature(to);
  const switchAt = Math.max(0.05, Math.min(0.95, opts.switchAt ?? 0.5));
  return {
    ok: true,
    plan: {
      from,
      to,
      structural,
      switchAt,
      lanes,
      channelOffsets,
      sharedMods,
      summary: {
        params,
        modulesIn,
        modulesOut,
        configChanges,
        modsIn: [...toC.keys()].filter((k) => !fromC.has(k)).length,
        modsOut: [...fromC.keys()].filter((k) => !toC.has(k)).length,
        channels: from.channels !== to.channels ? [from.channels, to.channels] : null,
      },
    },
  };
}

function laneValue(l: Lane, t: number): number {
  switch (l.kind) {
    case 'gate':
      return t <= 0 ? l.a : t >= 1 ? l.b : l.open!;
    case 'gated-level':
      return interpolateParam(l.spec, l.a, l.b, t, 'mapped');
    default:
      return interpolateParam(l.spec, l.a, l.b, t, l.kind);
  }
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function mixConnection(a: ModConnection, b: ModConnection, t: number, phase: 'from' | 'to'): ModConnection {
  const base = phase === 'from' ? a : b;
  const range = (x: number | null, y: number | null) => (x !== null && y !== null ? lerp(x, y, t) : phase === 'from' ? x : y);
  return {
    ...base,
    amount: lerp(a.amount, b.amount, t),
    offset: lerp(a.offset, b.offset, t),
    smoothingMs: lerp(a.smoothingMs, b.smoothingMs, t),
    rateScale: a.rateScale > 0 && b.rateScale > 0 ? a.rateScale * Math.pow(b.rateScale / a.rateScale, t) : base.rateScale,
    phase: lerp(a.phase, b.phase, t),
    rangeMin: range(a.rangeMin, b.rangeMin),
    rangeMax: range(a.rangeMax, b.rangeMax),
  };
}

/**
 * The state at position p (0..1, already shaped by the curve). p = 0 and
 * p = 1 return the plan's own states unchanged. Modules and connections that
 * don't change keep their object identity, so the UI and the engine sync only
 * see what actually moves.
 */
export function evaluateMorph(plan: MorphPlan, p: number): MorphState & { phase: 'from' | 'to' } {
  if (!(p > 0)) return { ...plan.from, phase: 'from' };
  if (p >= 1) return { ...plan.to, phase: 'to' };
  const phase: 'from' | 'to' = plan.structural && p < plan.switchAt ? 'from' : !plan.structural && p < 0.5 ? 'from' : 'to';
  const base = phase === 'from' ? plan.from : plan.to;
  const modules = base.graph.modules.map((m) => {
    const lanes = plan.lanes.get(m.id);
    const ch = plan.channelOffsets.get(m.id);
    if (!lanes && !ch) return m;
    let out = m;
    if (lanes) {
      const params = { ...m.params };
      for (const l of lanes) if (l.paramId in params) params[l.paramId] = laneValue(l, p);
      out = { ...out, params };
    }
    if (ch) {
      const mixed: Record<string, number[]> = {};
      for (const k of new Set([...Object.keys(ch.a), ...Object.keys(ch.b)])) {
        const a = ch.a[k] ?? [];
        const b = ch.b[k] ?? [];
        const n = Math.max(a.length, b.length);
        mixed[k] = Array.from({ length: n }, (_, i) => (a[i] ?? 0) + ((b[i] ?? 0) - (a[i] ?? 0)) * p);
      }
      out = { ...out, lanes: mixed };
    }
    return out;
  });
  const sw = plan.structural ? plan.switchAt : 0.5;
  const modulation = base.graph.modulation.map((c) => {
    const shared = plan.sharedMods.get(c.id);
    if (shared && modKey(shared.a) === modKey(c)) return shared.a === shared.b ? c : mixConnection(shared.a, shared.b, p, phase);
    // One side only: fade out before the switch, or in after it.
    const k = phase === 'from' ? 1 - p / sw : (p - sw) / (1 - sw);
    return { ...c, amount: c.amount * Math.max(0, Math.min(1, k)) };
  });
  return { graph: { ...base.graph, modules, modulation }, channels: base.channels, phase };
}
