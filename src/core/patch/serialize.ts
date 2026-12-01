/**
 * Patch serialisation and restoration (Governing Spec §13).
 *
 *  - JSON, human-readable, versioned (`format`, `schemaVersion`).
 *  - Restoring never silently discards data:
 *      unknown top-level fields      → kept in `extra`
 *      unknown module types          → moved to `extra.unsupportedModules` (with their
 *                                      connections) and reported as a warning
 *      parameters a module no longer has → kept in `module.extra.unknownParams`
 *      out-of-range values           → sanitised, with a warning
 *      older module versions         → descriptor.migrate()
 *      newer schema versions         → loaded best-effort, with a warning
 *  - Invalid graphs (for example cycles) fall back to removing the offending
 *    connections, with a warning, rather than refusing the whole patch.
 */
import type { ModConnection } from '../../types/modulation.ts';
import { sanitizeModConnection } from '../modulation/connection.ts';
import { validateModConnection } from '../modulation/graph.ts';
import type { AudioConnectionId, JsonObject, JsonValue, ModuleId } from '../../types/common.ts';
import type { AudioConnection, AudioEndpoint, ModuleInstance, ModuleSnapshot, PatchGraph } from '../../types/graph.ts';
import type { ModuleDescriptor } from '../../types/modules.ts';
import type { AssetRef, PatchDocument, PatchSnapshot, RandomSettings } from '../../types/patch.ts';
import { PATCH_FORMAT, PATCH_SCHEMA_VERSION } from '../../types/patch.ts';
import type { DescriptorRegistry } from '../graph/registry.ts';
import { layoutFor } from '../graph/registry.ts';
import { hashSeed } from '../graph/ops.ts';
import { validateAudioGraph } from '../graph/validate.ts';
import { sanitizeValue } from '../parameters/mapping.ts';
import { emptyPatch } from './document.ts';
import { DEFAULT_MAP } from '../channels/map.ts';
import type { ChannelMapSpec } from '../../types/channels.ts';

export class PatchParseError extends Error {}

export interface ParseResult {
  doc: PatchDocument;
  warnings: string[];
}

/** Schema migrations: migrations[n] upgrades a raw document from version n to n + 1. */
const migrations: Record<number, (raw: JsonObject) => JsonObject> = {
  // 0 → 1: pre-release documents had no settings.autoRoute.
  0: (raw) => ({ ...raw, schemaVersion: 1, settings: { morphDurationMs: 2000, autoRoute: true, ...((raw['settings'] as JsonObject) ?? {}) } }),
  // 1 → 2 (M5): metadata, randomisation constraints and seeds, morph curve and mode.
  1: (raw) => {
    const random = isObj(raw['random']) ? raw['random'] : {};
    const settings = isObj(raw['settings']) ? raw['settings'] : {};
    return {
      ...raw,
      schemaVersion: 2,
      meta: { description: '', tags: [], revision: 0, ...(isObj(raw['meta']) ? raw['meta'] : {}) },
      random: { lastSeed: null, intensity: 0.5, locked: {}, skipModules: [], modulation: { vary: true, add: 0 }, ...random },
      settings: { morphCurve: 'smooth', morphMode: 'once', ...settings },
    };
  },
  // 2 → 3 (M6): hardware output count and channel labels; per-module channel offsets are optional.
  2: (raw) => {
    const audio = isObj(raw['audio']) ? raw['audio'] : {};
    return { ...raw, schemaVersion: 3, audio: { outputs: null, labels: [], ...audio } };
  },
};

/** Schema versions this build can upgrade from (for tests and diagnostics). */
export const MIGRATABLE_FROM = Object.keys(migrations).map(Number);

export function serializePatch(doc: PatchDocument): string {
  return JSON.stringify(doc, null, 2);
}

const KNOWN_TOP = new Set(['format', 'schemaVersion', 'id', 'name', 'createdAt', 'modifiedAt', 'appVersion', 'audio', 'graph', 'snapshots', 'meta', 'random', 'assets', 'settings', 'extra']);

const isObj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const oneOf = <T extends string>(v: unknown, options: readonly T[], d: T): T => (options.includes(v as T) ? (v as T) : d);

/** Longest morph the format accepts (10 minutes). */
export const MORPH_MAX_MS = 600_000;

function parseMeta(raw: unknown): PatchDocument['meta'] {
  const m = isObj(raw) ? raw : {};
  return {
    description: typeof m['description'] === 'string' ? m['description'] : '',
    tags: Array.isArray(m['tags']) ? m['tags'].filter((t): t is string => typeof t === 'string').map((t) => t.trim()).filter(Boolean) : [],
    revision: Math.max(0, Math.round(num(m['revision'], 0))),
  };
}

function parseRandom(r: JsonObject, fallbackSeed: number): RandomSettings {
  const locked: Record<string, string[]> = {};
  if (isObj(r['locked'])) for (const [k, v] of Object.entries(r['locked'])) if (Array.isArray(v)) locked[k] = v.filter((x): x is string => typeof x === 'string');
  const mod = isObj(r['modulation']) ? r['modulation'] : {};
  return {
    masterSeed: num(r['masterSeed'], fallbackSeed) >>> 0,
    reproducible: r['reproducible'] !== false,
    lastSeed: typeof r['lastSeed'] === 'number' && Number.isFinite(r['lastSeed']) ? r['lastSeed'] >>> 0 : null,
    intensity: Math.max(0, Math.min(1, num(r['intensity'], 0.5))),
    locked,
    skipModules: Array.isArray(r['skipModules']) ? r['skipModules'].filter((x): x is string => typeof x === 'string') : [],
    modulation: { vary: mod['vary'] !== false, add: Math.max(0, Math.min(1, num(mod['add'], 0))) },
  };
}

function parseAssets(raw: unknown, warnings: string[]): AssetRef[] {
  const out: AssetRef[] = [];
  const seen = new Set<string>();
  for (const a of Array.isArray(raw) ? raw : []) {
    if (!isObj(a) || typeof a['id'] !== 'string' || seen.has(a['id'])) {
      warnings.push('Skipped a malformed audio-file reference.');
      continue;
    }
    seen.add(a['id']);
    out.push({
      id: a['id'] as AssetRef['id'],
      fileName: str(a['fileName'], 'unknown'),
      mimeType: str(a['mimeType'], 'application/octet-stream'),
      byteSize: num(a['byteSize'], 0),
      sampleRate: num(a['sampleRate'], 48000),
      channels: num(a['channels'], 1),
      frames: num(a['frames'], 0),
      durationSec: num(a['durationSec'], 0),
    });
  }
  return out;
}

/**
 * Patch snapshots are validated like the main graph: unknown modules and
 * invalid connections are set aside in the snapshot's `extra`, with a warning.
 */
function parseSnapshots(raw: unknown, registry: DescriptorRegistry, warnings: string[]): PatchSnapshot[] {
  const out: PatchSnapshot[] = [];
  const seen = new Set<string>();
  for (const s of Array.isArray(raw) ? raw : []) {
    if (!isObj(s) || typeof s['id'] !== 'string' || seen.has(s['id']) || !isObj(s['graph'])) {
      warnings.push('Skipped a malformed patch snapshot.');
      continue;
    }
    seen.add(s['id']);
    const name = str(s['name'], 'Snapshot');
    const w: string[] = [];
    const { graph, unsupported } = restoreGraph(s['graph'], registry, w);
    warnings.push(...w.map((x) => `Snapshot "${name}": ${x}`));
    const snap: PatchSnapshot = {
      id: s['id'] as PatchSnapshot['id'],
      name,
      createdAt: num(s['createdAt'], 0),
      channels: Math.max(1, Math.min(32, Math.round(num(s['channels'], 2)))),
      graph,
    };
    const extra: JsonObject = isObj(s['extra']) ? { ...s['extra'] } : {};
    if (unsupported.modules.length) extra['unsupportedModules'] = unsupported.modules;
    if (unsupported.connections.length) extra['unsupportedConnections'] = unsupported.connections;
    if (Object.keys(extra).length) snap.extra = extra;
    out.push(snap);
  }
  return out;
}

/**
 * Module snapshots: parameters are sanitised against the snapshot's own config
 * (unknown ones are kept in `extra.unknownParams`); snapshots of another
 * module type are set aside in the module's `extra.unsupportedSnapshots`.
 */
function parseModuleSnapshots(raw: unknown, desc: ModuleDescriptor, moduleName: string, warnings: string[], setAside: JsonValue[]): ModuleSnapshot[] {
  const out: ModuleSnapshot[] = [];
  const seen = new Set<string>();
  for (const s of Array.isArray(raw) ? raw : []) {
    if (!isObj(s) || typeof s['id'] !== 'string' || seen.has(s['id']) || (s['moduleType'] !== undefined && s['moduleType'] !== desc.type)) {
      warnings.push(`${moduleName}: set aside a snapshot that doesn't belong to this module type.`);
      setAside.push(s);
      continue;
    }
    seen.add(s['id']);
    let config: JsonObject = isObj(s['config']) ? s['config'] : desc.defaultConfig();
    let params: Record<string, number> = {};
    if (isObj(s['params'])) for (const [k, v] of Object.entries(s['params'])) if (typeof v === 'number' && Number.isFinite(v)) params[k] = v;
    let state: JsonValue | null = s['state'] ?? null;
    const version = num(s['moduleVersion'], desc.version);
    if (version < desc.version && desc.migrate) ({ config, params, state } = desc.migrate(version, { config, params, state }));
    config = desc.sanitizeConfig(config);
    const layout = layoutFor(desc, config);
    const values: Record<string, number> = {};
    const unknownParams: JsonObject = {};
    for (const [k, v] of Object.entries(params)) {
      const i = layout.indexOf[k];
      const spec = i === undefined ? undefined : layout.specs[i];
      if (!spec) unknownParams[k] = v;
      else if (spec.serialization === 'value') values[k] = sanitizeValue(spec, v);
    }
    for (const sp of layout.specs) if (sp.serialization === 'value' && values[sp.id] === undefined) values[sp.id] = sp.default;
    const snap: ModuleSnapshot = {
      id: s['id'] as ModuleSnapshot['id'],
      name: str(s['name'], 'Snapshot'),
      createdAt: num(s['createdAt'], 0),
      moduleType: desc.type,
      moduleVersion: desc.version,
      config,
      params: values,
      state,
      modulation: (Array.isArray(s['modulation']) ? s['modulation'] : []).map(sanitizeModConnection).filter((c) => !!c.id && !!c.sourceId),
    };
    if (isObj(s['assets'])) snap.assets = s['assets'] as unknown as NonNullable<ModuleSnapshot['assets']>;
    const ex: JsonObject = isObj(s['extra']) ? { ...s['extra'] } : {};
    const unknownLanes: JsonObject = {};
    const snapLanes = parseLanes(s['lanes'], desc, layout, unknownLanes);
    if (snapLanes) snap.lanes = snapLanes;
    if (Object.keys(unknownLanes).length) ex['unknownLanes'] = unknownLanes;
    if (Object.keys(unknownParams).length) ex['unknownParams'] = unknownParams;
    if (Object.keys(ex).length) snap.extra = ex;
    out.push(snap);
  }
  return out;
}
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const str = (v: unknown, d: string) => (typeof v === 'string' ? v : d);

export function parsePatch(input: string | unknown, registry: DescriptorRegistry): ParseResult {
  let raw: unknown = input;
  if (typeof input === 'string') {
    try {
      raw = JSON.parse(input);
    } catch (e) {
      throw new PatchParseError(`Not valid JSON: ${(e as Error).message}`);
    }
  }
  if (!isObj(raw)) throw new PatchParseError('A patch file must contain a JSON object');
  if (raw['format'] !== PATCH_FORMAT) throw new PatchParseError(`Not a Combobulator patch (format is "${String(raw['format'])}")`);
  const warnings: string[] = [];

  let version = num(raw['schemaVersion'], 0);
  let obj: JsonObject = raw;
  if (version > PATCH_SCHEMA_VERSION) {
    warnings.push(`This patch was saved by a newer version (schema ${version}). Loaded what this version understands; unknown data is preserved.`);
  }
  while (version < PATCH_SCHEMA_VERSION) {
    const m = migrations[version];
    if (!m) throw new PatchParseError(`No migration from schema version ${version}`);
    obj = m(obj);
    version++;
  }

  const base = emptyPatch();
  const extra: JsonObject = isObj(obj['extra']) ? { ...obj['extra'] } : {};
  for (const [k, v] of Object.entries(obj)) if (!KNOWN_TOP.has(k)) extra[k] = v;

  const audioRaw = isObj(obj['audio']) ? obj['audio'] : {};
  const settingsRaw = isObj(obj['settings']) ? obj['settings'] : {};
  const randomRaw = isObj(obj['random']) ? obj['random'] : {};

  const graphRaw = isObj(obj['graph']) ? obj['graph'] : {};
  const { graph, unsupported } = restoreGraph(graphRaw, registry, warnings);
  if (unsupported.modules.length) {
    extra['unsupportedModules'] = [...(Array.isArray(extra['unsupportedModules']) ? extra['unsupportedModules'] : []), ...unsupported.modules];
    extra['unsupportedConnections'] = [...(Array.isArray(extra['unsupportedConnections']) ? extra['unsupportedConnections'] : []), ...unsupported.connections];
  }

  const doc: PatchDocument = {
    format: PATCH_FORMAT,
    schemaVersion: PATCH_SCHEMA_VERSION,
    id: str(obj['id'], base.id) as PatchDocument['id'],
    name: str(obj['name'], 'Untitled'),
    createdAt: num(obj['createdAt'], base.createdAt),
    modifiedAt: num(obj['modifiedAt'], base.modifiedAt),
    appVersion: str(obj['appVersion'], 'unknown'),
    audio: {
      channels: Math.max(1, Math.min(32, Math.round(num(audioRaw['channels'], 2)))),
      inputMap: sanitizeChannelMap(audioRaw['inputMap'], warnings, 'input'),
      outputMap: sanitizeChannelMap(audioRaw['outputMap'], warnings, 'output'),
      outputs: typeof audioRaw['outputs'] === 'number' && Number.isFinite(audioRaw['outputs']) ? Math.max(1, Math.min(32, Math.round(audioRaw['outputs']))) : null,
      labels: Array.isArray(audioRaw['labels']) ? (audioRaw['labels'] as unknown[]).slice(0, 32).map((l) => (typeof l === 'string' ? l.slice(0, 24) : '')) : [],
    },
    graph,
    snapshots: parseSnapshots(obj['snapshots'], registry, warnings),
    meta: parseMeta(obj['meta']),
    random: parseRandom(randomRaw, base.random.masterSeed),
    assets: parseAssets(obj['assets'], warnings),
    settings: {
      morphDurationMs: Math.max(0, Math.min(MORPH_MAX_MS, num(settingsRaw['morphDurationMs'], 4000))),
      morphCurve: oneOf(settingsRaw['morphCurve'], ['linear', 'smooth', 'exponential'] as const, 'smooth'),
      morphMode: oneOf(settingsRaw['morphMode'], ['once', 'pingpong', 'wander'] as const, 'once'),
      autoRoute: settingsRaw['autoRoute'] !== false,
    },
  };
  if (Object.keys(extra).length) doc.extra = extra;
  return { doc, warnings };
}

function restoreGraph(raw: JsonObject, registry: DescriptorRegistry, warnings: string[]): { graph: PatchGraph; unsupported: { modules: JsonValue[]; connections: JsonValue[] } } {
  const modules: ModuleInstance[] = [];
  const unsupportedModules: JsonValue[] = [];
  const unsupportedIds = new Set<string>();
  const seen = new Set<string>();

  for (const m of Array.isArray(raw['modules']) ? raw['modules'] : []) {
    if (!isObj(m) || typeof m['id'] !== 'string' || typeof m['type'] !== 'string') {
      warnings.push('Skipped a malformed module entry.');
      unsupportedModules.push(m);
      continue;
    }
    const id = m['id'];
    if (seen.has(id)) {
      warnings.push(`Duplicate module id "${id}"; the second copy was set aside.`);
      unsupportedModules.push(m);
      continue;
    }
    seen.add(id);
    const desc = registry.get(m['type']);
    if (!desc) {
      warnings.push(`Module type "${m['type']}" (${str(m['name'], id)}) is not available in this version. It was set aside and kept in the patch file.`);
      unsupportedModules.push(m);
      unsupportedIds.add(id);
      continue;
    }
    let config: JsonObject = isObj(m['config']) ? m['config'] : desc.defaultConfig();
    let params: Record<string, number> = {};
    if (isObj(m['params'])) for (const [k, v] of Object.entries(m['params'])) if (typeof v === 'number') params[k] = v;
    let state: JsonValue | null = m['state'] ?? null;
    const version = num(m['version'], desc.version);
    if (version < desc.version && desc.migrate) {
      ({ config, params, state } = desc.migrate(version, { config, params, state }));
    }
    config = desc.sanitizeConfig(config);
    const layout = layoutFor(desc, config);
    const values: Record<string, number> = {};
    const unknownParams: JsonObject = {};
    for (const [k, v] of Object.entries(params)) {
      const i = layout.indexOf[k];
      const spec = i === undefined ? undefined : layout.specs[i];
      if (!spec) {
        unknownParams[k] = v;
        continue;
      }
      const clean = sanitizeValue(spec, v);
      if (clean !== v) warnings.push(`${str(m['name'], id)}: ${spec.label} was out of range and was adjusted.`);
      if (spec.serialization === 'value') values[k] = clean;
    }
    for (const s of layout.specs) if (s.serialization === 'value' && values[s.id] === undefined) values[s.id] = s.default;
    const setAsideSnaps: JsonValue[] = [];

    const inst: ModuleInstance = {
      id: id as ModuleId,
      type: desc.type,
      version: desc.version,
      name: str(m['name'], desc.displayName),
      config,
      params: values,
      bypass: m['bypass'] === true,
      collapsed: m['collapsed'] === true,
      state,
      assets: isObj(m['assets']) ? (m['assets'] as unknown as ModuleInstance['assets']) : {},
      snapshots: parseModuleSnapshots(m['snapshots'], desc, str(m['name'], id), warnings, setAsideSnaps),
      seed: num(m['seed'], hashSeed(id)) >>> 0,
    };
    const unknownLanes: JsonObject = {};
    const lanes = parseLanes(m['lanes'], desc, layout, unknownLanes);
    if (lanes) inst.lanes = lanes;
    const ex: JsonObject = isObj(m['extra']) ? { ...m['extra'] } : {};
    if (Object.keys(unknownLanes).length) {
      ex['unknownLanes'] = unknownLanes;
      warnings.push(`${str(m['name'], id)}: per-channel values for parameters this version doesn't vary per channel were set aside.`);
    }
    if (Object.keys(unknownParams).length) ex['unknownParams'] = unknownParams;
    if (setAsideSnaps.length) ex['unsupportedSnapshots'] = [...(Array.isArray(ex['unsupportedSnapshots']) ? ex['unsupportedSnapshots'] : []), ...setAsideSnaps];
    if (Object.keys(ex).length) inst.extra = ex;
    modules.push(inst);
  }

  const ids = new Set(modules.map((m) => m.id as string));
  const audio: AudioConnection[] = [];
  const unsupportedConnections: JsonValue[] = [];
  const endpointOk = (e: unknown): e is AudioEndpoint =>
    isObj(e) && (e['kind'] === 'engine-input' || e['kind'] === 'engine-output' || (e['kind'] === 'module' && typeof e['moduleId'] === 'string' && typeof e['port'] === 'string'));
  for (const c of Array.isArray(raw['audio']) ? raw['audio'] : []) {
    if (!isObj(c) || typeof c['id'] !== 'string' || !endpointOk(c['from']) || !endpointOk(c['to'])) {
      unsupportedConnections.push(c);
      continue;
    }
    const from = c['from'] as unknown as AudioEndpoint;
    const to = c['to'] as unknown as AudioEndpoint;
    const refs = [from, to].filter((e): e is Extract<AudioEndpoint, { kind: 'module' }> => e.kind === 'module');
    if (refs.some((e) => !ids.has(e.moduleId))) {
      unsupportedConnections.push(c);
      continue;
    }
    audio.push({
      id: c['id'] as AudioConnectionId,
      from,
      to,
      gainDb: num(c['gainDb'], 0),
      channelMap: (isObj(c['channelMap']) ? c['channelMap'] : null) as AudioConnection['channelMap'],
      feedback: c['feedback'] === true,
    });
  }
  if (unsupportedConnections.length && !unsupportedIds.size) warnings.push(`${unsupportedConnections.length} malformed connection(s) were set aside.`);

  let graph: PatchGraph = { modules, audio, modulation: [] };
  // Repair: drop connections until the graph validates (cycles, bad ports, duplicates), keeping them in the file.
  for (let guard = 0; guard < 1000; guard++) {
    const v = validateAudioGraph(graph, registry);
    if (v.ok) break;
    const bad = findOffendingEdge(graph, registry);
    if (bad < 0) break;
    warnings.push(`Removed an invalid connection: ${v.message}`);
    unsupportedConnections.push(graph.audio[bad] as unknown as JsonValue);
    graph = { ...graph, audio: graph.audio.filter((_, i) => i !== bad) };
  }
  // Modulation: sanitise each connection, then add them one by one so invalid targets and
  // cycles are caught; invalid ones are set aside (kept in the file) with a warning naming the reason.
  const modulation: ModConnection[] = [];
  const seenIds = new Set<string>();
  for (const rc of Array.isArray(raw['modulation']) ? raw['modulation'] : []) {
    const c = sanitizeModConnection(rc);
    if (!c.id || !c.sourceId || !c.target.moduleId || !c.target.paramId || seenIds.has(c.id)) {
      warnings.push('Set aside a malformed modulation connection.');
      unsupportedConnections.push(rc as JsonValue);
      continue;
    }
    const v = validateModConnection({ ...graph, modulation }, registry, c);
    if (!v.ok) {
      warnings.push(`Set aside a modulation connection: ${v.message}`);
      unsupportedConnections.push(rc as JsonValue);
      continue;
    }
    seenIds.add(c.id);
    modulation.push(c);
  }
  graph = { ...graph, modulation };
  return { graph, unsupported: { modules: unsupportedModules, connections: unsupportedConnections } };
}

/** The last edge whose removal fixes (or reduces) the validation failure. */
function findOffendingEdge(graph: PatchGraph, registry: DescriptorRegistry): number {
  for (let i = graph.audio.length - 1; i >= 0; i--) {
    const without = { ...graph, audio: graph.audio.filter((_, j) => j !== i) };
    if (validateAudioGraph(without, registry).ok) return i;
  }
  return graph.audio.length - 1;
}

/** Channel maps: rules or a matrix; anything malformed falls back to the default rule, with a warning. */
function sanitizeChannelMap(raw: unknown, warnings: string[], which: string): ChannelMapSpec {
  if (raw === undefined || raw === null) return DEFAULT_MAP;
  if (isObj(raw) && raw['kind'] === 'auto') {
    return {
      kind: 'auto',
      expansion: oneOf(raw['expansion'], ['duplicate', 'distribute', 'direct'] as const, 'duplicate'),
      reduction: oneOf(raw['reduction'], ['fold', 'average', 'sum'] as const, 'fold'),
    };
  }
  if (isObj(raw) && raw['kind'] === 'matrix' && isObj(raw['matrix']) && Array.isArray(raw['matrix']['gains'])) {
    const mx = raw['matrix'];
    const rows = (mx['gains'] as unknown[]).slice(0, 32).map((r) => (Array.isArray(r) ? r.slice(0, 32).map((g) => (typeof g === 'number' && Number.isFinite(g) ? Math.max(-4, Math.min(4, g)) : 0)) : []));
    return {
      kind: 'matrix',
      matrix: {
        sourceChannels: Math.max(1, Math.min(32, Math.round(num(mx['sourceChannels'], rows[0]?.length ?? 1)))),
        destChannels: Math.max(1, Math.min(32, Math.round(num(mx['destChannels'], rows.length)))),
        gains: rows,
      },
    };
  }
  warnings.push(`The ${which} channel map was not understood and was reset to the default rule.`);
  return DEFAULT_MAP;
}

/** Per-channel offsets: only parameters the module varies per channel; values clamped to −1..1. */
function parseLanes(raw: unknown, desc: ModuleDescriptor, layout: { indexOf: Record<string, number> }, setAside: JsonObject): Record<string, number[]> | undefined {
  if (!isObj(raw)) return undefined;
  const out: Record<string, number[]> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!Array.isArray(v)) continue;
    if (layout.indexOf[k] === undefined || !desc.channelParams?.(k)) {
      setAside[k] = v;
      continue;
    }
    const arr = v.slice(0, 32).map((x) => (typeof x === 'number' && Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) : 0));
    if (arr.some((x) => x !== 0)) out[k] = arr;
  }
  return Object.keys(out).length ? out : undefined;
}
