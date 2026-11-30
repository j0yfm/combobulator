/**
 * User actions: thin wrappers that run a pure patch command against the
 * store's current document, commit the result (undoable) and turn
 * CommandErrors into notices instead of exceptions.
 */
import type { AudioConnectionId, JsonObject, ModConnectionId, ModuleId } from '../types/common.ts';
import type { ModTarget } from '../types/modulation.ts';
import type { ModSettingsPatch } from '../core/modulation/connection.ts';
import type { AudioEndpoint } from '../types/graph.ts';
import type { PatchDocument } from '../types/patch.ts';
import type { DescriptorRegistry } from '../core/graph/registry.ts';
import * as cmd from '../core/patch/commands.ts';
import { defaultPatch } from '../core/patch/document.ts';
import { parsePatch, serializePatch } from '../core/patch/serialize.ts';
import type { PatchStore } from './store/PatchStore.ts';
import type { Notify } from '../ui/notices.ts';
import type { AssetRef } from '../types/patch.ts';
import { randomizeModule } from '../core/patch/randomize.ts';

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
    /** Parameter-aware randomisation (one undo step). Without a seed, a fresh random one is used. */
    randomize: (id: ModuleId, intensity = 1, seed = (Math.random() * 2 ** 32) >>> 0) =>
      attempt((d) => randomizeModule(d, registry, id, { seed, intensity })),
    setAsset: (id: ModuleId, slot: string, ref: AssetRef | null) => attempt((d) => cmd.setModuleAsset(d, registry, id, slot, ref)),
    /** Import a local audio file and bind it to a module's slot. */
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
    renamePatch: (name: string) => attempt((d) => cmd.renamePatch(d, name), { coalesceKey: 'patch-name' }),
    undo: () => store.undo(),
    redo: () => store.redo(),
    newPatch: () => attempt(() => defaultPatch(registry)),
    exportPatch(): void {
      const doc = store.getDoc();
      const blob = new Blob([serializePatch(doc)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${doc.name.trim().replace(/[^\w\- ]+/g, '_') || 'Untitled'}.field.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    },
    async importPatch(file: File): Promise<void> {
      try {
        const { doc, warnings } = parsePatch(await file.text(), registry);
        store.commit(doc); // undoable
        notify(`Loaded "${doc.name}"`, 'info');
        warnings.forEach((w) => notify(w, 'warning'));
      } catch (e) {
        notify(`Could not load ${file.name}: ${(e as Error).message}`, 'error');
      }
    },
  };
}
