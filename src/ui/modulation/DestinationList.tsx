/**
 * A modulator's destinations: every connection from it, with a live output
 * meter, an amount fader and a click-through to the connection editor.
 * Inactive connections (parameter gone, for example) are listed with the reason.
 */
import { useRef } from 'react';
import type { ModuleId } from '../../types/common.ts';
import { layoutFor } from '../../core/graph/registry.ts';
import { continuousParam } from '../../core/parameters/spec.ts';
import { Fader } from '../controls/Fader.tsx';
import { useFrame } from '../raf.ts';
import { engine } from '../../app/engine.ts';
import { useWorkspace } from '../workspace/WorkspaceContext.tsx';
import { useModUi } from './ModContext.ts';

const AMOUNT = continuousParam({ id: 'amount', label: 'Amt', min: -1, max: 1, default: 0.5, precision: 2, display: 'percent', description: 'Amount of this connection' });

export function DestinationList({ sourceId }: { sourceId: ModuleId }) {
  const ws = useWorkspace();
  const ui = useModUi();
  const meters = useRef(new Map<string, HTMLSpanElement>());
  useFrame(() => {
    for (const [id, el] of meters.current) {
      const x = Math.max(-1, Math.min(1, engine.getModConnValue(id) ?? 0));
      el.style.left = x < 0 ? `${50 + x * 50}%` : '50%';
      el.style.width = `${Math.abs(x) * 50}%`;
    }
  });
  if (!ui) return null;
  const conns = ws.doc.graph.modulation.filter((c) => c.sourceId === sourceId);
  const color = ui.colorOf(sourceId);
  const label = (moduleId: string, paramId: string) => {
    const m = ws.doc.graph.modules.find((x) => x.id === moduleId);
    const d = m && ws.registry.get(m.type);
    const s = m && d ? layoutFor(d, m.config).specs.find((p) => p.id === paramId) : undefined;
    return `${m?.name ?? moduleId} › ${s ? `${s.group ? `${s.group} ` : ''}${s.label}` : paramId}`;
  };
  return (
    <div className="dest-list" style={{ ['--mod-color' as string]: color }}>
      <div className="dest-head">
        <span>
          Destinations <span className="dim">({conns.length})</span>
        </span>
        <button
          type="button"
          className={`toggle small${ui.assigning === sourceId ? ' on' : ''}`}
          onClick={() => ui.toggleAssign(sourceId)}
          title="Click parameters on any card to modulate them; or drag the ◎ handle onto a control"
        >
          {ui.assigning === sourceId ? 'Done' : '+ Assign'}
        </button>
      </div>
      {conns.length === 0 && <p className="dim small">Drag ◎ onto any control, or press Assign and click controls. Each destination gets its own independent instance.</p>}
      {conns.map((c) => {
        const problem = ui.inactive.get(c.id);
        return (
          <div key={c.id} className={`dest-row${c.enabled ? '' : ' off'}${problem ? ' bad' : ''}`} title={problem ? `Inactive: ${problem}` : undefined}>
            <button type="button" className="linkish dest-name" onClick={(e) => ui.openEditor(c.target.moduleId as ModuleId, c.target.paramId, e.currentTarget, c.id)}>
              {problem ? '⚠ ' : ''}
              {label(c.target.moduleId, c.target.paramId)}
            </button>
            <span className="mod-meter">
              <span
                ref={(el) => {
                  if (el) meters.current.set(c.id, el);
                  else meters.current.delete(c.id);
                }}
              />
            </span>
            <Fader spec={AMOUNT} value={c.amount} onChange={(v) => ws.actions.updateModulation(c.id, { amount: v })} onGestureEnd={ws.actions.endGesture} />
          </div>
        );
      })}
    </div>
  );
}
