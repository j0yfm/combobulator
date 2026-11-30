/**
 * Application shell (Milestone 1B): top bar, module workspace, engine drawer,
 * help and notices. The patch lives in the PatchStore; EngineSync mirrors it
 * into the AudioEngine; the session autosaves to IndexedDB.
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { assets, engine } from './engine.ts';
import { descriptorRegistry } from '../modules/registry.descriptors.ts';
import { PatchStore } from './store/PatchStore.ts';
import { EngineSync } from './store/EngineSync.ts';
import { createActions } from './actions.ts';
import { defaultPatch } from '../core/patch/document.ts';
import { parsePatch } from '../core/patch/serialize.ts';
import { createAutosaver, loadSessionText, requestPersistence } from '../storage/session.ts';
import { notify } from '../ui/notices.ts';
import { TopBar } from '../ui/panels/TopBar.tsx';
import { Workspace } from '../ui/workspace/Workspace.tsx';
import { EnginePanel } from '../ui/panels/EnginePanel.tsx';
import { HelpPanel } from '../ui/panels/HelpPanel.tsx';
import { Notices } from '../ui/panels/Notices.tsx';
import { ErrorBoundary } from '../ui/panels/ErrorBoundary.tsx';

export const store = new PatchStore(defaultPatch(descriptorRegistry));
export const actions = createActions(store, descriptorRegistry, notify, assets);
const sync = new EngineSync(store, engine, { onError: (m) => notify(`Engine: ${m}`, 'error') });

// Debug and smoke-test handles (read-mostly).
// Keep every audio file the patch references loaded in the engine (re-decoded from IndexedDB when needed).
assets.sync(store.getDoc());
store.subscribe(() => assets.sync(store.getDoc()));

Object.assign(globalThis as object, { __atelierStore: store, __atelierActions: actions, __atelierSync: sync, __atelierAssets: assets });

export function App() {
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [engineOpen, setEngineOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [restored, setRestored] = useState(false);

  // Restore the previous session once, then autosave every change.
  useEffect(() => {
    let cancelled = false;
    loadSessionText()
      .then((text) => {
        if (cancelled || !text) return;
        const { doc, warnings } = parsePatch(text, descriptorRegistry);
        store.load(doc);
        warnings.forEach((w) => notify(w, 'warning'));
      })
      .catch((e: Error) => notify(`Could not restore the previous session: ${e.message}`, 'warning'))
      .finally(() => !cancelled && setRestored(true));
    return () => {
      cancelled = true;
    };
  }, []);
  const autosave = useMemo(() => createAutosaver(), []);
  useEffect(() => {
    if (restored) autosave(snap.doc);
  }, [snap.doc, restored, autosave]);
  useEffect(() => {
    void requestPersistence();
  }, []);

  // Global keys: Esc = panic (always), undo/redo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        engine.panic();
        return;
      }
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      if (typing) return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
      } else if (mod && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        store.redo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="app">
      <TopBar
        doc={snap.doc}
        actions={actions}
        canUndo={snap.canUndo}
        canRedo={snap.canRedo}
        engineOpen={engineOpen}
        onToggleEngine={() => setEngineOpen((o) => !o)}
        onToggleHelp={() => setHelpOpen((o) => !o)}
      />
      {engineOpen && <EnginePanel />}
      <main className="main">
        <ErrorBoundary>
          <Workspace doc={snap.doc} registry={descriptorRegistry} actions={actions} />
        </ErrorBoundary>
      </main>
      {helpOpen && <HelpPanel onClose={() => setHelpOpen(false)} />}
      <Notices />
    </div>
  );
}
