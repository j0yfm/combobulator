/**
 * LibraryController: the open patch, the patch library and autosave
 * (Governing Spec §13; ARCHITECTURE §10, §27).
 *
 * Autosave
 *  - Every change marks the patch unsaved. It is written 2 s after the last
 *    change, and at least every 30 s while changes keep coming. A running morph
 *    (transient commits) waits twice as long between writes.
 *  - Writes are skipped when nothing changed since the last write.
 *  - A rolling backup goes to history at most every 10 minutes of autosaving;
 *    an explicit Save always adds one (and bumps the patch's revision).
 *  - Pending changes are flushed when the page is hidden or closed. Because an
 *    IndexedDB write started while a tab closes isn't guaranteed to finish,
 *    `rescue()` also puts a copy in synchronous storage (localStorage); `init()`
 *    merges it back into the library on the next visit if it is newer.
 *  - All of this runs on the main thread between frames; IndexedDB writes are
 *    asynchronous, and the audio thread never waits for them.
 */
import type { PatchId } from '../types/common.ts';
import type { PatchDocument } from '../types/patch.ts';
import type { PatchHistoryEntry, PatchRecord, PatchSummary } from '../types/storage.ts';
import type { DescriptorRegistry } from '../core/graph/registry.ts';
import { defaultPatch, APP_VERSION } from '../core/patch/document.ts';
import { parsePatch, serializePatch } from '../core/patch/serialize.ts';
import { patchSnapshotAsPatch } from '../core/patch/snapshots.ts';
import { newId } from '../core/graph/ops.ts';
import type { KvBackend } from '../storage/kv.ts';
import type { PatchLibrary } from '../storage/library.ts';
import { isZip, readBundle, writeBundle } from '../storage/bundle.ts';
import type { PatchStore } from './store/PatchStore.ts';
import type { Notify } from '../ui/notices.ts';
import type { AssetRef } from '../types/patch.ts';

/** What the library needs from the asset manager (faked in tests). */
export interface BundleAssets {
  storedBytes(id: string): Promise<{ bytes: Uint8Array; mimeType: string } | null>;
  importBytes(bytes: ArrayBuffer, fileName: string, mimeType?: string): Promise<AssetRef>;
  isStored(id: string): Promise<boolean>;
}

export interface Timers {
  now(): number;
  set(fn: () => void, ms: number): unknown;
  clear(h: unknown): void;
}

/** Small synchronous storage for the unload rescue copy (localStorage in the app). */
export interface RescueStore {
  get(): string | null;
  set(value: string): void;
  clear(): void;
}

const realTimers: Timers = { now: () => Date.now(), set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

export type SaveState = 'loading' | 'saved' | 'unsaved' | 'saving' | 'error';

export interface LibraryStatus {
  state: SaveState;
  currentId: string | null;
  savedAt: number | null;
  error: string | null;
  patches: PatchSummary[];
  /** Number of writes made (diagnostics and tests). */
  writes: number;
}

export const PREF_CURRENT = 'library.current';
export const LEGACY_SESSION = 'session.current';

const fileBase = (name: string) => name.trim().replace(/[^\w\- ]+/g, '_') || 'Untitled';

export class LibraryController {
  #store: PatchStore;
  #lib: PatchLibrary;
  #kv: KvBackend;
  #registry: DescriptorRegistry;
  #notify: Notify;
  #assets: BundleAssets | null;
  #t: Timers;
  #debounceMs: number;
  #maxWaitMs: number;
  #backupEveryMs: number;
  #listeners = new Set<() => void>();
  #status: LibraryStatus = { state: 'loading', currentId: null, savedAt: null, error: null, patches: [], writes: 0 };
  #suppress = 0;
  #lastSaved: PatchDocument | null = null;
  #dirtySince: number | null = null;
  #timer: unknown = null;
  #inflight: Promise<void> = Promise.resolve();
  #lastBackupAt = 0;
  #errorShown = false;
  #rescue: RescueStore | null;

  constructor(
    store: PatchStore,
    lib: PatchLibrary,
    kv: KvBackend,
    registry: DescriptorRegistry,
    notify: Notify,
    opts: { assets?: BundleAssets; timers?: Timers; debounceMs?: number; maxWaitMs?: number; backupEveryMs?: number; rescue?: RescueStore } = {},
  ) {
    this.#store = store;
    this.#lib = lib;
    this.#kv = kv;
    this.#registry = registry;
    this.#notify = notify;
    this.#assets = opts.assets ?? null;
    this.#t = opts.timers ?? realTimers;
    this.#debounceMs = opts.debounceMs ?? 2000;
    this.#maxWaitMs = opts.maxWaitMs ?? 30000;
    this.#backupEveryMs = opts.backupEveryMs ?? 600000;
    this.#rescue = opts.rescue ?? null;
    store.subscribe(() => this.#onChange());
  }

  subscribe = (l: () => void): (() => void) => {
    this.#listeners.add(l);
    return () => this.#listeners.delete(l);
  };
  getStatus = (): LibraryStatus => this.#status;

  #set(patch: Partial<LibraryStatus>): void {
    this.#status = { ...this.#status, ...patch };
    for (const l of this.#listeners) l();
  }

  async refresh(): Promise<PatchSummary[]> {
    const patches = await this.#lib.list();
    this.#set({ patches });
    return patches;
  }

  /** Put a document in the store without it counting as an edit. */
  #loadIntoStore(doc: PatchDocument): void {
    this.#suppress++;
    try {
      this.#store.load(doc);
    } finally {
      this.#suppress--;
    }
    this.#lastSaved = doc;
    this.#dirtySince = null;
    this.#cancelTimer();
  }

  /**
   * Open the patch used last time; on first run, move the pre-M5 session
   * autosave into the library; otherwise open the newest patch or create one.
   */
  async init(): Promise<void> {
    try {
      await this.#recoverRescue();
      const currentId = await this.#kv.get<string>('prefs', PREF_CURRENT);
      let opened: PatchDocument | null = null;
      if (currentId) opened = (await this.#openStored(currentId as PatchId)) ?? null;
      if (!opened) {
        const legacy = await this.#kv.get<{ savedAt: number; json: string }>('prefs', LEGACY_SESSION);
        if (legacy?.json) {
          const { doc, warnings } = parsePatch(legacy.json, this.#registry);
          warnings.forEach((w) => this.#notify(w, 'warning'));
          const d = doc;
          await this.#lib.save(d, { backup: 'import' });
          await this.#kv.delete('prefs', LEGACY_SESSION);
          this.#loadIntoStore(d);
          opened = d;
          this.#notify(`Your previous session was moved into the patch library as "${d.name}".`, 'info');
        }
      }
      if (!opened) {
        const list = await this.#lib.list();
        if (list[0]) opened = await this.#openStored(list[0].id);
      }
      if (!opened) {
        const doc = this.#store.getDoc();
        await this.#lib.save(doc);
        this.#lastSaved = doc;
        opened = doc;
      }
      await this.#kv.put('prefs', opened.id, PREF_CURRENT);
      this.#set({ state: 'saved', currentId: opened.id, savedAt: this.#t.now(), error: null });
      await this.refresh();
    } catch (e) {
      this.#set({ state: 'error', error: (e as Error).message });
      this.#notify(`The patch library couldn't be opened (${(e as Error).message}). Changes won't be saved; use Export to keep your work.`, 'error');
    }
  }

  /** Synchronous last-moment copy of unsaved changes (call on pagehide / hidden). */
  rescue(): void {
    if (!this.#rescue) return;
    const doc = this.#store.getDoc();
    if (doc === this.#lastSaved || this.#status.state === 'loading') return;
    try {
      this.#rescue.set(JSON.stringify({ id: doc.id, at: this.#t.now(), json: serializePatch(doc) }));
    } catch {
      // Quota or privacy mode: the IndexedDB flush is still attempted.
    }
  }

  /** A rescue copy left by the last visit goes into the library if it is newer than the stored patch. */
  async #recoverRescue(): Promise<void> {
    const raw = this.#rescue?.get();
    if (!raw) return;
    try {
      const r = JSON.parse(raw) as { id: string; at: number; json: string };
      const { doc, warnings } = parsePatch(r.json, this.#registry);
      const stored = (await this.#lib.list()).find((p) => p.id === doc.id);
      if (!stored || stored.savedAt < r.at) {
        warnings.forEach((w) => this.#notify(w, 'warning'));
        await this.#lib.save(doc);
      }
    } catch (e) {
      this.#notify(`Unsaved changes from the last visit couldn't be recovered (${(e as Error).message}).`, 'warning');
    }
    this.#rescue?.clear();
  }

  async #openStored(id: PatchId): Promise<PatchDocument | null> {
    const loaded = await this.#lib.load(id);
    if (!loaded) return null;
    loaded.warnings.forEach((w) => this.#notify(w, 'warning'));
    if (loaded.migratedFrom !== undefined) this.#notify(`"${loaded.doc.name}" was upgraded from format version ${loaded.migratedFrom}; the original is kept in its history.`, 'info');
    this.#loadIntoStore(loaded.doc);
    void this.#reportMissingAudio(loaded.doc);
    return loaded.doc;
  }

  async #reportMissingAudio(doc: PatchDocument): Promise<void> {
    if (!this.#assets || !doc.assets.length) return;
    const missing: string[] = [];
    for (const a of doc.assets) if (!(await this.#assets.isStored(a.id))) missing.push(a.fileName);
    if (missing.length) this.#notify(`${missing.length} audio file${missing.length > 1 ? 's are' : ' is'} not stored on this machine (${missing.slice(0, 3).join(', ')}${missing.length > 3 ? '…' : ''}). Relink in the Play module, or import the patch's .field.zip bundle.`, 'warning');
  }

  /* ------------------------------ autosave ------------------------------ */

  #onChange(): void {
    if (this.#suppress > 0 || this.#status.state === 'loading') return;
    const doc = this.#store.getDoc();
    if (doc === this.#lastSaved) return;
    const now = this.#t.now();
    if (this.#dirtySince === null) this.#dirtySince = now;
    if (this.#status.state !== 'unsaved' && this.#status.state !== 'saving') this.#set({ state: 'unsaved' });
    const transient = this.#store.hint?.transient === true;
    const wait = transient ? this.#debounceMs * 2 : this.#debounceMs;
    const overdue = now - this.#dirtySince >= (transient ? this.#maxWaitMs * 2 : this.#maxWaitMs);
    this.#cancelTimer();
    if (overdue) void this.flush();
    else this.#timer = this.#t.set(() => void this.flush(), wait);
  }

  #cancelTimer(): void {
    if (this.#timer !== null) this.#t.clear(this.#timer);
    this.#timer = null;
  }

  /** Write pending changes now (autosave). Resolves when the write is done. */
  flush(): Promise<void> {
    this.#cancelTimer();
    this.#inflight = this.#inflight.then(() => this.#write());
    return this.#inflight;
  }

  async #write(backup?: 'save'): Promise<void> {
    const doc = this.#store.getDoc();
    if (doc === this.#lastSaved && !backup) {
      if (this.#status.state === 'unsaved') this.#set({ state: 'saved' });
      return;
    }
    this.#set({ state: 'saving' });
    const now = this.#t.now();
    const reason = backup ?? (now - this.#lastBackupAt >= this.#backupEveryMs ? 'autosave' : undefined);
    try {
      await this.#lib.save(doc, reason ? { backup: reason } : {});
      if (reason) this.#lastBackupAt = now;
      this.#lastSaved = doc;
      this.#dirtySince = this.#store.getDoc() === doc ? null : this.#dirtySince;
      if (this.#store.getDoc() === doc) this.#rescue?.clear();
      this.#errorShown = false;
      this.#set({ state: this.#store.getDoc() === doc ? 'saved' : 'unsaved', savedAt: now, error: null, writes: this.#status.writes + 1 });
      void this.refresh();
    } catch (e) {
      this.#set({ state: 'error', error: (e as Error).message });
      if (!this.#errorShown) this.#notify(`Autosave failed: ${(e as Error).message}. Use Export to keep a copy.`, 'error');
      this.#errorShown = true;
    }
  }

  /* ------------------------------ explicit actions ------------------------------ */

  /** Save now, add a backup to history and bump the revision. */
  async save(): Promise<void> {
    await this.#inflight;
    const doc = this.#store.getDoc();
    const next: PatchDocument = { ...doc, meta: { ...doc.meta, revision: doc.meta.revision + 1 } };
    this.#suppress++;
    try {
      this.#store.amend(next);
    } finally {
      this.#suppress--;
    }
    this.#inflight = this.#inflight.then(() => this.#write('save'));
    await this.#inflight;
    if (this.#status.state === 'saved') this.#notify(`Saved "${next.name}" (revision ${next.meta.revision})`, 'info');
  }

  async #switchTo(doc: PatchDocument): Promise<void> {
    this.#loadIntoStore(doc);
    await this.#kv.put('prefs', doc.id, PREF_CURRENT);
    this.#set({ currentId: doc.id, state: 'saved', savedAt: this.#t.now() });
    await this.refresh();
  }

  async open(id: PatchId): Promise<boolean> {
    if (id === this.#status.currentId) return true;
    await this.flush();
    const doc = await this.#openStored(id);
    if (!doc) {
      this.#notify('That patch is no longer in the library.', 'error');
      await this.refresh();
      return false;
    }
    await this.#switchTo(doc);
    return true;
  }

  /** Create a new patch (the default starting graph), store it and open it. */
  async create(name?: string): Promise<PatchId> {
    await this.flush();
    let doc = defaultPatch(this.#registry);
    const names = new Set(this.#status.patches.map((p) => p.name));
    let n = name ?? 'Untitled';
    for (let i = 2; names.has(n); i++) n = `${name ?? 'Untitled'} ${i}`;
    doc = { ...doc, name: n };
    await this.#lib.save(doc);
    await this.#switchTo(doc);
    return doc.id;
  }

  async duplicate(id: PatchId = this.#status.currentId as PatchId): Promise<PatchSummary | null> {
    if (id === this.#status.currentId) await this.flush();
    const s = await this.#lib.duplicate(id);
    await this.refresh();
    if (s) this.#notify(`Duplicated as "${s.name}"`, 'info');
    return s;
  }

  async rename(id: PatchId, name: string): Promise<void> {
    const clean = name.trim().slice(0, 80);
    if (!clean) return;
    if (id === this.#status.currentId) {
      const doc = this.#store.getDoc();
      this.#store.commit({ ...doc, name: clean, modifiedAt: Date.now() });
      await this.flush();
    } else {
      await this.#lib.rename(id, clean);
    }
    await this.refresh();
  }

  /**
   * Delete a patch. Returns an undo function. Deleting the open patch opens
   * the most recent other patch (or a new one).
   */
  async remove(id: PatchId): Promise<() => Promise<void>> {
    const wasCurrent = id === this.#status.currentId;
    if (wasCurrent) await this.flush();
    const rec: PatchRecord | null = await this.#lib.delete(id);
    if (wasCurrent) {
      const rest = (await this.#lib.list()).filter((p) => p.id !== id);
      if (rest[0]) await this.open(rest[0].id);
      else await this.create();
    }
    await this.refresh();
    return async () => {
      if (!rec) return;
      await this.#lib.undelete(rec);
      await this.refresh();
      this.#notify(`Restored "${rec.summary.name}"`, 'info');
    };
  }

  async history(id: PatchId = this.#status.currentId as PatchId): Promise<Array<Omit<PatchHistoryEntry, 'json'>>> {
    return this.#lib.history(id);
  }

  /** Bring back an earlier version (the replaced version is backed up first) and open it. */
  async restoreVersion(id: PatchId, savedAt: number): Promise<boolean> {
    if (id === this.#status.currentId) await this.flush();
    const r = await this.#lib.restore(id, savedAt);
    if (!r) return false;
    r.warnings.forEach((w) => this.#notify(w, 'warning'));
    await this.#switchTo(r.doc);
    this.#notify(`Restored the version from ${new Date(savedAt).toLocaleString()}`, 'info');
    return true;
  }

  /* ------------------------------ import / export ------------------------------ */

  async #docFor(id?: PatchId): Promise<PatchDocument | null> {
    if (!id || id === this.#status.currentId) return this.#store.getDoc();
    return (await this.#lib.load(id))?.doc ?? null;
  }

  async exportJson(id?: PatchId): Promise<{ fileName: string; text: string } | null> {
    const doc = await this.#docFor(id);
    return doc ? { fileName: `${fileBase(doc.name)}.field.json`, text: serializePatch(doc) } : null;
  }

  /** Patch + audio as a .field.zip. */
  async exportBundle(id?: PatchId): Promise<{ fileName: string; data: Uint8Array; missing: number } | null> {
    const doc = await this.#docFor(id);
    if (!doc) return null;
    const assets = this.#assets;
    const { data, manifest } = await writeBundle(doc, (aid) => (assets ? assets.storedBytes(aid) : Promise.resolve(null)), { appVersion: APP_VERSION });
    if (manifest.missing.length) this.#notify(`${manifest.missing.length} audio file(s) aren't stored here and were left out of the bundle.`, 'warning');
    return { fileName: `${fileBase(doc.name)}.field.zip`, data, missing: manifest.missing.length };
  }

  /** A patch snapshot exported as a patch file of its own. */
  exportSnapshotAsPatch(snapId: string): { fileName: string; text: string } {
    const doc = patchSnapshotAsPatch(this.#store.getDoc(), snapId as never, newId('patch'));
    return { fileName: `${fileBase(doc.name)}.field.json`, text: serializePatch(doc) };
  }

  /**
   * Import a .field.json or .field.zip: adds it to the library and opens it.
   * Audio in a bundle is stored first, so the patch's references resolve.
   */
  async importFile(name: string, bytes: Uint8Array): Promise<PatchId | null> {
    try {
      let text: string;
      const warnings: string[] = [];
      if (isZip(bytes)) {
        const b = await readBundle(bytes);
        warnings.push(...b.warnings);
        text = b.patchText;
        if (b.assets.length && !this.#assets) warnings.push('Audio files in the bundle could not be stored here.');
        for (const a of b.assets) {
          if (!this.#assets) break;
          const ab = a.bytes.buffer.slice(a.bytes.byteOffset, a.bytes.byteOffset + a.bytes.byteLength) as ArrayBuffer;
          try {
            const ref = await this.#assets.importBytes(ab, a.fileName, a.mimeType);
            if (ref.id !== a.id) {
              // Same file, different ID (shouldn't happen: IDs are content hashes). Point the patch at the stored one.
              text = text.split(a.id).join(ref.id);
              warnings.push(`${a.fileName} was re-identified on import.`);
            }
          } catch (e) {
            warnings.push(`${a.fileName} couldn't be imported: ${(e as Error).message}`);
          }
        }
      } else {
        text = new TextDecoder().decode(bytes);
      }
      await this.flush();
      const r = await this.#lib.importText(text);
      [...warnings, ...r.warnings].forEach((w) => this.#notify(w, 'warning'));
      await this.#switchTo(r.doc);
      void this.#reportMissingAudio(r.doc);
      this.#notify(`Imported "${r.doc.name}"`, 'info');
      return r.doc.id;
    } catch (e) {
      this.#notify(`Could not import ${name}: ${(e as Error).message}`, 'error');
      return null;
    }
  }

  dispose(): void {
    this.#cancelTimer();
    this.#listeners.clear();
  }
}
