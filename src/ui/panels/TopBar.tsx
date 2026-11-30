/** Top bar: transport, status, patch, routing, history, output and safety. */
import { useRef, useSyncExternalStore } from 'react';
import type { PatchDocument } from '../../types/patch.ts';
import type { Actions } from '../../app/actions.ts';
import { engine } from '../../app/engine.ts';
import { notify } from '../notices.ts';
import { MiniOutputMeter } from '../visualization/MiniOutputMeter.tsx';

export function TopBar({
  doc,
  actions,
  canUndo,
  canRedo,
  onToggleEngine,
  engineOpen,
  onToggleHelp,
}: {
  doc: PatchDocument;
  actions: Actions;
  canUndo: boolean;
  canRedo: boolean;
  onToggleEngine: () => void;
  engineOpen: boolean;
  onToggleHelp: () => void;
}) {
  const s = useSyncExternalStore(engine.subscribe, engine.getStatus);
  const fileRef = useRef<HTMLInputElement>(null);
  const running = s.state === 'running';
  const busy = s.state === 'initializing' || s.state === 'stopping';

  return (
    <header className="topbar">
      <div className="tb-group">
        <span className="logo">ATELIER//FIELD</span>
        <button
          type="button"
          className={`transport${running ? ' on' : ''}`}
          disabled={busy}
          data-testid="transport"
          onClick={() => (running ? engine.stop() : engine.start()).catch((e: Error) => notify(e.message, 'error'))}
        >
          {running ? '■ Stop' : '▶ Start audio'}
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
        <button type="button" onClick={actions.newPatch} title="Start a new patch (undoable)">
          New
        </button>
        <button type="button" onClick={actions.exportPatch} title="Download this patch as a .field.json file">
          Export
        </button>
        <button type="button" onClick={() => fileRef.current?.click()} title="Load a .field.json patch file">
          Import
        </button>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void actions.importPatch(f);
            e.target.value = '';
          }}
        />
      </div>

      <div className="tb-group">
        <label className="tb-field" title="Engine bus width: discrete channels, no speaker layout assumed">
          ch
          <select value={doc.audio.channels} onChange={(e) => actions.setChannels(Number(e.target.value))} aria-label="Bus channels">
            {[1, 2, 4, 6, 8, 16].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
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
