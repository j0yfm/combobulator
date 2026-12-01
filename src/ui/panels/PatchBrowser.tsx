/**
 * Patch browser (Governing Spec §13): every patch stored in this browser, with
 * create, open, rename, duplicate, delete (with Undo), version history,
 * import (.field.json or .field.zip) and export (JSON, or a bundle with audio).
 * The open patch's description and tags are edited here too.
 */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { PatchId } from '../../types/common.ts';
import type { PatchDocument } from '../../types/patch.ts';
import type { PatchHistoryEntry, PatchSummary } from '../../types/storage.ts';
import type { LibraryController } from '../../app/library.ts';
import { downloadBlob, type Actions } from '../../app/actions.ts';
import { notify } from '../notices.ts';

type HistoryRow = Omit<PatchHistoryEntry, 'json'>;

const REASON: Record<string, string> = {
  save: 'saved',
  autosave: 'autosave',
  'pre-migration': 'before format upgrade',
  'before-restore': 'before a restore',
  import: 'imported',
  deleted: 'before delete',
};

function ago(t: number): string {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
}

async function download(library: LibraryController, id: PatchId | undefined, kind: 'json' | 'zip'): Promise<void> {
  if (kind === 'json') {
    const r = await library.exportJson(id);
    if (r) downloadBlob(new Blob([r.text], { type: 'application/json' }), r.fileName);
    return;
  }
  const r = await library.exportBundle(id);
  if (r) downloadBlob(new Blob([r.data as BlobPart], { type: 'application/zip' }), r.fileName);
}

export function PatchBrowser({ doc, library, actions, onClose }: { doc: PatchDocument; library: LibraryController; actions: Actions; onClose: () => void }) {
  const st = useSyncExternalStore(library.subscribe, library.getStatus);
  const [query, setQuery] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [historyFor, setHistoryFor] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void library.refresh();
  }, [library]);

  useEffect(() => {
    if (!historyFor) return;
    let live = true;
    void library.history(historyFor as PatchId).then((h) => live && setHistory(h));
    return () => {
      live = false;
    };
  }, [historyFor, library, st.patches]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return st.patches;
    return st.patches.filter((p) => p.name.toLowerCase().includes(q) || p.tags.some((t) => t.toLowerCase().includes(q)) || p.description.toLowerCase().includes(q) || p.modules.some((m) => m.includes(q)));
  }, [st.patches, query]);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      notify((e as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const remove = (p: PatchSummary) =>
    run(async () => {
      setConfirmDelete(null);
      const undo = await library.remove(p.id);
      notify(`Deleted "${p.name}"`, 'info', { label: 'Undo', run: () => void undo() });
    });

  return (
    <aside className="side-panel patch-browser" role="dialog" aria-label="Patch browser" data-testid="patch-browser">
      <header className="sp-head">
        <h2>Patches</h2>
        <span className="dim">{st.patches.length} stored in this browser</span>
        <button type="button" className="icon close" aria-label="Close patch browser" onClick={onClose}>
          ×
        </button>
      </header>

      <div className="sp-tools">
        <button type="button" disabled={busy} onClick={() => run(() => library.create())} data-testid="pb-new" title="Create a new patch with the default starting graph and open it">
          New
        </button>
        <button type="button" disabled={busy} onClick={() => fileRef.current?.click()} data-testid="pb-import" title="Add a .field.json patch or a .field.zip bundle (with its audio) to the library">
          Import…
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,.zip,application/json,application/zip"
          hidden
          data-testid="pb-import-input"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void run(async () => library.importFile(f.name, new Uint8Array(await f.arrayBuffer())));
          }}
        />
        <span className="sp-sep" />
        <span className="dim">open patch:</span>
        <button type="button" disabled={busy} onClick={() => run(() => download(library, undefined, 'json'))} title="Download the open patch as a .field.json file (audio files are referenced, not included)">
          Export JSON
        </button>
        <button type="button" disabled={busy} onClick={() => run(() => download(library, undefined, 'zip'))} title="Download the open patch with its audio files as a .field.zip bundle">
          Export + audio
        </button>
      </div>

      <section className="sp-section current-meta">
        <div className="sp-row">
          <b className="grow">{doc.name}</b>
          <span className="dim" title="Revision: increases with every explicit Save">
            rev {doc.meta.revision} · {st.state === 'saved' && st.savedAt ? `saved ${ago(st.savedAt)}` : st.state}
          </span>
        </div>
        <textarea
          className="meta-desc"
          placeholder="Description (notes about this patch)"
          rows={2}
          value={doc.meta.description}
          onChange={(e) => actions.setPatchMeta({ description: e.target.value })}
          onBlur={actions.endGesture}
          aria-label="Patch description"
        />
        <input
          className="meta-tags"
          placeholder="tags, comma separated"
          defaultValue={doc.meta.tags.join(', ')}
          key={`${doc.id}:${doc.meta.tags.join(',')}`}
          onBlur={(e) => actions.setPatchMeta({ tags: e.target.value.split(',') })}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          aria-label="Patch tags"
        />
      </section>

      <input className="pb-search" type="search" placeholder="Search names, tags, modules…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search patches" />

      <ul className="pb-list" data-testid="pb-list">
        {list.map((p) => {
          const current = p.id === st.currentId;
          return (
            <li key={p.id} className={`pb-item${current ? ' current' : ''}`} data-testid="pb-item" data-patch-id={p.id}>
              <div className="sp-row">
                {renaming === p.id ? (
                  <input
                    className="grow"
                    autoFocus
                    defaultValue={p.name}
                    aria-label="New name"
                    onBlur={(e) => {
                      setRenaming(null);
                      if (e.target.value.trim() && e.target.value !== p.name) void run(() => library.rename(p.id, e.target.value));
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                      if (e.key === 'Escape') setRenaming(null);
                    }}
                  />
                ) : (
                  <button type="button" className="pb-name grow" disabled={busy || current} onClick={() => run(() => library.open(p.id))} title={current ? 'This patch is open' : 'Open this patch (the current one is saved first)'}>
                    {current ? '● ' : ''}
                    {p.name}
                  </button>
                )}
                <span className="dim" title={new Date(p.modifiedAt).toLocaleString()}>
                  {ago(p.modifiedAt)}
                </span>
              </div>
              <div className="pb-meta dim">
                {p.modules.length} modules · {p.channels} ch{p.snapshots ? ` · ${p.snapshots} snapshot${p.snapshots > 1 ? 's' : ''}` : ''}
                {p.assets ? ` · ${p.assets} audio file${p.assets > 1 ? 's' : ''}` : ''} · rev {p.revision}
                {p.tags.length ? ` · ${p.tags.map((t) => `#${t}`).join(' ')}` : ''}
              </div>
              {p.description && <div className="pb-desc">{p.description}</div>}
              <div className="pb-actions">
                <button type="button" className="toggle small" disabled={busy} onClick={() => setRenaming(p.id)}>
                  rename
                </button>
                <button type="button" className="toggle small" disabled={busy} onClick={() => run(() => library.duplicate(p.id))} data-testid="pb-duplicate">
                  duplicate
                </button>
                <button type="button" className="toggle small" disabled={busy} onClick={() => run(() => download(library, p.id, 'json'))}>
                  json
                </button>
                <button type="button" className="toggle small" disabled={busy} onClick={() => run(() => download(library, p.id, 'zip'))}>
                  zip
                </button>
                <button type="button" className={`toggle small${historyFor === p.id ? ' on' : ''}`} onClick={() => setHistoryFor((h) => (h === p.id ? null : p.id))} data-testid="pb-history">
                  history
                </button>
                {confirmDelete === p.id ? (
                  <>
                    <button type="button" className="toggle small on warn" onClick={() => void remove(p)} data-testid="pb-confirm-delete">
                      delete “{p.name}”?
                    </button>
                    <button type="button" className="toggle small" onClick={() => setConfirmDelete(null)}>
                      keep
                    </button>
                  </>
                ) : (
                  <button type="button" className="toggle small" disabled={busy} onClick={() => setConfirmDelete(p.id)} data-testid="pb-delete">
                    delete
                  </button>
                )}
              </div>
              {historyFor === p.id && (
                <ul className="pb-history" data-testid="pb-history-list">
                  {history.length === 0 && <li className="dim">No earlier versions yet. Save (Ctrl+S) keeps one; autosave keeps one every 10 minutes.</li>}
                  {history.map((h) => (
                    <li key={h.savedAt} className="sp-row">
                      <span className="grow">
                        {new Date(h.savedAt).toLocaleString()} <span className="dim">· {REASON[h.reason] ?? h.reason} · rev {h.revision}{h.schemaVersion !== doc.schemaVersion ? ` · format ${h.schemaVersion}` : ''}</span>
                      </span>
                      <button type="button" className="toggle small" disabled={busy} onClick={() => run(() => library.restoreVersion(p.id, h.savedAt))} title="Open this version (the version it replaces is kept in history)">
                        restore
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
        {list.length === 0 && <li className="dim">{query ? 'No patches match.' : 'No patches yet.'}</li>}
      </ul>
      <p className="dim sp-foot">
        Patches are stored in this browser and save automatically. To move a patch to another browser or machine, use <b>Export + audio</b> (a .field.zip with the audio files) and import it there. A .field.json refers to audio files by name and content hash; they show as missing until loaded again.
      </p>
    </aside>
  );
}
