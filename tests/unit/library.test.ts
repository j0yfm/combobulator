/**
 * Milestone 5: patch storage (PatchLibrary over the key-value backend), the
 * LibraryController (open patch, autosave, browser actions), migration of
 * stored patches, history, import/export and audio-file references.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AssetId, ModuleId, PatchId } from '../../src/types/common.ts';
import type { AssetRef, PatchDocument } from '../../src/types/patch.ts';
import { PATCH_SCHEMA_VERSION } from '../../src/types/patch.ts';
import type { PatchRecord } from '../../src/types/storage.ts';
import { descriptorRegistry as R } from '../../src/modules/registry.descriptors.ts';
import { defaultPatch } from '../../src/core/patch/document.ts';
import * as cmd from '../../src/core/patch/commands.ts';
import { parsePatch, serializePatch } from '../../src/core/patch/serialize.ts';
import { capturePatchSnapshot } from '../../src/core/patch/snapshots.ts';
import { memoryBackend, type KvBackend } from '../../src/storage/kv.ts';
import { HISTORY_KEEP, PatchLibrary } from '../../src/storage/library.ts';
import { readBundle, writeBundle } from '../../src/storage/bundle.ts';
import { crc32, readZip, writeZip } from '../../src/storage/zip.ts';
import { LEGACY_SESSION, LibraryController, PREF_CURRENT, type BundleAssets, type Timers } from '../../src/app/library.ts';
import { PatchStore } from '../../src/app/store/PatchStore.ts';
import type { Notify } from '../../src/ui/notices.ts';

const G = 'gen-1' as ModuleId;

function clock(start = 1_000_000) {
  let now = start;
  let seq = 0;
  const due = new Map<number, { at: number; fn: () => void }>();
  const t: Timers & { advance(ms: number): void; pending(): number } = {
    now: () => now,
    set: (fn, ms) => {
      const id = ++seq;
      due.set(id, { at: now + ms, fn });
      return id;
    },
    clear: (h) => void due.delete(h as number),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...due.entries()].filter(([, d]) => d.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        now = next[1].at;
        due.delete(next[0]);
        next[1].fn();
      }
      now = end;
    },
    pending: () => due.size,
  };
  return t;
}

const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};

function notices() {
  const list: Array<{ text: string; kind: string }> = [];
  const notify: Notify = (text, kind = 'info') => void list.push({ text, kind });
  return { list, notify };
}

function fakeAssets(): BundleAssets & { stored: Map<string, { bytes: Uint8Array; mimeType: string; name: string }> } {
  const stored = new Map<string, { bytes: Uint8Array; mimeType: string; name: string }>();
  return {
    stored,
    storedBytes: async (id) => stored.get(id) ?? null,
    isStored: async (id) => stored.has(id),
    importBytes: async (bytes, fileName, mimeType = '') => {
      // Content-addressed like the real AssetManager (a simple hash is enough here).
      const u = new Uint8Array(bytes);
      const id = `a_${crc32(u).toString(16).padStart(8, '0')}${u.length.toString(16).padStart(16, '0')}` as AssetId;
      stored.set(id, { bytes: u, mimeType, name: fileName });
      return { id, fileName, mimeType, byteSize: u.length, sampleRate: 48000, channels: 1, frames: u.length / 2, durationSec: u.length / 96000 };
    },
  };
}

function setup(opts: { kv?: KvBackend; doc?: PatchDocument; assets?: BundleAssets } = {}) {
  const kv = opts.kv ?? memoryBackend();
  const t = clock();
  const lib = new PatchLibrary(kv, R, { now: t.now });
  const store = new PatchStore(opts.doc ?? defaultPatch(R));
  const n = notices();
  const ctl = new LibraryController(store, lib, kv, R, n.notify, { timers: t, ...(opts.assets ? { assets: opts.assets } : {}) });
  return { kv, t, lib, store, ctl, n };
}

const edit = (store: PatchStore, gain: number) => store.commit(cmd.setParam(store.getDoc(), R, G, 'gain', gain).doc);

/* ================================ PatchLibrary ================================ */

test('library: save, list (summaries), load round trip', async () => {
  const lib = new PatchLibrary(memoryBackend(), R);
  let doc = defaultPatch(R);
  doc = cmd.insertModule(doc, R, 'comb').doc;
  doc = { ...doc, name: 'Ringing', meta: { description: 'a test', tags: ['comb'], revision: 3 } };
  const s = await lib.save(doc);
  assert.equal(s.name, 'Ringing');
  assert.deepEqual(s.modules, ['gen', 'gain', 'comb']);
  assert.equal(s.revision, 3);
  assert.equal(s.schemaVersion, PATCH_SCHEMA_VERSION);
  const list = await lib.list();
  assert.equal(list.length, 1);
  assert.deepEqual(list[0]!.tags, ['comb']);
  const loaded = await lib.load(doc.id);
  assert.ok(loaded);
  assert.equal(loaded.warnings.length, 0);
  assert.equal(serializePatch(loaded.doc), serializePatch(doc), 'identical after storage');
});

test('library: list is newest first; rename and duplicate', async () => {
  let now = 10;
  const lib = new PatchLibrary(memoryBackend(), R, { now: () => now });
  const a = { ...defaultPatch(R), name: 'A', modifiedAt: 100 };
  const b = { ...defaultPatch(R), name: 'B', modifiedAt: 200 };
  await lib.save(a);
  await lib.save(b);
  assert.deepEqual((await lib.list()).map((p) => p.name), ['B', 'A']);
  now = 300;
  await lib.rename(a.id, '  Renamed  ');
  assert.equal((await lib.load(a.id))!.doc.name, 'Renamed');
  const dup = await lib.duplicate(a.id);
  assert.ok(dup);
  assert.notEqual(dup.id, a.id);
  assert.equal(dup.name, 'Renamed copy');
  assert.equal(dup.revision, 0);
  const dup2 = await lib.duplicate(a.id);
  assert.equal(dup2!.name, 'Renamed copy 2');
  // The copy is independent.
  const d = (await lib.load(dup.id))!.doc;
  assert.deepEqual(d.graph, (await lib.load(a.id))!.doc.graph);
  assert.equal((await lib.list()).length, 4);
});

test('library: delete keeps a backup and can be undone', async () => {
  const lib = new PatchLibrary(memoryBackend(), R);
  const doc = defaultPatch(R);
  await lib.save(doc);
  const rec = await lib.delete(doc.id);
  assert.ok(rec);
  assert.equal(await lib.load(doc.id), null);
  assert.equal((await lib.list()).length, 0);
  const h = await lib.history(doc.id);
  assert.equal(h[0]!.reason, 'deleted');
  await lib.undelete(rec);
  assert.ok(await lib.load(doc.id));
  assert.equal(await lib.delete('nope' as PatchId), null);
});

test('library: history keeps the newest backups; restore is itself reversible', async () => {
  let now = 1000;
  const lib = new PatchLibrary(memoryBackend(), R, { now: () => now++ });
  let doc = defaultPatch(R);
  for (let i = 0; i < HISTORY_KEEP + 5; i++) {
    doc = { ...cmd.setParam(doc, R, G, 'gain', -i).doc, meta: { ...doc.meta, revision: i } };
    await lib.save(doc, { backup: 'save' });
  }
  const h = await lib.history(doc.id);
  assert.equal(h.length, HISTORY_KEEP, 'oldest dropped');
  assert.equal(h[0]!.revision, HISTORY_KEEP + 4, 'newest first');
  const old = h[h.length - 1]!;
  const r = await lib.restore(doc.id, old.savedAt);
  assert.ok(r);
  assert.equal(r.doc.graph.modules[0]!.params['gain'], -old.revision);
  const h2 = await lib.history(doc.id);
  assert.equal(h2[0]!.reason, 'before-restore', 'the replaced version was backed up');
  assert.equal((await lib.load(doc.id))!.doc.graph.modules[0]!.params['gain'], -old.revision);
});

test('library: a stored older-schema patch is migrated on load, with the original kept', async () => {
  const kv = memoryBackend();
  const lib = new PatchLibrary(kv, R);
  const doc = cmd.setParam(defaultPatch(R), R, G, 'gain', -9).doc;
  const raw = JSON.parse(serializePatch(doc));
  raw.schemaVersion = 1;
  delete raw.meta;
  raw.random = { masterSeed: raw.random.masterSeed, reproducible: true };
  raw.settings = { morphDurationMs: 2000, autoRoute: true };
  raw.someFutureField = { keep: 'me' };
  const json = JSON.stringify(raw, null, 2);
  await kv.put('patches', { id: doc.id, summary: { id: doc.id, name: doc.name, createdAt: 0, modifiedAt: 0, savedAt: 0, schemaVersion: 1, revision: 0, description: '', tags: [], modules: ['gen'], channels: 2, snapshots: 0, assets: 0 }, json } satisfies PatchRecord);
  const r = await lib.load(doc.id);
  assert.ok(r);
  assert.equal(r.migratedFrom, 1);
  assert.equal(r.doc.schemaVersion, PATCH_SCHEMA_VERSION);
  assert.equal(r.doc.graph.modules[0]!.params['gain'], -9);
  assert.equal(r.doc.settings.morphDurationMs, 2000, 'existing settings kept');
  assert.equal(r.doc.settings.morphCurve, 'smooth');
  assert.deepEqual(r.doc.random.locked, {});
  assert.deepEqual((r.doc.extra as Record<string, unknown>)['someFutureField'], { keep: 'me' }, 'unknown fields preserved');
  const h = await lib.history(doc.id);
  assert.equal(h[0]!.reason, 'pre-migration');
  assert.equal(h[0]!.schemaVersion, 1);
  // The stored copy is now the upgraded one; loading again doesn't migrate twice.
  const again = await lib.load(doc.id);
  assert.equal(again!.migratedFrom, undefined);
  assert.equal((await lib.history(doc.id)).length, 1);
});

test('library: importing a patch whose ID is taken keeps both', async () => {
  const lib = new PatchLibrary(memoryBackend(), R);
  const doc = defaultPatch(R);
  await lib.save(doc);
  const r = await lib.importText(serializePatch({ ...doc, name: 'Incoming' }));
  assert.notEqual(r.doc.id, doc.id);
  assert.ok(r.warnings.some((w) => /same ID/.test(w)));
  assert.equal((await lib.list()).length, 2);
  assert.equal((await lib.history(r.doc.id))[0]!.reason, 'import');
});

/* ================================ Autosave ================================ */

test('autosave: debounced, one write for a burst of edits, nothing written when unchanged', async () => {
  const { t, ctl, store, n } = setup();
  await ctl.init();
  const w0 = ctl.getStatus().writes;
  for (let i = 0; i < 25; i++) {
    edit(store, -i);
    t.advance(100);
  }
  assert.equal(ctl.getStatus().state, 'unsaved');
  assert.equal(ctl.getStatus().writes, w0, 'nothing written during the burst');
  t.advance(2000);
  await settle();
  assert.equal(ctl.getStatus().writes, w0 + 1, 'exactly one write after the burst');
  assert.equal(ctl.getStatus().state, 'saved');
  await ctl.flush();
  assert.equal(ctl.getStatus().writes, w0 + 1, 'flush with nothing new does not write');
  assert.equal(n.list.filter((x) => x.kind === 'error').length, 0);
});

test('autosave: continuous edits are still written at least every 30 s; transient (morph) changes wait longer', async () => {
  const { t, ctl, store } = setup();
  await ctl.init();
  const w0 = ctl.getStatus().writes;
  for (let i = 0; i < 70; i++) {
    edit(store, -(i % 40));
    t.advance(500);
    await settle();
  }
  const w = ctl.getStatus().writes - w0;
  assert.ok(w >= 1 && w <= 2, `writes during 35 s of continuous editing: ${w}`);

  // Transient commits (a running morph): debounce doubles.
  const w1 = ctl.getStatus().writes;
  store.commit(cmd.setParam(store.getDoc(), R, G, 'gain', -3).doc, { hint: { transient: true } });
  t.advance(2500);
  await settle();
  assert.equal(ctl.getStatus().writes, w1, 'not yet after 2.5 s');
  t.advance(2000);
  await settle();
  assert.equal(ctl.getStatus().writes, w1 + 1);
});

test('autosave: written to storage; Save bumps the revision and keeps a version', async () => {
  const { t, ctl, store, lib } = setup();
  await ctl.init();
  edit(store, -7);
  t.advance(2100);
  await settle();
  const stored = await lib.load(store.getDoc().id);
  assert.equal(stored!.doc.graph.modules[0]!.params['gain'], -7);
  await ctl.save();
  assert.equal(store.getDoc().meta.revision, 1);
  assert.equal((await lib.load(store.getDoc().id))!.doc.meta.revision, 1);
  const h = await lib.history(store.getDoc().id);
  assert.ok(h.some((e) => e.reason === 'save' && e.revision === 1));
  assert.equal(store.getSnapshot().canUndo, true, 'the earlier edit is still undoable (the revision bump is not an undo step)');
});

test('autosave: storage errors are reported once and the state shows it', async () => {
  const kv = memoryBackend();
  const { t, ctl, store, n } = setup({ kv });
  await ctl.init();
  kv.put = async () => {
    throw new Error('QuotaExceededError');
  };
  edit(store, -1);
  t.advance(2100);
  await settle();
  edit(store, -2);
  t.advance(2100);
  await settle();
  assert.equal(ctl.getStatus().state, 'error');
  assert.equal(n.list.filter((x) => x.kind === 'error').length, 1, 'one notice, not one per attempt');
});

/* ================================ Controller actions ================================ */

test('controller: init opens the last patch; first run moves the old session into the library', async () => {
  // First run with a pre-M5 session.
  const kv = memoryBackend();
  const old = { ...cmd.setParam(defaultPatch(R), R, G, 'gain', -11).doc, name: 'Old session' };
  const legacy = JSON.parse(serializePatch(old));
  legacy.schemaVersion = 1;
  await kv.put('prefs', { savedAt: 1, json: JSON.stringify(legacy) }, LEGACY_SESSION);
  const a = setup({ kv });
  await a.ctl.init();
  assert.equal(a.store.getDoc().name, 'Old session');
  assert.equal(a.store.getDoc().graph.modules[0]!.params['gain'], -11);
  assert.equal(await kv.get('prefs', LEGACY_SESSION), undefined, 'moved, not copied');
  assert.equal(await kv.get('prefs', PREF_CURRENT), old.id);
  // Next visit: opens it again.
  const b = setup({ kv });
  await b.ctl.init();
  assert.equal(b.store.getDoc().id, old.id);
  assert.equal(b.ctl.getStatus().state, 'saved');
});

test('controller: create, open (saves the current first), rename, duplicate, delete with undo', async () => {
  const { t, ctl, store, lib } = setup();
  await ctl.init();
  const first = store.getDoc().id;
  edit(store, -5); // pending, not yet autosaved
  const second = await ctl.create('Second');
  assert.equal(store.getDoc().id, second);
  assert.equal((await lib.load(first))!.doc.graph.modules[0]!.params['gain'], -5, 'pending edit was flushed before switching');
  assert.equal(store.getSnapshot().canUndo, false, 'a new patch starts a fresh history');
  await ctl.rename(second, 'Second renamed');
  assert.equal(store.getDoc().name, 'Second renamed');
  await ctl.open(first);
  assert.equal(store.getDoc().id, first);
  await ctl.rename(second, 'Other');
  assert.equal((await lib.load(second))!.doc.name, 'Other');
  const dup = await ctl.duplicate(first);
  assert.ok(dup);
  assert.equal(ctl.getStatus().patches.length, 3);
  // Delete the open patch: another one opens; undo brings it back.
  const undo = await ctl.remove(first);
  assert.notEqual(store.getDoc().id, first);
  assert.equal(ctl.getStatus().patches.some((p) => p.id === first), false);
  await undo();
  assert.equal(ctl.getStatus().patches.some((p) => p.id === first), true);
  // Deleting the last patch creates a new one rather than leaving nothing open.
  for (const p of [...ctl.getStatus().patches]) await ctl.remove(p.id);
  assert.equal(ctl.getStatus().patches.length, 1);
  assert.equal(ctl.getStatus().currentId, store.getDoc().id);
  t.advance(5000);
});

test('controller: version restore opens the earlier version', async () => {
  const { ctl, store, lib } = setup();
  await ctl.init();
  edit(store, -3);
  await ctl.save();
  edit(store, -20);
  await ctl.save();
  const h = await ctl.history();
  const v1 = h.find((e) => e.revision === 1)!;
  assert.ok(await ctl.restoreVersion(store.getDoc().id, v1.savedAt));
  assert.equal(store.getDoc().graph.modules[0]!.params['gain'], -3);
  assert.equal((await lib.load(store.getDoc().id))!.doc.graph.modules[0]!.params['gain'], -3);
});

test('controller: JSON export and import round trip (snapshots, seeds, constraints included)', async () => {
  const { ctl, store } = setup();
  await ctl.init();
  let d = cmd.insertModule(store.getDoc(), R, 'agitation', 0).doc;
  d = capturePatchSnapshot(d, 'Start').doc;
  d = { ...d, random: { ...d.random, intensity: 0.8, lastSeed: 1234, locked: { [G]: ['gain'] }, skipModules: ['x'] }, settings: { ...d.settings, morphCurve: 'exponential', morphDurationMs: 9000 } };
  store.commit(d);
  const out = await ctl.exportJson();
  assert.ok(out);
  assert.match(out.fileName, /\.field\.json$/);
  const b = setup();
  await b.ctl.init();
  const id = await b.ctl.importFile(out.fileName, new TextEncoder().encode(out.text));
  assert.ok(id);
  const got = b.store.getDoc();
  assert.equal(got.snapshots[0]!.name, 'Start');
  assert.deepEqual(got.random, d.random);
  assert.equal(got.settings.morphCurve, 'exponential');
  assert.equal(got.settings.morphDurationMs, 9000);
  assert.equal(got.graph.modules.find((m) => m.type === 'agitation')!.seed, d.graph.modules.find((m) => m.type === 'agitation')!.seed, 'module seeds kept');
  assert.equal(b.ctl.getStatus().patches.length, 2);
});

test('controller: importing a broken file reports it and changes nothing', async () => {
  const { ctl, store, n } = setup();
  await ctl.init();
  const before = store.getDoc();
  assert.equal(await ctl.importFile('bad.json', new TextEncoder().encode('{ nope')), null);
  assert.equal(store.getDoc(), before);
  assert.ok(n.list.some((x) => x.kind === 'error' && /bad\.json/.test(x.text)));
});

/* ================================ Bundles and audio-file references ================================ */

function withAudio(assets: ReturnType<typeof fakeAssets>, bytes: Uint8Array, name: string) {
  return assets.importBytes(bytes.buffer.slice(0) as ArrayBuffer, name, 'audio/wav').then((ref) => {
    const d = cmd.insertModule(defaultPatch(R), R, 'play', 0);
    const doc = cmd.setModuleAsset(d.doc, R, d.id, 'sample', ref);
    return { doc, ref, playId: d.id };
  });
}

test('zip: written archives read back byte-exact; CRC matches a known value', async () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const files = [
    { name: 'a.txt', data: new TextEncoder().encode('hello') },
    { name: 'audio/x.bin', data: new Uint8Array(70000).map((_, i) => (i * 31) & 255) },
  ];
  const back = await readZip(writeZip(files));
  assert.deepEqual([...back.keys()], ['a.txt', 'audio/x.bin']);
  assert.deepEqual(back.get('audio/x.bin'), files[1]!.data);
});

test('zip: reads deflated archives made by other tools', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'zipt-'));
  const text = 'combobulator '.repeat(500);
  writeFileSync(join(dir, 'patch.json'), text);
  try {
    execFileSync('zip', ['-q', '-9', join(dir, 'b.zip'), 'patch.json'], { cwd: dir });
  } catch {
    return; // no zip tool on this machine
  }
  const files = await readZip(new Uint8Array(readFileSync(join(dir, 'b.zip'))));
  assert.equal(new TextDecoder().decode(files.get('patch.json')), text);
});

test('bundle: patch + audio export, import on another machine restores the file and its references', async () => {
  const src = fakeAssets();
  const audio = new Uint8Array(4000).map((_, i) => (i * 7) & 255);
  const { doc, ref, playId } = await withAudio(src, audio, 'loop.wav');
  const a = setup({ doc, assets: src });
  await a.ctl.init();
  const out = await a.ctl.exportBundle();
  assert.ok(out);
  assert.equal(out.missing, 0);
  assert.match(out.fileName, /\.field\.zip$/);
  const parsed = await readBundle(out.data);
  assert.equal(parsed.assets.length, 1);
  assert.equal(parsed.assets[0]!.fileName, 'loop.wav');
  assert.deepEqual(parsed.assets[0]!.bytes, audio, 'original bytes, unchanged');

  // Another machine: empty library, no audio stored.
  const dst = fakeAssets();
  const b = setup({ assets: dst });
  await b.ctl.init();
  const id = await b.ctl.importFile(out.fileName, out.data);
  assert.ok(id);
  assert.ok(dst.stored.has(ref.id), 'audio stored under the same content ID');
  const play = b.store.getDoc().graph.modules.find((m) => m.id === playId)!;
  assert.equal(play.assets['sample']!.assetId, ref.id, 'the Play module still points at it');
  assert.equal(b.n.list.filter((x) => /not stored/.test(x.text)).length, 0, 'nothing reported missing');
});

test('audio references: a JSON import without the audio keeps the reference and reports it missing', async () => {
  const src = fakeAssets();
  const { doc, ref, playId } = await withAudio(src, new Uint8Array([1, 2, 3, 4, 5, 6]), 'hit.wav');
  const b = setup({ assets: fakeAssets() });
  await b.ctl.init();
  await b.ctl.importFile('p.field.json', new TextEncoder().encode(serializePatch(doc)));
  await settle();
  const got = b.store.getDoc();
  assert.equal(got.assets[0]!.id, ref.id, 'reference kept (relinkable)');
  assert.equal(got.graph.modules.find((m) => m.id === playId)!.assets['sample']!.fileName, 'hit.wav');
  assert.ok(b.n.list.some((x) => x.kind === 'warning' && /hit\.wav/.test(x.text) && /not stored/.test(x.text)));
});

test('bundle: files that are not stored are listed as missing, and the bundle still imports', async () => {
  const doc0 = cmd.insertModule(defaultPatch(R), R, 'play', 0);
  const ref: AssetRef = { id: 'a_0000deadbeef' as AssetId, fileName: 'gone.wav', mimeType: 'audio/wav', byteSize: 10, sampleRate: 48000, channels: 1, frames: 5, durationSec: 0 };
  const doc = cmd.setModuleAsset(doc0.doc, R, doc0.id, 'sample', ref);
  const { data, manifest } = await writeBundle(doc, async () => null, { appVersion: 'test', now: 0 });
  assert.deepEqual(manifest.missing, [{ id: ref.id, fileName: 'gone.wav' }]);
  const r = await readBundle(data);
  assert.ok(r.warnings.some((w) => /gone\.wav/.test(w)));
  assert.equal(parsePatch(r.patchText, R).doc.assets[0]!.id, ref.id);
});

test('unload rescue: unsaved changes copied synchronously on page hide are recovered on the next visit', async () => {
  const kv = memoryBackend();
  let slot: string | null = null;
  const rescue = { get: () => slot, set: (v: string) => void (slot = v), clear: () => void (slot = null) };
  const t = clock();
  const store = new PatchStore(defaultPatch(R));
  const ctl = new LibraryController(store, new PatchLibrary(kv, R, { now: t.now }), kv, R, () => {}, { timers: t, rescue });
  await ctl.init();
  ctl.rescue();
  assert.equal(slot, null, 'nothing to rescue when saved');
  edit(store, -13);
  t.advance(500);
  ctl.rescue(); // page closes before the debounced write
  assert.ok(slot);
  // Next visit (the IndexedDB write never happened).
  const t2 = clock(t.now() + 60_000);
  const store2 = new PatchStore(defaultPatch(R));
  const ctl2 = new LibraryController(store2, new PatchLibrary(kv, R, { now: t2.now }), kv, R, () => {}, { timers: t2, rescue });
  await ctl2.init();
  assert.equal(store2.getDoc().id, store.getDoc().id);
  assert.equal(store2.getDoc().graph.modules[0]!.params['gain'], -13, 'recovered');
  assert.equal(slot, null, 'rescue copy cleared');
});
