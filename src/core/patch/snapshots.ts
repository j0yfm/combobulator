/**
 * Snapshots (Governing Spec §12; Module Reference §14). Pure functions over
 * PatchDocument, like the commands: inputs are never mutated, results are
 * valid, and failures throw CommandError with a message for the UI.
 *
 * Module snapshot  config, parameters, kernel state, audio-file bindings and
 *                  the modulation connections that target the module.
 * Patch snapshot   a full copy of the graph (modules, parameters, audio and
 *                  modulation connections) plus the bus width. Module-level
 *                  snapshot lists are not copied into it (no nesting), and
 *                  recalling a patch snapshot keeps each module's own list.
 */
import type { JsonObject, JsonValue, ModuleId, SnapshotId } from '../../types/common.ts';
import type { ModuleSnapshot, ModuleInstance, PatchGraph } from '../../types/graph.ts';
import type { ModConnection } from '../../types/modulation.ts';
import type { PatchDocument, PatchSnapshot } from '../../types/patch.ts';
import type { DescriptorRegistry } from '../graph/registry.ts';
import { layoutFor } from '../graph/registry.ts';
import { newId, updateModule } from '../graph/ops.ts';
import { validateAudioGraph } from '../graph/validate.ts';
import { validateModConnection } from '../modulation/graph.ts';
import { sanitizeModConnection } from '../modulation/connection.ts';
import { sanitizeValue } from '../parameters/mapping.ts';
import { CommandError, moduleById } from './commands.ts';
export { referencedAssetIds } from './assetRefs.ts';

export const MODULE_SNAPSHOT_FORMAT = 'atelier-field/module-snapshot';
export const MODULE_SNAPSHOT_FILE_VERSION = 1;
const MAX_NAME = 60;

const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));
const isObj = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const cleanName = (name: string, fallback: string) => name.trim().slice(0, MAX_NAME) || fallback;

function nextName(existing: readonly { name: string }[], base: string): string {
  const names = new Set(existing.map((s) => s.name));
  for (let i = 1; ; i++) if (!names.has(`${base} ${i}`)) return `${base} ${i}`;
}

function copyName(existing: readonly { name: string }[], name: string): string {
  const names = new Set(existing.map((s) => s.name));
  if (!names.has(`${name} copy`)) return `${name} copy`;
  for (let i = 2; ; i++) if (!names.has(`${name} copy ${i}`)) return `${name} copy ${i}`;
}

const touch = (doc: PatchDocument, patch: Partial<PatchDocument>): PatchDocument => ({ ...doc, ...patch, modifiedAt: Date.now() });

/* ================================ Module snapshots ================================ */

export function captureModuleSnapshot(doc: PatchDocument, moduleId: ModuleId, name?: string): { doc: PatchDocument; id: SnapshotId } {
  const m = moduleById(doc, moduleId);
  if (!m) throw new CommandError(`Unknown module ${moduleId}`, 'unknown-module');
  const id = newId('snap') as SnapshotId;
  const snap: ModuleSnapshot = {
    id,
    name: cleanName(name ?? '', nextName(m.snapshots, 'Snapshot')),
    createdAt: Date.now(),
    moduleType: m.type,
    moduleVersion: m.version,
    config: clone(m.config),
    params: { ...m.params },
    state: clone(m.state),
    modulation: clone(doc.graph.modulation.filter((c) => c.target.moduleId === moduleId)),
    assets: clone(m.assets),
    ...(m.lanes ? { lanes: clone(m.lanes) } : {}),
  };
  return { doc: touch(doc, { graph: updateModule(doc.graph, moduleId, (x) => ({ ...x, snapshots: [...x.snapshots, snap] })) }), id };
}

function findModuleSnapshot(doc: PatchDocument, moduleId: ModuleId, snapId: SnapshotId): { m: ModuleInstance; snap: ModuleSnapshot } {
  const m = moduleById(doc, moduleId);
  if (!m) throw new CommandError(`Unknown module ${moduleId}`, 'unknown-module');
  const snap = m.snapshots.find((s) => s.id === snapId);
  if (!snap) throw new CommandError(`${m.name} has no snapshot ${snapId}`, 'unknown-snapshot');
  return { m, snap };
}

/**
 * The document with a module snapshot applied: config, parameters, state and
 * audio files, and the module's incoming modulation replaced by the
 * snapshot's. Snapshot connections that can't be restored (their modulator was
 * removed, or they would now form a cycle) are skipped and reported.
 */
export function applyModuleSnapshot(
  doc: PatchDocument,
  registry: DescriptorRegistry,
  moduleId: ModuleId,
  snapId: SnapshotId,
): { doc: PatchDocument; warnings: string[] } {
  const { m, snap } = findModuleSnapshot(doc, moduleId, snapId);
  const desc = registry.get(m.type);
  if (!desc) throw new CommandError(`Unknown module type ${m.type}`, 'unknown-module');
  if (snap.moduleType !== m.type) throw new CommandError(`"${snap.name}" was taken from a ${snap.moduleType} module and can't be recalled on ${m.name}`, 'incompatible');
  const warnings: string[] = [];
  const config = desc.sanitizeConfig(clone(snap.config));
  const layout = layoutFor(desc, config);
  const params: Record<string, number> = {};
  for (const spec of layout.specs) {
    if (spec.serialization !== 'value') continue;
    const v = snap.params[spec.id];
    params[spec.id] = v === undefined ? (m.params[spec.id] ?? spec.default) : sanitizeValue(spec, v);
  }
  const assets = snap.assets ? { ...m.assets, ...clone(snap.assets) } : m.assets;
  let graph: PatchGraph = updateModule(doc.graph, moduleId, (x) => {
    const { lanes: _old, ...rest } = x;
    return { ...rest, config, params, state: clone(snap.state), assets, ...(snap.lanes ? { lanes: clone(snap.lanes) } : {}) };
  });
  if (graph.modules.find((x) => x.id === moduleId)!.config !== m.config) {
    const v = validateAudioGraph(graph, registry);
    if (!v.ok) throw new CommandError(`Can't recall "${snap.name}": ${v.message}`, v.reason);
  }
  // Modulation: replace the module's incoming connections.
  const kept = graph.modulation.filter((c) => c.target.moduleId !== moduleId);
  const ids = new Set(kept.map((c) => c.id as string));
  const restored: ModConnection[] = [];
  for (const raw of snap.modulation) {
    const c = sanitizeModConnection(raw);
    if (ids.has(c.id)) continue;
    const v = validateModConnection({ ...graph, modulation: [...kept, ...restored] }, registry, c);
    if (!v.ok) {
      const src = graph.modules.find((x) => x.id === c.sourceId)?.name ?? 'a removed modulator';
      warnings.push(`Modulation from ${src} to ${c.target.paramId} wasn't restored: ${v.message}`);
      continue;
    }
    ids.add(c.id);
    restored.push(c);
  }
  graph = { ...graph, modulation: [...kept, ...restored] };
  return { doc: touch(doc, { graph }), warnings };
}

export function renameModuleSnapshot(doc: PatchDocument, moduleId: ModuleId, snapId: SnapshotId, name: string): PatchDocument {
  const { snap } = findModuleSnapshot(doc, moduleId, snapId);
  return touch(doc, { graph: updateModule(doc.graph, moduleId, (x) => ({ ...x, snapshots: x.snapshots.map((s) => (s.id === snapId ? { ...s, name: cleanName(name, snap.name) } : s)) })) });
}

export function duplicateModuleSnapshot(doc: PatchDocument, moduleId: ModuleId, snapId: SnapshotId): { doc: PatchDocument; id: SnapshotId } {
  const { m, snap } = findModuleSnapshot(doc, moduleId, snapId);
  const id = newId('snap') as SnapshotId;
  const copy: ModuleSnapshot = { ...clone(snap), id, name: copyName(m.snapshots, snap.name), createdAt: Date.now() };
  const i = m.snapshots.indexOf(snap);
  return {
    doc: touch(doc, { graph: updateModule(doc.graph, moduleId, (x) => ({ ...x, snapshots: [...x.snapshots.slice(0, i + 1), copy, ...x.snapshots.slice(i + 1)] })) }),
    id,
  };
}

/** Overwrite a snapshot with the module's current state (keeps its name and ID). */
export function updateModuleSnapshot(doc: PatchDocument, moduleId: ModuleId, snapId: SnapshotId): PatchDocument {
  const { snap } = findModuleSnapshot(doc, moduleId, snapId);
  const fresh = captureModuleSnapshot(doc, moduleId, snap.name);
  const m = moduleById(fresh.doc, moduleId)!;
  const taken = m.snapshots.find((s) => s.id === fresh.id)!;
  return touch(doc, {
    graph: updateModule(doc.graph, moduleId, (x) => ({ ...x, snapshots: x.snapshots.map((s) => (s.id === snapId ? { ...taken, id: snapId, createdAt: snap.createdAt } : s)) })),
  });
}

export function deleteModuleSnapshot(doc: PatchDocument, moduleId: ModuleId, snapId: SnapshotId): PatchDocument {
  findModuleSnapshot(doc, moduleId, snapId);
  return touch(doc, { graph: updateModule(doc.graph, moduleId, (x) => ({ ...x, snapshots: x.snapshots.filter((s) => s.id !== snapId) })) });
}

/** A module snapshot as a small standalone JSON file (load it into any module of the same type). */
export function serializeModuleSnapshot(doc: PatchDocument, moduleId: ModuleId, snapId: SnapshotId): string {
  const { m, snap } = findModuleSnapshot(doc, moduleId, snapId);
  const assets = doc.assets.filter((a) => Object.values(snap.assets ?? {}).some((b) => b?.assetId === a.id));
  return JSON.stringify(
    { format: MODULE_SNAPSHOT_FORMAT, version: MODULE_SNAPSHOT_FILE_VERSION, moduleType: m.type, moduleName: m.name, snapshot: snap, assets },
    null,
    2,
  );
}

/**
 * Add a snapshot from a module-snapshot file to a module of the same type.
 * Its modulation connections are re-pointed at this module (they're restored,
 * where valid, when the snapshot is recalled).
 */
export function importModuleSnapshot(doc: PatchDocument, registry: DescriptorRegistry, moduleId: ModuleId, text: string): { doc: PatchDocument; id: SnapshotId } {
  const m = moduleById(doc, moduleId);
  const desc = m && registry.get(m.type);
  if (!m || !desc) throw new CommandError(`Unknown module ${moduleId}`, 'unknown-module');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new CommandError(`Not valid JSON: ${(e as Error).message}`, 'invalid-file');
  }
  if (!isObj(raw) || raw['format'] !== MODULE_SNAPSHOT_FORMAT || !isObj(raw['snapshot'])) throw new CommandError('Not a Combobulator module snapshot file', 'invalid-file');
  if (raw['moduleType'] !== m.type) throw new CommandError(`This snapshot is for a ${String(raw['moduleType'])} module, not ${desc.displayName}`, 'incompatible');
  const s = raw['snapshot'];
  const config = desc.sanitizeConfig(isObj(s['config']) ? s['config'] : desc.defaultConfig());
  const layout = layoutFor(desc, config);
  const params: Record<string, number> = {};
  const sp = isObj(s['params']) ? s['params'] : {};
  for (const spec of layout.specs) {
    if (spec.serialization !== 'value') continue;
    const v = sp[spec.id];
    params[spec.id] = typeof v === 'number' && Number.isFinite(v) ? sanitizeValue(spec, v) : spec.default;
  }
  const id = newId('snap') as SnapshotId;
  const snap: ModuleSnapshot = {
    id,
    name: cleanName(typeof s['name'] === 'string' ? s['name'] : '', nextName(m.snapshots, 'Imported')),
    createdAt: Date.now(),
    moduleType: m.type,
    moduleVersion: desc.version,
    config,
    params,
    state: (s['state'] ?? null) as JsonValue,
    modulation: (Array.isArray(s['modulation']) ? s['modulation'] : [])
      .map(sanitizeModConnection)
      .filter((c) => !!c.id && !!c.sourceId)
      .map((c) => ({ ...c, target: { ...c.target, moduleId } })),
  };
  // Audio files: keep the bindings only when this patch already knows the file.
  if (isObj(s['assets'])) {
    const known = new Set(doc.assets.map((a) => a.id as string));
    const b = s['assets'] as unknown as NonNullable<ModuleSnapshot['assets']>;
    snap.assets = Object.fromEntries(Object.entries(b).filter(([, v]) => v && known.has(v.assetId)));
  }
  return { doc: touch(doc, { graph: updateModule(doc.graph, moduleId, (x) => ({ ...x, snapshots: [...x.snapshots, snap] })) }), id };
}

/* ================================ Patch snapshots ================================ */

/** A graph copy without module-level snapshot lists (patch snapshots don't nest them). */
function snapshotGraph(graph: PatchGraph): PatchGraph {
  return clone({ ...graph, modules: graph.modules.map((m) => ({ ...m, snapshots: [] })) });
}

export function capturePatchSnapshot(doc: PatchDocument, name?: string): { doc: PatchDocument; id: SnapshotId } {
  const id = newId('psnap') as SnapshotId;
  const snap: PatchSnapshot = {
    id,
    name: cleanName(name ?? '', nextName(doc.snapshots, 'State')),
    createdAt: Date.now(),
    channels: doc.audio.channels,
    graph: snapshotGraph(doc.graph),
  };
  return { doc: touch(doc, { snapshots: [...doc.snapshots, snap] }), id };
}

export function findPatchSnapshot(doc: PatchDocument, snapId: SnapshotId): PatchSnapshot {
  const s = doc.snapshots.find((x) => x.id === snapId);
  if (!s) throw new CommandError(`Unknown snapshot ${snapId}`, 'unknown-snapshot');
  return s;
}

/**
 * The graph a patch snapshot describes, ready to use in this document: each
 * module keeps its current snapshot list and collapse state (UI-only), and the
 * graph is validated.
 */
export function patchSnapshotGraph(doc: PatchDocument, registry: DescriptorRegistry, snap: PatchSnapshot): PatchGraph {
  const current = new Map(doc.graph.modules.map((m) => [m.id as string, m]));
  const graph: PatchGraph = {
    ...clone(snap.graph),
    modules: clone(snap.graph.modules).map((m) => {
      const c = current.get(m.id);
      return { ...m, snapshots: c && c.type === m.type ? c.snapshots : [], collapsed: c ? c.collapsed : m.collapsed };
    }),
  };
  for (const m of graph.modules) if (!registry.get(m.type)) throw new CommandError(`"${snap.name}" contains a module type this version doesn't have (${m.type})`, 'unknown-module');
  const v = validateAudioGraph(graph, registry);
  if (!v.ok) throw new CommandError(`"${snap.name}" can't be used: ${v.message}`, v.reason);
  for (const c of graph.modulation) {
    const mv = validateModConnection({ ...graph, modulation: graph.modulation.filter((x) => x.id !== c.id) }, registry, c);
    if (!mv.ok) throw new CommandError(`"${snap.name}" can't be used: ${mv.message}`, mv.reason);
  }
  return graph;
}

export function recallPatchSnapshot(doc: PatchDocument, registry: DescriptorRegistry, snapId: SnapshotId): PatchDocument {
  const snap = findPatchSnapshot(doc, snapId);
  const graph = patchSnapshotGraph(doc, registry, snap);
  return touch(doc, { graph, audio: { ...doc.audio, channels: snap.channels } });
}

export function renamePatchSnapshot(doc: PatchDocument, snapId: SnapshotId, name: string): PatchDocument {
  const snap = findPatchSnapshot(doc, snapId);
  return touch(doc, { snapshots: doc.snapshots.map((s) => (s.id === snapId ? { ...s, name: cleanName(name, snap.name) } : s)) });
}

export function duplicatePatchSnapshot(doc: PatchDocument, snapId: SnapshotId): { doc: PatchDocument; id: SnapshotId } {
  const snap = findPatchSnapshot(doc, snapId);
  const id = newId('psnap') as SnapshotId;
  const i = doc.snapshots.indexOf(snap);
  const copy: PatchSnapshot = { ...clone(snap), id, name: copyName(doc.snapshots, snap.name), createdAt: Date.now() };
  return { doc: touch(doc, { snapshots: [...doc.snapshots.slice(0, i + 1), copy, ...doc.snapshots.slice(i + 1)] }), id };
}

/** Overwrite a patch snapshot with the current state (keeps name, ID and position). */
export function updatePatchSnapshot(doc: PatchDocument, snapId: SnapshotId): PatchDocument {
  findPatchSnapshot(doc, snapId);
  return touch(doc, { snapshots: doc.snapshots.map((s) => (s.id === snapId ? { ...s, channels: doc.audio.channels, graph: snapshotGraph(doc.graph) } : s)) });
}

export function deletePatchSnapshot(doc: PatchDocument, snapId: SnapshotId): PatchDocument {
  findPatchSnapshot(doc, snapId);
  return touch(doc, { snapshots: doc.snapshots.filter((s) => s.id !== snapId) });
}

export function movePatchSnapshot(doc: PatchDocument, snapId: SnapshotId, toIndex: number): PatchDocument {
  const snap = findPatchSnapshot(doc, snapId);
  const rest = doc.snapshots.filter((s) => s !== snap);
  const i = Math.max(0, Math.min(rest.length, toIndex));
  return touch(doc, { snapshots: [...rest.slice(0, i), snap, ...rest.slice(i)] });
}

/** A patch snapshot exported as a patch of its own (same format as any patch file). */
export function patchSnapshotAsPatch(doc: PatchDocument, snapId: SnapshotId, newPatchId: string): PatchDocument {
  const snap = findPatchSnapshot(doc, snapId);
  const used = new Set<string>();
  for (const m of snap.graph.modules) for (const b of Object.values(m.assets)) if (b) used.add(b.assetId);
  const now = Date.now();
  return {
    ...doc,
    id: newPatchId as PatchDocument['id'],
    name: `${doc.name} – ${snap.name}`.slice(0, 80),
    createdAt: now,
    modifiedAt: now,
    audio: { ...doc.audio, channels: snap.channels },
    graph: clone(snap.graph),
    snapshots: [],
    assets: doc.assets.filter((a) => used.has(a.id)),
    meta: { ...doc.meta, revision: 0 },
  };
}

