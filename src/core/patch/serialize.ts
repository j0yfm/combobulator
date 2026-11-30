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
import type { AudioConnection, AudioEndpoint, ModuleInstance, PatchGraph } from '../../types/graph.ts';
import type { PatchDocument } from '../../types/patch.ts';
import { PATCH_FORMAT, PATCH_SCHEMA_VERSION } from '../../types/patch.ts';
import type { DescriptorRegistry } from '../graph/registry.ts';
import { layoutFor } from '../graph/registry.ts';
import { hashSeed } from '../graph/ops.ts';
import { validateAudioGraph } from '../graph/validate.ts';
import { sanitizeValue } from '../parameters/mapping.ts';
import { emptyPatch } from './document.ts';
import { DEFAULT_MAP } from '../channels/map.ts';

export class PatchParseError extends Error {}

export interface ParseResult {
  doc: PatchDocument;
  warnings: string[];
}

/** Schema migrations: migrations[n] upgrades a raw document from version n to n + 1. */
const migrations: Record<number, (raw: JsonObject) => JsonObject> = {
  // 0 → 1: pre-release documents had no settings.autoRoute.
  0: (raw) => ({ ...raw, schemaVersion: 1, settings: { morphDurationMs: 2000, autoRoute: true, ...((raw['settings'] as JsonObject) ?? {}) } }),
};

export function serializePatch(doc: PatchDocument): string {
  return JSON.stringify(doc, null, 2);
}

const KNOWN_TOP = new Set(['format', 'schemaVersion', 'id', 'name', 'createdAt', 'modifiedAt', 'appVersion', 'audio', 'graph', 'snapshots', 'random', 'assets', 'settings', 'extra']);

const isObj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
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
      inputMap: (isObj(audioRaw['inputMap']) ? audioRaw['inputMap'] : DEFAULT_MAP) as PatchDocument['audio']['inputMap'],
      outputMap: (isObj(audioRaw['outputMap']) ? audioRaw['outputMap'] : DEFAULT_MAP) as PatchDocument['audio']['outputMap'],
    },
    graph,
    snapshots: Array.isArray(obj['snapshots']) ? (obj['snapshots'] as unknown as PatchDocument['snapshots']) : [],
    random: { masterSeed: num(randomRaw['masterSeed'], base.random.masterSeed) >>> 0, reproducible: randomRaw['reproducible'] !== false },
    assets: Array.isArray(obj['assets']) ? (obj['assets'] as unknown as PatchDocument['assets']) : [],
    settings: { morphDurationMs: num(settingsRaw['morphDurationMs'], 2000), autoRoute: settingsRaw['autoRoute'] !== false },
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
      snapshots: Array.isArray(m['snapshots']) ? (m['snapshots'] as unknown as ModuleInstance['snapshots']) : [],
      seed: num(m['seed'], hashSeed(id)) >>> 0,
    };
    const ex: JsonObject = isObj(m['extra']) ? { ...m['extra'] } : {};
    if (Object.keys(unknownParams).length) ex['unknownParams'] = unknownParams;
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
