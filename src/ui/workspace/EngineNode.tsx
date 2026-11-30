/** Hardware input and output endpoints at either end of the chain. */
import { useSyncExternalStore } from 'react';
import { engine } from '../../app/engine.ts';
import { Port } from './Port.tsx';
import { useWorkspace } from './WorkspaceContext.tsx';
import { notify } from '../notices.ts';

export function EngineNode({ kind }: { kind: 'input' | 'output' }) {
  const ws = useWorkspace();
  const status = useSyncExternalStore(engine.subscribe, engine.getStatus);
  const connected = ws.doc.graph.audio.some((c) => (kind === 'input' ? c.from.kind === 'engine-input' : c.to.kind === 'engine-output'));
  if (kind === 'input') {
    return (
      <div className="io-node in" aria-label="Hardware input">
        <span className="io-label">IN</span>
        <button
          type="button"
          className={`toggle small${status.input.enabled ? ' on' : ''}`}
          aria-pressed={status.input.enabled}
          title={status.input.enabled ? `Input: ${status.input.label ?? 'default'}. Click to disable.` : 'Enable the audio input (microphone or interface). Use headphones when monitoring.'}
          onClick={() => {
            if (status.input.enabled) engine.disableInput();
            else engine.enableInput().catch((e: Error) => notify(`Input: ${e.message}`, 'error'));
          }}
        >
          {status.input.enabled ? 'on' : 'off'}
        </button>
        <div className="io-port">
          <Port endpoint={{ kind: 'engine-input' }} dir="out" label="Hardware input" connected={connected} />
        </div>
      </div>
    );
  }
  return (
    <div className="io-node out" aria-label="Hardware output">
      <div className="io-port">
        <Port endpoint={{ kind: 'engine-output' }} dir="in" label="Output" connected={connected} />
      </div>
      <span className="io-label">OUT</span>
      <span className="io-sub">
        {status.channels}→{status.hardwareOutputChannels}
      </span>
    </div>
  );
}
