/**
 * Patch editing commands: pure functions PatchDocument → PatchDocument.
 * Every command returns a new document (inputs are never mutated) and leaves
 * the audio graph valid, or throws a CommandError with a message for the UI.
 * The PatchStore wraps them with undo/redo; EngineSync sends the result to
 * the engine.
 */
import type { AudioConnectionId, JsonObject, ModConnectionId, ModuleId } from '../../types/common.ts';
import type { ModTarget } from '../../types/modulation.ts';
import { createModConnection, modConnectionId, sanitizeModConnection, type ModSettingsPatch } from '../modulation/connection.ts';
import { validateModConnection } from '../modulation/graph.ts';
import type { AudioConnection, AudioEndpoint, ModuleInstance, PatchGraph } from '../../types/graph.ts';
import type { AssetRef, PatchDocument } from '../../types/patch.ts';
import { MAX_ENGINE_CHANNELS, type ChannelMapSpec } from '../../types/channels.ts';
import type { DescriptorRegistry } from '../graph/registry.ts';
import {
  CHAIN_PREFIX,
  autoChain,
  createModuleInstance,
  edgeId,
  endpointKey,
  hashSeed,
  isChainEdge,
  moveModule as moveInGraph,
  newId,
  removeModule as removeFromGraph,
  setModuleParam,
  updateModule,
} from '../graph/ops.ts';
import { validateAudioGraph } from '../graph/validate.ts';
import { referencedAssetIds } from './assetRefs.ts';

export class CommandError extends Error {
  readonly reason: string;
  constructor(message: string, reason = 'invalid') {
    super(message);
    this.reason = reason;
  }
}

function touch(doc: PatchDocument, graph: PatchGraph, extra: Partial<PatchDocument> = {}): PatchDocument {
  return { ...doc, ...extra, graph, modifiedAt: Date.now() };
}

/** Re-derive chain edges when auto-routing is on, then validate. */
function finalize(doc: PatchDocument, graph: PatchGraph, registry: DescriptorRegistry, extra: Partial<PatchDocument> = {}): PatchDocument {
  const autoRoute = (extra.settings ?? doc.settings).autoRoute;
  const g = autoRoute ? autoChain(graph, registry) : graph;
  const v = validateAudioGraph(g, registry);
  if (!v.ok) throw new CommandError(v.message, v.reason);
  return touch(doc, g, extra);
}

function uniqueName(graph: PatchGraph, base: string): string {
  const names = new Set(graph.modules.map((m) => m.name));
  for (let i = 1; ; i++) {
    const n = `${base} ${i}`;
    if (!names.has(n)) return n;
  }
}

function uniqueId(graph: PatchGraph, type: string): ModuleId {
  for (;;) {
    const id = newId(type) as ModuleId;
    if (!graph.modules.some((m) => m.id === id)) return id;
  }
}

export function moduleById(doc: PatchDocument, id: string): ModuleInstance | undefined {
  return doc.graph.modules.find((m) => m.id === id);
}

/* ---------------- modules ---------------- */

export function insertModule(
  doc: PatchDocument,
  registry: DescriptorRegistry,
  type: string,
  index = doc.graph.modules.length,
  opts: { config?: JsonObject; id?: string } = {},
): { doc: PatchDocument; id: ModuleId } {
  const desc = registry.get(type);
  if (!desc) throw new CommandError(`Unknown module type "${type}"`, 'unknown-module');
  const id = (opts.id as ModuleId | undefined) ?? uniqueId(doc.graph, type);
  const instOpts: Parameters<typeof createModuleInstance>[1] = {
    id,
    name: uniqueName(doc.graph, desc.displayName),
    seed: hashSeed(id, doc.random.masterSeed),
  };
  if (opts.config) instOpts.config = opts.config;
  const inst = createModuleInstance(desc, instOpts);
  const modules = doc.graph.modules.slice();
  modules.splice(Math.max(0, Math.min(index, modules.length)), 0, inst);
  return { doc: finalize(doc, { ...doc.graph, modules }, registry), id };
}

export function removeModule(doc: PatchDocument, registry: DescriptorRegistry, id: ModuleId): PatchDocument {
  if (!moduleById(doc, id)) throw new CommandError(`Unknown module ${id}`, 'unknown-module');
  return finalize(doc, removeFromGraph(doc.graph, id), registry);
}

/**
 * Duplicate a module right after the original (same type, config, parameters
 * and bypass state; new ID, seed and name). With auto-routing it joins the
 * chain at its new position. With manual routing its connections are copied,
 * so it sits in parallel with the original.
 */
export function duplicateModule(doc: PatchDocument, registry: DescriptorRegistry, id: ModuleId): { doc: PatchDocument; id: ModuleId } {
  const src = moduleById(doc, id);
  if (!src) throw new CommandError(`Unknown module ${id}`, 'unknown-module');
  const newIdValue = uniqueId(doc.graph, src.type);
  const copy: ModuleInstance = {
    ...structuredClone(src),
    id: newIdValue,
    name: uniqueName(doc.graph, src.name.replace(/ \d+$/, '')),
    seed: hashSeed(newIdValue, doc.random.masterSeed),
    snapshots: [],
  };
  const at = doc.graph.modules.findIndex((m) => m.id === id) + 1;
  const modules = doc.graph.modules.slice();
  modules.splice(at, 0, copy);
  let audio = doc.graph.audio;
  if (!doc.settings.autoRoute) {
    const swap = (e: AudioEndpoint): AudioEndpoint => (e.kind === 'module' && e.moduleId === id ? { ...e, moduleId: newIdValue } : e);
    const copies: AudioConnection[] = doc.graph.audio
      .filter((c) => (c.from.kind === 'module' && c.from.moduleId === id) || (c.to.kind === 'module' && c.to.moduleId === id))
      .map((c) => {
        const from = swap(c.from);
        const to = swap(c.to);
        return { ...c, id: edgeId(from, to), from, to };
      });
    audio = [...audio, ...copies];
  }
  return { doc: finalize(doc, { ...doc.graph, modules, audio }, registry), id: newIdValue };
}

export function moveModule(doc: PatchDocument, registry: DescriptorRegistry, id: ModuleId, toIndex: number): PatchDocument {
  if (!moduleById(doc, id)) throw new CommandError(`Unknown module ${id}`, 'unknown-module');
  return finalize(doc, moveInGraph(doc.graph, id, toIndex), registry);
}

export function setParam(doc: PatchDocument, registry: DescriptorRegistry, id: ModuleId, paramId: string, value: number): { doc: PatchDocument; value: number } {
  const r = setModuleParam(doc.graph, registry, id, paramId, value);
  return { doc: touch(doc, r.graph), value: r.value };
}

export function setBypass(doc: PatchDocument, id: ModuleId, bypass: boolean): PatchDocument {
  return touch(doc, updateModule(doc.graph, id, (m) => ({ ...m, bypass })));
}

export function setCollapsed(doc: PatchDocument, id: ModuleId, collapsed: boolean): PatchDocument {
  return touch(doc, updateModule(doc.graph, id, (m) => ({ ...m, collapsed })));
}

export function renameModule(doc: PatchDocument, id: ModuleId, name: string): PatchDocument {
  const clean = name.trim().slice(0, 40);
  if (!clean) throw new CommandError('A module needs a name', 'empty-name');
  return touch(doc, updateModule(doc.graph, id, (m) => ({ ...m, name: clean })));
}

/** Change a module's structural config (for example Gen's component count). Parameters keep their values where the IDs still exist. */
export function setModuleConfig(doc: PatchDocument, registry: DescriptorRegistry, id: ModuleId, patch: JsonObject): PatchDocument {
  const m = moduleById(doc, id);
  const desc = m && registry.get(m.type);
  if (!m || !desc) throw new CommandError(`Unknown module ${id}`, 'unknown-module');
  const config = desc.sanitizeConfig({ ...m.config, ...patch });
  const fresh = createModuleInstance(desc, { id: m.id, config, params: m.params });
  return finalize(doc, updateModule(doc.graph, id, (x) => ({ ...x, config, params: fresh.params })), registry);
}

/* ---------------- connections ---------------- */

/** Connect an output to an input. Throws a CommandError (duplicate, loop, bad port) with a user-facing message. */
export function connect(doc: PatchDocument, registry: DescriptorRegistry, from: AudioEndpoint, to: AudioEndpoint): PatchDocument {
  const key = `${endpointKey(from)}>${endpointKey(to)}`;
  if (doc.graph.audio.some((c) => `${endpointKey(c.from)}>${endpointKey(c.to)}` === key)) {
    throw new CommandError('These two ports are already connected', 'duplicate-connection');
  }
  if (from.kind === 'module' && to.kind === 'module' && from.moduleId === to.moduleId) {
    throw new CommandError('A module cannot feed its own input directly. That would be a loop.', 'cycle-without-feedback');
  }
  const conn: AudioConnection = { id: edgeId(from, to), from, to, gainDb: 0, channelMap: null, feedback: false };
  const graph = { ...doc.graph, audio: [...doc.graph.audio, conn] };
  const v = validateAudioGraph(graph, registry);
  if (!v.ok) throw new CommandError(v.message, v.reason);
  return touch(doc, graph);
}

/** Whether connect() would succeed. Used to highlight valid targets while dragging. */
export function canConnect(doc: PatchDocument, registry: DescriptorRegistry, from: AudioEndpoint, to: AudioEndpoint): { ok: true } | { ok: false; message: string } {
  try {
    connect(doc, registry, from, to);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

/**
 * Remove a connection. Removing an auto-routed connection switches the patch
 * to manual routing first, keeping every other connection as it is; otherwise
 * auto-routing would immediately recreate it.
 */
export function disconnect(doc: PatchDocument, registry: DescriptorRegistry, id: AudioConnectionId): { doc: PatchDocument; switchedToManual: boolean } {
  const edge = doc.graph.audio.find((c) => c.id === id);
  if (!edge) throw new CommandError('That connection no longer exists', 'unknown-connection');
  let base = doc;
  let switched = false;
  let targetId: string = id;
  if (isChainEdge(edge) && doc.settings.autoRoute) {
    base = setAutoRoute(doc, registry, false);
    targetId = id.slice(CHAIN_PREFIX.length);
    switched = true;
  }
  const graph = { ...base.graph, audio: base.graph.audio.filter((c) => c.id !== targetId) };
  return { doc: touch(base, graph), switchedToManual: switched };
}

/**
 * on   chain edges are derived from module order (manual edges kept)
 * off  existing chain edges become ordinary manual edges, so nothing changes audibly
 */
export function setAutoRoute(doc: PatchDocument, registry: DescriptorRegistry, on: boolean): PatchDocument {
  const settings = { ...doc.settings, autoRoute: on };
  if (on) return finalize(doc, doc.graph, registry, { settings });
  const audio = doc.graph.audio.map((c) => (isChainEdge(c) ? { ...c, id: c.id.slice(CHAIN_PREFIX.length) as AudioConnectionId } : c));
  return touch(doc, { ...doc.graph, audio }, { settings });
}

export function setChannels(doc: PatchDocument, channels: number): PatchDocument {
  const n = Math.max(1, Math.min(MAX_ENGINE_CHANNELS, Math.round(channels)));
  return { ...doc, audio: { ...doc.audio, channels: n }, modifiedAt: Date.now() };
}

/** Rename the patch. Not trimmed (the field is edited live); an empty name is allowed and shown as "Untitled" on export. */
export function renamePatch(doc: PatchDocument, name: string): PatchDocument {
  return { ...doc, name: name.slice(0, 80), modifiedAt: Date.now() };
}

/**
 * Bind an audio asset to a module's asset slot (or clear it with null). The
 * AssetRef is recorded in doc.assets (deduplicated by ID); refs no module uses
 * any more are dropped from the document (the stored file itself is kept in
 * IndexedDB, so undo can bring it back).
 */
export function setModuleAsset(doc: PatchDocument, registry: DescriptorRegistry, id: ModuleId, slot: string, ref: AssetRef | null): PatchDocument {
  const m = moduleById(doc, id);
  const desc = m && registry.get(m.type);
  if (!m || !desc) throw new CommandError(`Unknown module ${id}`, 'unknown-module');
  if (!desc.assetSlots.some((s) => s.id === slot)) throw new CommandError(`${desc.displayName} has no asset slot "${slot}"`, 'invalid-value');
  const graph = updateModule(doc.graph, id, (x) => ({ ...x, assets: { ...x.assets, [slot]: ref ? { assetId: ref.id, fileName: ref.fileName } : null } }));
  // Keep refs still used by a module, a module snapshot or a patch snapshot.
  const used = referencedAssetIds({ graph, snapshots: doc.snapshots });
  const assets = doc.assets.filter((a) => used.has(a.id) && a.id !== ref?.id);
  if (ref) assets.push(ref);
  return { ...doc, graph, assets, modifiedAt: Date.now() };
}

/* ---------------- Modulation (Milestone 3) ---------------- */

/**
 * Connect a modulator to a destination parameter. Validates source type,
 * destination eligibility, mapping and cycles; throws a CommandError with a
 * user-facing message otherwise. Several connections between the same pair
 * are allowed (each is an independent instance).
 */
export function addModulation(
  doc: PatchDocument,
  registry: DescriptorRegistry,
  sourceId: ModuleId,
  target: ModTarget,
  settings: ModSettingsPatch = {},
): { doc: PatchDocument; id: ModConnectionId } {
  const id = modConnectionId(sourceId, target, new Set(doc.graph.modulation.map((c) => c.id)));
  const c = createModConnection(id, sourceId, target, doc.random.masterSeed, settings);
  const v = validateModConnection(doc.graph, registry, c);
  if (!v.ok) throw new CommandError(v.message, v.reason);
  return { doc: touch(doc, { ...doc.graph, modulation: [...doc.graph.modulation, c] }), id };
}

export function removeModulation(doc: PatchDocument, id: ModConnectionId): PatchDocument {
  if (!doc.graph.modulation.some((c) => c.id === id)) throw new CommandError(`Unknown modulation connection ${id}`, 'unknown-connection');
  return touch(doc, { ...doc.graph, modulation: doc.graph.modulation.filter((c) => c.id !== id) });
}

/** Change a connection's settings (amount, polarity, mapping, range…). Values are sanitised. */
export function updateModulation(doc: PatchDocument, registry: DescriptorRegistry, id: ModConnectionId, patch: ModSettingsPatch): PatchDocument {
  const cur = doc.graph.modulation.find((c) => c.id === id);
  if (!cur) throw new CommandError(`Unknown modulation connection ${id}`, 'unknown-connection');
  const next = sanitizeModConnection({ ...cur, ...patch, id: cur.id, sourceId: cur.sourceId, target: cur.target, seed: cur.seed });
  if (next.mapping !== cur.mapping) {
    const v = validateModConnection(doc.graph, registry, next, { ignoreId: id });
    if (!v.ok) throw new CommandError(v.message, v.reason);
  }
  return touch(doc, { ...doc.graph, modulation: doc.graph.modulation.map((c) => (c.id === id ? next : c)) });
}

/* ------------------------------ M6: channels ------------------------------ */

/** Hardware outputs to use: a count (clamped later to the device) or null for automatic. */
export function setOutputs(doc: PatchDocument, outputs: number | null): PatchDocument {
  const v = outputs === null ? null : Math.max(1, Math.min(MAX_ENGINE_CHANNELS, Math.round(outputs)));
  return { ...doc, audio: { ...doc.audio, outputs: v }, modifiedAt: Date.now() };
}

/** Name one bus channel ("" clears it). */
export function setChannelLabel(doc: PatchDocument, channel: number, label: string): PatchDocument {
  if (channel < 0 || channel >= MAX_ENGINE_CHANNELS) return doc;
  const labels = [...doc.audio.labels];
  while (labels.length <= channel) labels.push('');
  labels[channel] = label.slice(0, 24);
  while (labels.length && !labels[labels.length - 1]) labels.pop();
  return { ...doc, audio: { ...doc.audio, labels }, modifiedAt: Date.now() };
}

/** Replace the input or output channel map. */
export function setChannelMap(doc: PatchDocument, which: 'input' | 'output', map: ChannelMapSpec): PatchDocument {
  return { ...doc, audio: { ...doc.audio, [which === 'input' ? 'inputMap' : 'outputMap']: map }, modifiedAt: Date.now() };
}

/**
 * Per-channel offsets for one parameter (normalised −1..1 per channel), or null to
 * clear them. Refused for parameters the module doesn't vary per channel.
 */
export function setLaneOffsets(doc: PatchDocument, registry: DescriptorRegistry, moduleId: ModuleId, paramId: string, offsets: readonly number[] | null): PatchDocument {
  const m = doc.graph.modules.find((x) => x.id === moduleId);
  if (!m) throw new Error(`No module ${moduleId}`);
  const desc = registry.get(m.type);
  if (!desc?.channelParams?.(paramId)) throw new Error(`${m.name} doesn't vary "${paramId}" per channel`);
  const lanes = { ...(m.lanes ?? {}) };
  const clean = offsets ? offsets.slice(0, MAX_ENGINE_CHANNELS).map((v) => (Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0)) : null;
  if (clean && clean.some((v) => v !== 0)) lanes[paramId] = clean;
  else delete lanes[paramId];
  const { lanes: _drop, ...rest } = m;
  const next: ModuleInstance = Object.keys(lanes).length ? { ...rest, lanes } : rest;
  return { ...doc, graph: { ...doc.graph, modules: doc.graph.modules.map((x) => (x.id === moduleId ? next : x)) }, modifiedAt: Date.now() };
}

/* ------------------------------ M7: audio files ------------------------------ */

/** Replace every reference to `oldId` (modules, module snapshots, patch snapshots, the asset list) with `ref`. */
export function relinkAsset(doc: PatchDocument, oldId: string, ref: AssetRef): PatchDocument {
  const swapBindings = <T extends Record<string, { assetId: string; fileName: string } | null> | undefined>(a: T): T => {
    if (!a) return a;
    let hit = false;
    const out: Record<string, { assetId: AssetRef['id']; fileName: string } | null> = {};
    for (const [k, v] of Object.entries(a)) {
      if (v && v.assetId === oldId) {
        hit = true;
        out[k] = { assetId: ref.id, fileName: ref.fileName };
      } else out[k] = v as never;
    }
    return (hit ? out : a) as T;
  };
  const fixModules = (mods: PatchDocument['graph']['modules']) =>
    mods.map((m) => {
      const assets = swapBindings(m.assets);
      const snapshots = m.snapshots.map((s) => (s.assets ? { ...s, assets: swapBindings(s.assets) } : s));
      return assets === m.assets && snapshots.every((s, i) => s === m.snapshots[i]) ? m : { ...m, assets, snapshots };
    });
  const graph = { ...doc.graph, modules: fixModules(doc.graph.modules) };
  const snapshots = doc.snapshots.map((s) => ({ ...s, graph: { ...s.graph, modules: fixModules(s.graph.modules) } }));
  const assets = [...doc.assets.filter((a) => a.id !== oldId && a.id !== ref.id), ref];
  return { ...doc, graph, snapshots, assets, modifiedAt: Date.now() };
}

/** Rename an audio file as the patch shows it (the reference and every binding to it). */
export function renameAssetRef(doc: PatchDocument, id: string, fileName: string): PatchDocument {
  const ref = doc.assets.find((a) => a.id === id);
  if (!ref) return doc;
  return relinkAsset(doc, id, { ...ref, fileName: fileName.trim().slice(0, 200) || ref.fileName });
}
