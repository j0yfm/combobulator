/**
 * User actions: thin wrappers that run a pure patch command against the
 * store's current document, commit the result (undoable) and turn
 * CommandErrors into notices instead of exceptions.
 */
import type { ChannelMapSpec } from '../types/channels.ts';
import type { AudioConnectionId, JsonObject, ModConnectionId, ModuleId } from '../types/common.ts';
import type { ModTarget } from '../types/modulation.ts';
import type { ModSettingsPatch } from '../core/modulation/connection.ts';
import type { AudioEndpoint } from '../types/graph.ts';
import type { PatchDocument } from '../types/patch.ts';
import type { DescriptorRegistry } from '../core/graph/registry.ts';
import * as cmd from '../core/patch/commands.ts';
import type { PatchStore } from './store/PatchStore.ts';
import type { Notify } from '../ui/notices.ts';
import type { AssetRef } from '../types/patch.ts';
import { freshSeed, randomizeModulation, randomizeModule, randomizePatch } from '../core/patch/randomize.ts';
import * as snaps from '../core/patch/snapshots.ts';
import type { SnapshotId } from '../types/common.ts';
import type { RandomSettings } from '../types/patch.ts';

/** Offer a file to the user as a download. */
export function downloadBlob(data: Blob, fileName: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(data);
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

const fileBase = (name: string) => name.trim().replace(/[^\w\- ]+/g, '_') || 'Untitled';

/** What actions need from the asset manager (kept minimal so tests can pass a fake). */
export interface AssetImporter {
  importFile(file: File): Promise<AssetRef>;
}

export type Actions = ReturnType<typeof createActions>;

export function createActions(store: PatchStore, registry: DescriptorRegistry, notify: Notify, assets?: AssetImporter) {
  const attempt = (fn: (doc: PatchDocument) => PatchDocument, opts: { coalesceKey?: string } = {}): boolean => {
    try {
      store.commit(fn(store.getDoc()), opts);
      return true;
    } catch (e) {
      notify((e as Error).message, 'error');
      return false;
    }
  };

  return {
    insert(type: string, index?: number): ModuleId | null {
      let id: ModuleId | null = null;
      attempt((d) => {
        const r = cmd.insertModule(d, registry, type, index);
        id = r.id;
        return r.doc;
      });
      return id;
    },
    remove: (id: ModuleId) => attempt((d) => cmd.removeModule(d, registry, id)),
    duplicate(id: ModuleId): ModuleId | null {
      let out: ModuleId | null = null;
      attempt((d) => {
        const r = cmd.duplicateModule(d, registry, id);
        out = r.id;
        return r.doc;
      });
      return out;
    },
    move: (id: ModuleId, toIndex: number) => attempt((d) => cmd.moveModule(d, registry, id, toIndex)),
    /** Parameter changes from one gesture coalesce into one undo step. */
    setParam: (id: ModuleId, paramId: string, value: number) =>
      attempt((d) => cmd.setParam(d, registry, id, paramId, value).doc, { coalesceKey: `param:${id}:${paramId}` }),
    endGesture: () => store.endGesture(),
    setBypass: (id: ModuleId, bypass: boolean) => attempt((d) => cmd.setBypass(d, id, bypass)),
    setCollapsed: (id: ModuleId, collapsed: boolean) => attempt((d) => cmd.setCollapsed(d, id, collapsed)),
    rename: (id: ModuleId, name: string) => attempt((d) => cmd.renameModule(d, id, name)),
    setConfig: (id: ModuleId, patch: JsonObject) => attempt((d) => cmd.setModuleConfig(d, registry, id, patch)),
    connect: (from: AudioEndpoint, to: AudioEndpoint) => attempt((d) => cmd.connect(d, registry, from, to)),
    disconnect(id: AudioConnectionId): boolean {
      let switched = false;
      const ok = attempt((d) => {
        const r = cmd.disconnect(d, registry, id);
        switched = r.switchedToManual;
        return r.doc;
      });
      if (ok && switched) notify('Routing switched to manual: other connections were kept, and new modules are no longer wired automatically.', 'info');
      return ok;
    },
    /**
     * Parameter-aware randomisation of one module (one undo step), honouring
     * the patch's locks. Intensity defaults to the patch setting; without a
     * seed a fresh one is used (the seed is recorded so it can be repeated).
     */
    randomize: (id: ModuleId, opts: { intensity?: number; seed?: number; only?: ReadonlySet<string> } = {}) =>
      attempt((d) => {
        const o: { seed: number; intensity: number; only?: ReadonlySet<string> } = { seed: opts.seed ?? freshSeed(), intensity: opts.intensity ?? d.random.intensity };
        if (opts.only) o.only = opts.only;
        return randomizeModule(d, registry, id, o);
      }),
    /** Randomise every module not skipped (and modulation, per the patch's settings). */
    randomizePatch: (opts: { seed?: number; intensity?: number } = {}) =>
      attempt((d) => randomizePatch(d, registry, { seed: opts.seed ?? freshSeed(), intensity: opts.intensity ?? d.random.intensity })),
    /** Randomise only the modulation connections. */
    randomizeModulation: (opts: { seed?: number; intensity?: number; add?: number } = {}) =>
      attempt((d) => {
        const seed = opts.seed ?? freshSeed();
        const next = randomizeModulation(d, registry, { seed, intensity: opts.intensity ?? d.random.intensity, vary: true, add: opts.add ?? d.random.modulation.add });
        return { ...next, random: { ...next.random, lastSeed: seed } };
      }),
    setRandomSettings: (patch: Partial<Omit<RandomSettings, 'masterSeed'>>) =>
      attempt((d) => ({ ...d, random: { ...d.random, ...patch }, modifiedAt: Date.now() }), { coalesceKey: `random:${Object.keys(patch).join(',')}` }),
    /** Lock or unlock a parameter against randomisation. */
    toggleLock: (id: ModuleId, paramId: string) =>
      attempt((d) => {
        const cur = new Set(d.random.locked[id] ?? []);
        if (cur.has(paramId)) cur.delete(paramId);
        else cur.add(paramId);
        const locked = { ...d.random.locked, [id]: [...cur] };
        if (!cur.size) delete locked[id];
        return { ...d, random: { ...d.random, locked }, modifiedAt: Date.now() };
      }),
    /** Include or leave out a module from patch randomisation. */
    toggleSkip: (id: ModuleId) =>
      attempt((d) => {
        const skip = new Set(d.random.skipModules);
        if (skip.has(id)) skip.delete(id);
        else skip.add(id);
        return { ...d, random: { ...d.random, skipModules: [...skip] }, modifiedAt: Date.now() };
      }),
    /** Description and tags shown in the patch browser. */
    setPatchMeta: (patch: { description?: string; tags?: string[] }) =>
      attempt(
        (d) => ({
          ...d,
          meta: {
            ...d.meta,
            ...(patch.description !== undefined ? { description: patch.description.slice(0, 2000) } : {}),
            ...(patch.tags !== undefined ? { tags: [...new Set(patch.tags.map((t) => t.trim().slice(0, 40)).filter(Boolean))].slice(0, 24) } : {}),
          },
          modifiedAt: Date.now(),
        }),
        { coalesceKey: `meta:${Object.keys(patch).join(',')}` },
      ),
    setMorphSettings: (patch: Partial<Pick<PatchDocument['settings'], 'morphDurationMs' | 'morphCurve' | 'morphMode'>>) =>
      attempt((d) => ({ ...d, settings: { ...d.settings, ...patch }, modifiedAt: Date.now() }), { coalesceKey: 'morph-settings' }),

    /* ---------- module snapshots ---------- */
    snapModule(id: ModuleId, name?: string): SnapshotId | null {
      let out: SnapshotId | null = null;
      attempt((d) => {
        const r = snaps.captureModuleSnapshot(d, id, name);
        out = r.id;
        return r.doc;
      });
      return out;
    },
    recallModuleSnap: (id: ModuleId, snapId: SnapshotId) =>
      attempt((d) => {
        const r = snaps.applyModuleSnapshot(d, registry, id, snapId);
        r.warnings.forEach((w) => notify(w, 'warning'));
        return r.doc;
      }),
    renameModuleSnap: (id: ModuleId, snapId: SnapshotId, name: string) => attempt((d) => snaps.renameModuleSnapshot(d, id, snapId, name)),
    duplicateModuleSnap: (id: ModuleId, snapId: SnapshotId) => attempt((d) => snaps.duplicateModuleSnapshot(d, id, snapId).doc),
    updateModuleSnap: (id: ModuleId, snapId: SnapshotId) => attempt((d) => snaps.updateModuleSnapshot(d, id, snapId)),
    deleteModuleSnap: (id: ModuleId, snapId: SnapshotId) => attempt((d) => snaps.deleteModuleSnapshot(d, id, snapId)),
    exportModuleSnap(id: ModuleId, snapId: SnapshotId): void {
      try {
        const doc = store.getDoc();
        const m = doc.graph.modules.find((x) => x.id === id);
        const s = m?.snapshots.find((x) => x.id === snapId);
        const text = snaps.serializeModuleSnapshot(doc, id, snapId);
        downloadBlob(new Blob([text], { type: 'application/json' }), `${fileBase(`${m?.name ?? 'module'} - ${s?.name ?? 'snapshot'}`)}.snapshot.json`);
      } catch (e) {
        notify((e as Error).message, 'error');
      }
    },
    async importModuleSnap(id: ModuleId, file: File): Promise<boolean> {
      const text = await file.text();
      return attempt((d) => snaps.importModuleSnapshot(d, registry, id, text).doc);
    },

    /* ---------- patch snapshots ---------- */
    snapPatch(name?: string): SnapshotId | null {
      let out: SnapshotId | null = null;
      attempt((d) => {
        const r = snaps.capturePatchSnapshot(d, name);
        out = r.id;
        return r.doc;
      });
      return out;
    },
    recallPatchSnap: (snapId: SnapshotId) => attempt((d) => snaps.recallPatchSnapshot(d, registry, snapId)),
    renamePatchSnap: (snapId: SnapshotId, name: string) => attempt((d) => snaps.renamePatchSnapshot(d, snapId, name)),
    duplicatePatchSnap: (snapId: SnapshotId) => attempt((d) => snaps.duplicatePatchSnapshot(d, snapId).doc),
    updatePatchSnap: (snapId: SnapshotId) => attempt((d) => snaps.updatePatchSnapshot(d, snapId)),
    deletePatchSnap: (snapId: SnapshotId) => attempt((d) => snaps.deletePatchSnapshot(d, snapId)),
    movePatchSnap: (snapId: SnapshotId, toIndex: number) => attempt((d) => snaps.movePatchSnapshot(d, snapId, toIndex)),
    setAsset: (id: ModuleId, slot: string, ref: AssetRef | null) => attempt((d) => cmd.setModuleAsset(d, registry, id, slot, ref)),
    /** Import a local audio file and bind it to a module's slot. */
    /** Point every reference to a (missing) file at a new one picked by the user. */
    async relinkAsset(oldId: string, file: File): Promise<boolean> {
      if (!assets) return false;
      try {
        const ref = await assets.importFile(file);
        return attempt((d) => cmd.relinkAsset(d, oldId, ref));
      } catch (e) {
        notify((e as Error).message, 'error');
        return false;
      }
    },
    renameAssetRef: (id: string, name: string) => attempt((d) => cmd.renameAssetRef(d, id, name)),
    /** Load an audio file (e.g. a recording) into a Play module; with no Play module given, the first one, or a new one at the start of the chain. */
    loadIntoPlay(ref: AssetRef, moduleId?: ModuleId): ModuleId | null {
      const doc = store.getDoc();
      let id = moduleId ?? (doc.graph.modules.find((m) => m.type === 'play')?.id as ModuleId | undefined);
      if (!id) {
        try {
          const r = cmd.insertModule(doc, registry, 'play', 0);
          store.commit(r.doc);
          id = r.id;
        } catch (e) {
          notify((e as Error).message, 'error');
          return null;
        }
      }
      const target = id;
      return attempt((d) => cmd.setModuleAsset(d, registry, target, 'sample', ref)) ? target : null;
    },
    async loadFile(id: ModuleId, slot: string, file: File): Promise<boolean> {
      if (!assets) return false;
      try {
        const ref = await assets.importFile(file);
        return attempt((d) => cmd.setModuleAsset(d, registry, id, slot, ref));
      } catch (e) {
        notify((e as Error).message, 'error');
        return false;
      }
    },
    /** Connect a modulator to a parameter. Returns the new connection ID (null with a notice if refused). */
    addModulation(sourceId: ModuleId, target: ModTarget, settings: ModSettingsPatch = {}): ModConnectionId | null {
      let id: ModConnectionId | null = null;
      attempt((d) => {
        const r = cmd.addModulation(d, registry, sourceId, target, settings);
        id = r.id;
        return r.doc;
      });
      return id;
    },
    removeModulation: (id: ModConnectionId) => attempt((d) => cmd.removeModulation(d, id)),
    /** Edit connection settings; a drag on one setting coalesces into one undo step. */
    updateModulation: (id: ModConnectionId, patch: ModSettingsPatch) =>
      attempt((d) => cmd.updateModulation(d, registry, id, patch), { coalesceKey: `mod:${id}:${Object.keys(patch).sort().join(',')}` }),
    setAutoRoute: (on: boolean) => attempt((d) => cmd.setAutoRoute(d, registry, on)),
    setChannels: (n: number) => attempt((d) => cmd.setChannels(d, n)),
    setOutputs: (n: number | null) => attempt((d) => cmd.setOutputs(d, n)),
    setChannelLabel: (ch: number, label: string) => attempt((d) => cmd.setChannelLabel(d, ch, label), { coalesceKey: `label:${ch}` }),
    setChannelMap: (which: 'input' | 'output', map: ChannelMapSpec) => attempt((d) => cmd.setChannelMap(d, which, map)),
    setLaneOffsets: (id: ModuleId, paramId: string, offsets: readonly number[] | null) => attempt((d) => cmd.setLaneOffsets(d, registry, id, paramId, offsets), { coalesceKey: `lanes:${id}:${paramId}` }),
    renamePatch: (name: string) => attempt((d) => cmd.renamePatch(d, name), { coalesceKey: 'patch-name' }),
    undo: () => store.undo(),
    redo: () => store.redo(),
  };
}
