/**
 * Text list of every audio connection, with remove buttons: an accessible,
 * keyboard-friendly companion to the wire overlay that is also handy for
 * checking routing at a glance.
 */
import type { AudioEndpoint } from '../../types/graph.ts';
import { isChainEdge } from '../../core/graph/ops.ts';
import { useWorkspace } from './WorkspaceContext.tsx';

export function ConnectionList() {
  const ws = useWorkspace();
  const name = (e: AudioEndpoint) => {
    if (e.kind === 'engine-input') return 'IN';
    if (e.kind === 'engine-output') return 'OUT';
    const m = ws.doc.graph.modules.find((x) => x.id === e.moduleId);
    return m ? m.name : e.moduleId;
  };
  const edges = ws.doc.graph.audio;
  return (
    <details className="connections">
      <summary>
        Connections ({edges.length}) · routing {ws.doc.settings.autoRoute ? 'automatic' : 'manual'}
      </summary>
      <ul>
        {edges.map((c) => (
          <li key={c.id} className={ws.selectedWire === c.id ? 'sel' : ''}>
            <button type="button" className="linkish" onClick={() => ws.setSelectedWire(c.id)}>
              {name(c.from)} → {name(c.to)}
            </button>
            <span className="tag">{isChainEdge(c) ? 'auto' : 'manual'}</span>
            <button type="button" className="icon danger" aria-label={`Remove connection ${name(c.from)} to ${name(c.to)}`} onClick={() => ws.actions.disconnect(c.id)}>
              ×
            </button>
          </li>
        ))}
        {edges.length === 0 && <li className="dim">No connections. Nothing reaches the output.</li>}
      </ul>
    </details>
  );
}
