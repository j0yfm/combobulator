/**
 * PatchLibrary: the patch repository (Governing Spec §13; ARCHITECTURE §10).
 *
 *  patches       PatchId → PatchRecord { summary, json }    the current version of each patch
 *  patchHistory  [PatchId, savedAt] → PatchHistoryEntry      rolling backups, newest kept
 *
 * Patches are stored as JSON text and read back through `parsePatch`, so a
 * stored patch goes through exactly the same validation and migrations as an
 * imported file. When a stored patch was written by an older schema, the
 * original text is kept in history ('pre-migration') before the upgraded copy
 * replaces it. Nothing is deleted without a backup: deleting a patch returns
 * the record (the browser offers Undo) and leaves a 'deleted' history entry.
 */
import type { PatchId } from '../types/common.ts';
import type { PatchDocument } from '../types/patch.ts';
import { PATCH_SCHEMA_VERSION } from '../types/patch.ts';
import type { HistoryReason, LoadedPatch, PatchHistoryEntry, PatchRecord, PatchRepository, PatchSummary } from '../types/storage.ts';
import type { DescriptorRegistry } from '../core/graph/registry.ts';
import { parsePatch, serializePatch } from '../core/patch/serialize.ts';
import { newId } from '../core/graph/ops.ts';
import type { KvBackend } from './kv.ts';

/** Backups kept per patch (oldest dropped first). */
export const HISTORY_KEEP = 20;

export function summarize(doc: PatchDocument, savedAt: number): PatchSummary {
  return {
    id: doc.id,
    name: doc.name,
    createdAt: doc.createdAt,
    modifiedAt: doc.modifiedAt,
    savedAt,
    schemaVersion: doc.schemaVersion,
    revision: doc.meta.revision,
    description: doc.meta.description,
    tags: doc.meta.tags,
    modules: doc.graph.modules.map((m) => m.type),
    channels: doc.audio.channels,
    snapshots: doc.snapshots.length + doc.graph.modules.reduce((n, m) => n + m.snapshots.length, 0),
    assets: doc.assets.length,
  };
}

function rawSchema(json: string): number {
  const m = /"schemaVersion"\s*:\s*(\d+)/.exec(json);
  return m ? Number(m[1]) : 0;
}

export class PatchLibrary implements PatchRepository {
  #kv: KvBackend;
  #registry: DescriptorRegistry;
  #now: () => number;

  constructor(kv: KvBackend, registry: DescriptorRegistry, opts: { now?: () => number } = {}) {
    this.#kv = kv;
    this.#registry = registry;
    this.#now = opts.now ?? (() => Date.now());
  }

  /** Every stored patch, most recently changed first. */
  async list(): Promise<PatchSummary[]> {
    const recs = await this.#kv.getAll<PatchRecord>('patches');
    return recs.map((r) => r.summary).sort((a, b) => b.modifiedAt - a.modifiedAt || a.name.localeCompare(b.name));
  }

  async has(id: string): Promise<boolean> {
    return !!(await this.#kv.get<PatchRecord>('patches', id));
  }

  async load(id: PatchId): Promise<LoadedPatch | null> {
    const rec = await this.#kv.get<PatchRecord>('patches', id);
    if (!rec) return null;
    const { doc, warnings } = parsePatch(rec.json, this.#registry);
    const from = rawSchema(rec.json);
    if (from < PATCH_SCHEMA_VERSION) {
      // Keep the original, then store the upgraded copy.
      await this.#backup(rec.id, rec.json, 'pre-migration', rec.summary.name, rec.summary.revision, from);
      await this.#write(doc);
      return { doc, warnings, migratedFrom: from };
    }
    return { doc, warnings };
  }

  /** Store a patch. With `backup`, the new version is also added to its history. */
  async save(doc: PatchDocument, opts: { backup?: HistoryReason } = {}): Promise<PatchSummary> {
    const { summary, json } = await this.#write(doc);
    if (opts.backup) await this.#backup(doc.id, json, opts.backup, doc.name, doc.meta.revision, doc.schemaVersion);
    return summary;
  }

  async #write(doc: PatchDocument): Promise<{ summary: PatchSummary; json: string }> {
    const json = serializePatch(doc);
    const summary = summarize(doc, this.#now());
    await this.#kv.put('patches', { id: doc.id, summary, json } satisfies PatchRecord);
    return { summary, json };
  }

  async #backup(patchId: PatchId, json: string, reason: HistoryReason, name: string, revision: number, schemaVersion: number): Promise<void> {
    let savedAt = this.#now();
    const keys = (await this.#kv.keys('patchHistory')).filter((k) => Array.isArray(k) && k[0] === patchId) as Array<[string, number]>;
    while (keys.some((k) => k[1] === savedAt)) savedAt++; // two backups in the same millisecond
    await this.#kv.put('patchHistory', { patchId, savedAt, reason, name, revision, schemaVersion, json } satisfies PatchHistoryEntry, [patchId, savedAt]);
    keys.push([patchId, savedAt]);
    keys.sort((a, b) => a[1] - b[1]);
    for (const k of keys.slice(0, Math.max(0, keys.length - HISTORY_KEEP))) await this.#kv.delete('patchHistory', k);
  }

  /** Create and store a copy with a new ID ("Name copy"). */
  async duplicate(id: PatchId): Promise<PatchSummary | null> {
    const loaded = await this.load(id);
    if (!loaded) return null;
    const names = new Set((await this.list()).map((s) => s.name));
    let name = `${loaded.doc.name} copy`;
    for (let i = 2; names.has(name); i++) name = `${loaded.doc.name} copy ${i}`;
    const now = this.#now();
    const copy: PatchDocument = { ...loaded.doc, id: newId('patch') as PatchId, name, createdAt: now, modifiedAt: now, meta: { ...loaded.doc.meta, revision: 0 } };
    return this.save(copy);
  }

  async rename(id: PatchId, name: string): Promise<PatchSummary | null> {
    const loaded = await this.load(id);
    if (!loaded) return null;
    return this.save({ ...loaded.doc, name: name.trim().slice(0, 80) || loaded.doc.name, modifiedAt: this.#now() });
  }

  /** Remove a patch. Returns the removed record so the caller can offer Undo; a backup stays in history. */
  async delete(id: PatchId): Promise<PatchRecord | null> {
    const rec = await this.#kv.get<PatchRecord>('patches', id);
    if (!rec) return null;
    await this.#backup(rec.id, rec.json, 'deleted', rec.summary.name, rec.summary.revision, rawSchema(rec.json));
    await this.#kv.delete('patches', id);
    return rec;
  }

  /** Put a deleted record back (Undo). */
  async undelete(rec: PatchRecord): Promise<void> {
    await this.#kv.put('patches', rec);
  }

  /** Remove a patch's history too (only after the user confirmed). */
  async purgeHistory(id: PatchId): Promise<number> {
    const keys = (await this.#kv.keys('patchHistory')).filter((k) => Array.isArray(k) && k[0] === id);
    for (const k of keys) await this.#kv.delete('patchHistory', k);
    return keys.length;
  }

  /** A patch's backups, newest first. */
  async history(id: PatchId): Promise<Array<Omit<PatchHistoryEntry, 'json'>>> {
    const keys = (await this.#kv.keys('patchHistory')).filter((k) => Array.isArray(k) && k[0] === id);
    const out: Array<Omit<PatchHistoryEntry, 'json'>> = [];
    for (const k of keys) {
      const e = await this.#kv.get<PatchHistoryEntry>('patchHistory', k);
      if (e) out.push({ patchId: e.patchId, savedAt: e.savedAt, reason: e.reason, name: e.name, revision: e.revision, schemaVersion: e.schemaVersion });
    }
    return out.sort((a, b) => b.savedAt - a.savedAt);
  }

  /**
   * Bring back an earlier version. The version being replaced is backed up
   * first ('before-restore'), so restoring is itself reversible.
   */
  async restore(id: PatchId, savedAt: number): Promise<LoadedPatch | null> {
    const e = await this.#kv.get<PatchHistoryEntry>('patchHistory', [id, savedAt]);
    if (!e) return null;
    const cur = await this.#kv.get<PatchRecord>('patches', id);
    if (cur) await this.#backup(cur.id, cur.json, 'before-restore', cur.summary.name, cur.summary.revision, rawSchema(cur.json));
    const { doc, warnings } = parsePatch(e.json, this.#registry);
    const restored: PatchDocument = { ...doc, id, modifiedAt: this.#now() };
    await this.#write(restored);
    return { doc: restored, warnings };
  }

  /**
   * Add a patch from a file. If its ID is already used by a different stored
   * patch, it gets a new ID (both are kept). Returns the stored document.
   */
  async importText(text: string): Promise<LoadedPatch> {
    const { doc, warnings } = parsePatch(text, this.#registry);
    let d = doc;
    const existing = await this.#kv.get<PatchRecord>('patches', doc.id);
    if (existing) {
      const now = this.#now();
      d = { ...doc, id: newId('patch') as PatchId, createdAt: now };
      warnings.push(`A patch with the same ID was already stored; this one was added as a separate patch.`);
    }
    const json = serializePatch(d);
    await this.#write(d);
    await this.#backup(d.id, json, 'import', d.name, d.meta.revision, d.schemaVersion);
    return { doc: d, warnings };
  }

  /** Asset IDs referenced by any stored patch (for cleaning up unused audio files). */
  async referencedAssets(): Promise<Set<string>> {
    const out = new Set<string>();
    for (const r of await this.#kv.getAll<PatchRecord>('patches')) {
      for (const m of r.json.matchAll(/"assetId"\s*:\s*"([^"]+)"/g)) out.add(m[1]!);
      for (const m of r.json.matchAll(/"id"\s*:\s*"(a_[0-9a-f]+)"/g)) out.add(m[1]!);
    }
    return out;
  }
}
