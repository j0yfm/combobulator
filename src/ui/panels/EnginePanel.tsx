/** Engine drawer: status details, lifecycle controls, safety settings, devices and meters (the M1A bench, condensed). */
import { useState, useSyncExternalStore } from 'react';
import { engine } from '../../app/engine.ts';
import { LevelMeters } from '../visualization/LevelMeters.tsx';
import { notify } from '../notices.ts';

export function EnginePanel() {
  const s = useSyncExternalStore(engine.subscribe, engine.getStatus);
  const [devices, setDevices] = useState<{ inputs: Array<{ id: string; label: string }>; outputs: Array<{ id: string; label: string }> }>({ inputs: [], outputs: [] });
  const live = !['uninitialized', 'closed', 'error', 'initializing'].includes(s.state);
  const run = (p: Promise<unknown>) => p.catch((e: Error) => notify(e.message, 'error'));

  return (
    <aside className="engine-panel" aria-label="Engine">
      <div className="ep-col">
        <dl className="status">
          <dt>State</dt>
          <dd className={`state-${s.state}`}>{s.state}</dd>
          <dt>Sample rate</dt>
          <dd>{s.sampleRate ? `${s.sampleRate} Hz` : '—'}</dd>
          <dt>Latency</dt>
          <dd>{s.baseLatencyMs !== null ? `base ${s.baseLatencyMs.toFixed(1)} ms` : '—'}{s.outputLatencyMs ? ` · out ${s.outputLatencyMs.toFixed(1)} ms` : ''}</dd>
          <dt>Channels</dt>
          <dd>bus {s.channels} → hardware {s.hardwareOutputChannels}{s.maxHardwareChannels ? ` (max ${s.maxHardwareChannels})` : ''}</dd>
          <dt>Graph</dt>
          <dd>revision {s.revision} · applied {s.appliedRevision}</dd>
          <dt>CPU</dt>
          <dd>{(s.cpuLoad * 100).toFixed(1)}% avg · {(s.cpuPeak * 100).toFixed(1)}% peak{s.highResTimer === false ? ' (coarse)' : ''}</dd>
          {s.lastError && (<><dt>Error</dt><dd className="err">{s.lastError}</dd></>)}
          {s.faults.length > 0 && (<><dt>Faults</dt><dd className="err">{s.faults.map((f) => `${f.moduleId}: ${f.message}`).join(' · ')}</dd></>)}
        </dl>
        <div className="row">
          <button type="button" disabled={s.state !== 'running'} onClick={() => run(engine.suspend())}>Suspend</button>
          <button type="button" disabled={s.state !== 'suspended'} onClick={() => run(engine.resume())}>Resume</button>
          <button type="button" disabled={!live} onClick={() => run(engine.shutdown())}>Shut down</button>
        </div>
      </div>
      <div className="ep-col">
        <div className="row">
          <label><input type="checkbox" checked={s.output.limiter.enabled} onChange={(e) => engine.setOutput({ limiter: { ...s.output.limiter, enabled: e.target.checked } })} /> Limiter</label>
          <label><input type="checkbox" checked={s.output.dcBlock} onChange={(e) => engine.setOutput({ dcBlock: e.target.checked })} /> DC block</label>
        </div>
        <label className="tb-field">
          ceiling
          <input type="range" min={-24} max={0} step={0.5} value={s.output.limiter.ceilingDb} onChange={(e) => engine.setOutput({ limiter: { ...s.output.limiter, ceilingDb: Number(e.target.value) } })} />
          <span className="num">{s.output.limiter.ceilingDb.toFixed(1)} dBFS</span>
        </label>
        <LevelMeters engine={engine} source="out" label="Output (post-protection)" />
        <LevelMeters engine={engine} source="in" label="Input" />
      </div>
      <div className="ep-col">
        <button type="button" disabled={!live} onClick={() => run(engine.listDevices().then(setDevices))}>List devices</button>
        {devices.inputs.length > 0 && (
          <label className="tb-field">
            input
            <select defaultValue="" onChange={(e) => run(engine.enableInput(e.target.value))}>
              <option value="" disabled>choose…</option>
              {devices.inputs.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
            </select>
          </label>
        )}
        {s.sinkSelectionSupported && devices.outputs.length > 0 && (
          <label className="tb-field">
            output
            <select defaultValue="" onChange={(e) => run(engine.setOutputDevice(e.target.value))}>
              <option value="" disabled>choose…</option>
              {devices.outputs.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
            </select>
          </label>
        )}
        {s.input.error && <p className="err">Input: {s.input.error}</p>}
        <p className="dim">To monitor the input, connect IN to a module or to OUT. Use headphones to avoid feedback.</p>
      </div>
    </aside>
  );
}
