/** Top bar: transport, status, patch (name, save state, browser, states), routing, history, output and safety. */
import { useSyncExternalStore } from 'react';
import type { PatchDocument } from '../../types/patch.ts';
import type { Actions } from '../../app/actions.ts';
import { engine } from '../../app/engine.ts';
import { notify } from '../notices.ts';
import { MiniOutputMeter } from '../visualization/MiniOutputMeter.tsx';
import type { LibraryController } from '../../app/library.ts';
import type { MorphController } from '../../app/morph.ts';
import type { RecorderController } from '../../app/recorder.ts';
import { RecIndicator } from './RecIndicator.tsx';

export type SidePanel = 'patches' | 'states' | 'channels' | 'audio';

const SAVE_LABEL = { loading: 'opening…', saved: 'saved', unsaved: 'unsaved', saving: 'saving…', error: 'not saved' } as const;

export function TopBar({
  doc,
  actions,
  canUndo,
  canRedo,
  onToggleEngine,
  engineOpen,
  onToggleHelp,
  library,
  morph,
  recorder,
  panel,
  onPanel,
}: {
  doc: PatchDocument;
  actions: Actions;
  canUndo: boolean;
  canRedo: boolean;
  onToggleEngine: () => void;
  engineOpen: boolean;
  onToggleHelp: () => void;
  library: LibraryController;
  morph: MorphController;
  recorder: RecorderController;
  panel: SidePanel | null;
  onPanel: (p: SidePanel) => void;
}) {
  const s = useSyncExternalStore(engine.subscribe, engine.getStatus);
  const lib = useSyncExternalStore(library.subscribe, library.getStatus);
  const mo = useSyncExternalStore(morph.subscribe, morph.getStatus);
  const running = s.state === 'running';
  const busy = s.state === 'initializing' || s.state === 'stopping';

  return (
    <header className="topbar">
      <div className="tb-group">
        <span className="logo">COMBOBULATOR</span>
        <button
          type="button"
          className={`transport${running ? ' on' : ''}`}
          disabled={busy}
          data-testid="transport"
          title={s.state === 'suspended' ? 'The browser paused audio (another app, a device change or power saving). Click to resume.' : running ? 'Fade out and stop (Space)' : 'Start the audio engine (Space)'}
          onClick={() => (running ? engine.stop() : engine.start()).catch((e: Error) => notify(e.message, 'error'))}
        >
          {running ? '■ Stop' : s.state === 'suspended' ? '▶ Resume audio' : '▶ Start audio'}
        </button>
        <span className={`state state-${s.state}`} data-testid="engine-state" title={s.lastError ?? undefined}>
          {s.state}
        </span>
        <span className="dim" title="Engine CPU load (coarse estimate)">
          {s.sampleRate ? `${(s.sampleRate / 1000).toFixed(1)}k · ` : ''}cpu {(s.cpuLoad * 100).toFixed(0)}%
        </span>
      </div>

      <div className="tb-group">
        <input
          className="patch-name"
          aria-label="Patch name"
          value={doc.name}
          onChange={(e) => actions.renamePatch(e.target.value)}
          onBlur={actions.endGesture}
        />
        <button type="button" onClick={actions.undo} disabled={!canUndo} title="Undo (Ctrl+Z)" aria-label="Undo">
          ↶
        </button>
        <button type="button" onClick={actions.redo} disabled={!canRedo} title="Redo (Ctrl+Shift+Z or Ctrl+Y)" aria-label="Redo">
          ↷
        </button>
        <span
          className={`save-state save-${lib.state}`}
          data-testid="save-state"
          title={lib.state === 'error' ? `Not saved: ${lib.error ?? ''}. Use Export in Patches to keep a copy.` : lib.savedAt ? `Saved in this browser at ${new Date(lib.savedAt).toLocaleTimeString()}. Changes save automatically.` : 'Changes save automatically'}
        >
          {SAVE_LABEL[lib.state]}
        </span>
        <button type="button" onClick={() => void library.save()} title="Save now and keep a version in this patch's history (Ctrl+S)" data-testid="save">
          Save
        </button>
        <button type="button" className={`toggle${panel === 'patches' ? ' on' : ''}`} aria-pressed={panel === 'patches'} onClick={() => onPanel('patches')} data-testid="open-patches" title="Patch browser: open, create, rename, duplicate, delete, import and export patches">
          Patches
        </button>
        <button type="button" className={`toggle${panel === 'states' ? ' on' : ''}`} aria-pressed={panel === 'states'} onClick={() => onPanel('states')} data-testid="open-states" title="Snapshots, morphing and randomisation">
          States{mo.running ? ` ◐ ${Math.round(mo.position * 100)}%` : ''}
        </button>
        <RecIndicator recorder={recorder} onOpen={() => onPanel('audio')} />
        <button type="button" className={`toggle${panel === 'audio' ? ' on' : ''}`} aria-pressed={panel === 'audio'} onClick={() => onPanel('audio')} data-testid="open-audio" title="Recordings and audio files">
          Audio
        </button>
      </div>

      <div className="tb-group">
        <label className="tb-field" title="Engine bus width: discrete channels, no speaker layout assumed">
          ch
          <select value={doc.audio.channels} onChange={(e) => actions.setChannels(Number(e.target.value))} aria-label="Bus channels">
            {[...new Set([1, 2, 4, 6, 8, 16, 24, 32, doc.audio.channels])].sort((a, b) => a - b).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <button type="button" className={`toggle${panel === 'channels' ? ' on' : ''}`} aria-pressed={panel === 'channels'} onClick={() => onPanel('channels')} data-testid="open-channels" title="Channels: bus width, outputs, mapping, labels and activity">
          {doc.audio.channels}→{s.hardwareOutputChannels}
        </button>
        <button
          type="button"
          className={`toggle${doc.settings.autoRoute ? ' on' : ''}`}
          aria-pressed={doc.settings.autoRoute}
          title={
            doc.settings.autoRoute
              ? 'Automatic routing: modules connect left to right. Manual connections are kept alongside. Click for manual routing.'
              : 'Manual routing: you make every connection. Click to rebuild the left-to-right chain automatically.'
          }
          onClick={() => actions.setAutoRoute(!doc.settings.autoRoute)}
        >
          auto-route
        </button>
      </div>

      <div className="tb-group">
        <label className="tb-field" title="Master output gain (double-click resets)">
          out
          <input
            type="range"
            min={-48}
            max={6}
            step={0.5}
            value={s.output.gainDb}
            aria-label="Master gain"
            aria-valuetext={`${s.output.gainDb.toFixed(1)} dB`}
            onChange={(e) => engine.setOutput({ gainDb: Number(e.target.value) })}
            onDoubleClick={() => engine.setOutput({ gainDb: 0 })}
          />
          <span className="num">{s.output.gainDb.toFixed(1)}</span>
        </label>
        <MiniOutputMeter />
        <button type="button" className={`toggle${s.output.mute ? ' on warn' : ''}`} aria-pressed={s.output.mute} onClick={() => engine.setOutput({ mute: !s.output.mute })}>
          mute
        </button>
        {s.panic ? (
          <button type="button" className="panic active" data-testid="panic-release" onClick={() => engine.releasePanic()}>
            release
          </button>
        ) : (
          <button type="button" className="panic" data-testid="panic" title="Silence immediately (Esc)" onClick={() => engine.panic()}>
            PANIC
          </button>
        )}
        <button type="button" className={`toggle${engineOpen ? ' on' : ''}`} aria-pressed={engineOpen} onClick={onToggleEngine} title="Engine details, devices and safety settings">
          engine
        </button>
        <button type="button" onClick={onToggleHelp} title="Shortcuts and help" aria-label="Help">
          ?
        </button>
      </div>
    </header>
  );
}
