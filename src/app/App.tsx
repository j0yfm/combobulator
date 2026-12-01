/**
 * Application shell (Milestone 1B): top bar, module workspace, engine drawer,
 * help and notices. The patch lives in the PatchStore; EngineSync mirrors it
 * into the AudioEngine; the session autosaves to IndexedDB.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { assets, engine } from './engine.ts';
import { descriptorRegistry } from '../modules/registry.descriptors.ts';
import { PatchStore } from './store/PatchStore.ts';
import { EngineSync } from './store/EngineSync.ts';
import { createActions } from './actions.ts';
import { defaultPatch } from '../core/patch/document.ts';
import { requestPersistence } from '../storage/session.ts';
import { idbBackend } from '../storage/idb.ts';
import { PatchLibrary } from '../storage/library.ts';
import { LibraryController } from './library.ts';
import { RecorderController } from './recorder.ts';
import { RecordingLibrary } from '../storage/recordings.ts';
import { MorphController } from './morph.ts';
import { notify } from '../ui/notices.ts';
import { TopBar, type SidePanel } from '../ui/panels/TopBar.tsx';
import { ChannelsPanel } from '../ui/panels/ChannelsPanel.tsx';
import { AudioPanel } from '../ui/panels/AudioPanel.tsx';
import { Workspace } from '../ui/workspace/Workspace.tsx';
import { EnginePanel } from '../ui/panels/EnginePanel.tsx';
import { HelpPanel } from '../ui/panels/HelpPanel.tsx';
import { PatchBrowser } from '../ui/panels/PatchBrowser.tsx';
import { StatesPanel } from '../ui/panels/StatesPanel.tsx';
import { Notices } from '../ui/panels/Notices.tsx';
import { ErrorBoundary } from '../ui/panels/ErrorBoundary.tsx';

export const store = new PatchStore(defaultPatch(descriptorRegistry));
export const actions = createActions(store, descriptorRegistry, notify, assets);
const sync = new EngineSync(store, engine, { onError: (m) => notify(`Engine: ${m}`, 'error') });
const RESCUE_KEY = 'combobulator.rescue';
const rescueStore = {
  get: () => (typeof localStorage !== 'undefined' ? localStorage.getItem(RESCUE_KEY) : null),
  set: (v: string) => localStorage.setItem(RESCUE_KEY, v),
  clear: () => {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(RESCUE_KEY);
  },
};
export const library = new LibraryController(store, new PatchLibrary(idbBackend, descriptorRegistry), idbBackend, descriptorRegistry, notify, { assets, rescue: rescueStore });
export const morph = new MorphController(store, descriptorRegistry, notify);
export const recorder = new RecorderController(
  engine,
  new RecordingLibrary(idbBackend),
  {
    patch: () => {
      const d = store.getDoc();
      return { id: d.id, name: d.name, channels: d.audio.channels, moduleName: (id: string) => d.graph.modules.find((m) => m.id === id)?.name };
    },
    importAudio: (bytes, name) => assets.importBytes(bytes, name, 'audio/wav'),
    isAssetStored: (id) => assets.isStored(id),
    freeBytes: async () => {
      const e = await navigator.storage?.estimate?.();
      return e && typeof e.quota === 'number' && typeof e.usage === 'number' ? Math.max(0, e.quota - e.usage) : null;
    },
  },
  notify,
);

// Debug and smoke-test handles (read-mostly).
// Keep every audio file the patch references loaded in the engine (re-decoded from IndexedDB when needed).
assets.sync(store.getDoc());
store.subscribe(() => assets.sync(store.getDoc()));

Object.assign(globalThis as object, { __atelierStore: store, __atelierActions: actions, __atelierSync: sync, __atelierAssets: assets, __atelierLibrary: library, __atelierMorph: morph, __atelierRecorder: recorder });

export function App() {
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [engineOpen, setEngineOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [panel, setPanel] = useState<SidePanel | null>(null);

  // Open the library (restores the patch used last time), then autosave every change.
  useEffect(() => {
    void library.init();
    void recorder.init();
    void requestPersistence();
    const flush = () => {
      library.rescue();
      void library.flush();
    };
    const onVis = () => document.visibilityState === 'hidden' && flush();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, []);

  // Global keys: Esc = panic (always), undo/redo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        engine.panic();
        morph.stop();
        return;
      }
      const t = e.target as HTMLElement | null;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
      if (typing) return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod && e.shiftKey && e.key.toLowerCase() === 'r') {
        // Shift+R: start or stop recording.
        e.preventDefault();
        const rs = recorder.getStatus().state;
        if (rs === 'idle') void recorder.start();
        else if (rs === 'recording' || rs === 'paused') void recorder.stop();
        return;
      }
      // Space: start/stop audio, unless a control has focus (Space operates that control).
      const onControl = t && t.closest('button, a, select, summary, [role=slider], [role=button], [role=tab], [role=switch], [role=option]');
      if (!mod && !e.altKey && e.key === ' ' && !onControl && !e.repeat) {
        e.preventDefault();
        const st = engine.getStatus().state;
        if (st === 'initializing' || st === 'stopping') return;
        void (st === 'running' ? engine.stop() : engine.start()).catch((err: Error) => notify(err.message, 'error'));
        return;
      }
      // ?: open or close the help panel.
      if (!mod && e.key === '?' && !onControl) {
        e.preventDefault();
        setHelpOpen((o) => !o);
        return;
      }
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void library.save();
        return;
      }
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
        library={library}
        morph={morph}
        recorder={recorder}
        panel={panel}
        onPanel={(p) => setPanel((cur) => (cur === p ? null : p))}
      />
      {engineOpen && <EnginePanel />}
      <main className="main">
        <ErrorBoundary>
          <Workspace doc={snap.doc} registry={descriptorRegistry} actions={actions} />
        </ErrorBoundary>
      </main>
      {panel === 'patches' && <PatchBrowser doc={snap.doc} library={library} actions={actions} onClose={() => setPanel(null)} />}
      {panel === 'audio' && <AudioPanel doc={snap.doc} recorder={recorder} assets={assets} library={library} actions={actions} onClose={() => setPanel(null)} />}
      {panel === 'channels' && <ChannelsPanel doc={snap.doc} engine={engine} actions={actions} onClose={() => setPanel(null)} />}
      {panel === 'states' && <StatesPanel doc={snap.doc} registry={descriptorRegistry} actions={actions} morph={morph} library={library} onClose={() => setPanel(null)} />}
      {helpOpen && <HelpPanel onClose={() => setHelpOpen(false)} />}
      <Notices />
    </div>
  );
}
