/**
 * The module chain workspace (Governing Spec §16, §18): IN node, cards with
 * insert slots between them, OUT node, and the wire overlay. It owns the
 * connection gestures:
 *   drag    press on a port, release over another port
 *   click   click a port (it stays "pending"), then click the target; click empty space to cancel
 * Valid targets are computed once per gesture with the same validation the
 * store uses, so the highlight always matches what will be accepted.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AudioConnectionId, ModuleId } from '../../types/common.ts';
import type { PatchDocument } from '../../types/patch.ts';
import type { DescriptorRegistry } from '../../core/graph/registry.ts';
import type { Actions } from '../../app/actions.ts';
import { canConnect } from '../../core/patch/commands.ts';
import { WorkspaceContext, type ConnectState, type WorkspaceCtx } from './WorkspaceContext.tsx';
import { ModuleCard } from './ModuleCard.tsx';
import { InsertSlot } from './InsertSlot.tsx';
import { EngineNode } from './EngineNode.tsx';
import { WireLayer } from './WireLayer.tsx';
import { ModUiContext } from '../modulation/ModContext.ts';
import { useModulationUi } from '../modulation/useModulationUi.ts';
import { ModWireLayer } from '../modulation/ModWireLayer.tsx';
import { ModEditor } from '../modulation/ModEditor.tsx';
import { ConnectionList } from './ConnectionList.tsx';
import { orient, parsePortKey, type PortRef } from './ports.ts';

export function Workspace({ doc, registry, actions }: { doc: PatchDocument; registry: DescriptorRegistry; actions: Actions }) {
  const chainRef = useRef<HTMLDivElement | null>(null);
  // The wire layer needs the element itself (a ref isn't attached yet when child layout effects run).
  const [chainEl, setChainEl] = useState<HTMLDivElement | null>(null);
  // Stable callback ref: an inline one is detached and re-attached on every render,
  // which briefly set the container to null and re-ran both wire layers (M8).
  const chainCallbackRef = useCallback((el: HTMLDivElement | null) => {
    chainRef.current = el;
    setChainEl(el);
  }, []);
  const [connecting, setConnecting] = useState<ConnectState | null>(null);
  const [selectedWire, setSelectedWire] = useState<AudioConnectionId | null>(null);
  const [selectedModule, setSelectedModule] = useState<ModuleId | null>(null);
  const [layoutVersion, setLayoutVersion] = useState(0);
  const docRef = useRef(doc);
  docRef.current = doc;
  const modUi = useModulationUi(doc, registry, actions);
  const assigningName = modUi.assigning ? doc.graph.modules.find((m) => m.id === modUi.assigning)?.name : null;
  const hasModulation = doc.graph.modulation.length > 0;

  const computeValidity = useCallback(
    (from: PortRef) => {
      const map = new Map<string, { ok: boolean; message?: string }>();
      chainRef.current?.querySelectorAll<HTMLElement>('[data-port]').forEach((el) => {
        const p = parsePortKey(el.dataset['port']!);
        if (!p || p.key === from.key) return;
        const pair = orient(from, p);
        if (!pair) {
          map.set(p.key, { ok: false, message: from.dir === 'out' ? 'Outputs connect to inputs' : 'Inputs connect to outputs' });
          return;
        }
        const r = canConnect(docRef.current, registry, pair.from, pair.to);
        map.set(p.key, r.ok ? { ok: true } : { ok: false, message: r.message });
      });
      return map;
    },
    [registry],
  );

  const complete = useCallback(
    (from: PortRef, targetKey: string | null) => {
      const target = targetKey ? parsePortKey(targetKey) : null;
      if (!target || target.key === from.key) return false;
      const pair = orient(from, target);
      if (!pair) return false;
      return actions.connect(pair.from, pair.to);
    },
    [actions],
  );

  const beginConnect = useCallback(
    (port: PortRef, e: React.PointerEvent | null) => {
      setSelectedWire(null);
      // Second click of click-to-connect.
      if (connecting?.mode === 'pending') {
        if (connecting.from.key !== port.key) complete(connecting.from, port.key);
        setConnecting(null);
        return;
      }
      const validity = computeValidity(port);
      if (!e) {
        setConnecting({ from: port, x: 0, y: 0, mode: 'pending', validity });
        return;
      }
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const start = { x: e.clientX, y: e.clientY };
      let moved = false;
      setConnecting({ from: port, x: e.clientX, y: e.clientY, mode: 'drag', validity });
      const move = (ev: PointerEvent) => {
        if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 5) moved = true;
        setConnecting((c) => (c ? { ...c, x: ev.clientX, y: ev.clientY } : c));
      };
      const up = (ev: PointerEvent) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        if (!moved) {
          // A click: switch to pending click-to-connect mode.
          setConnecting({ from: port, x: 0, y: 0, mode: 'pending', validity });
          return;
        }
        const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('[data-port]');
        complete(port, el?.dataset['port'] ?? null);
        setConnecting(null);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    },
    [connecting, complete, computeValidity],
  );

  // Keyboard shortcuts scoped to the workspace selection.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      if (e.key === 'Escape') {
        setConnecting(null); // panic is handled globally as well
        setSelectedWire(null);
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedWire) {
          e.preventDefault();
          actions.disconnect(selectedWire);
          setSelectedWire(null);
        } else if (selectedModule && t?.classList.contains('card')) {
          e.preventDefault();
          actions.remove(selectedModule);
          setSelectedModule(null);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && selectedModule) {
        e.preventDefault();
        const id = actions.duplicate(selectedModule);
        if (id) setSelectedModule(id);
      } else if (e.key.toLowerCase() === 'b' && !e.ctrlKey && !e.metaKey && selectedModule && t?.classList.contains('card')) {
        const m = docRef.current.graph.modules.find((x) => x.id === selectedModule);
        if (m) actions.setBypass(selectedModule, !m.bypass);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [actions, selectedWire, selectedModule]);

  const ctx: WorkspaceCtx = useMemo(
    () => ({
      doc,
      registry,
      actions,
      connecting,
      beginConnect,
      selectedWire,
      setSelectedWire,
      selectedModule,
      setSelectedModule,
      layoutVersion,
      bumpLayout: () => setLayoutVersion((v) => v + 1),
    }),
    [doc, registry, actions, connecting, beginConnect, selectedWire, selectedModule, layoutVersion],
  );

  const mods = doc.graph.modules;
  return (
    <WorkspaceContext.Provider value={ctx}>
     <ModUiContext.Provider value={modUi}>
      <div
        className={`workspace${connecting ? ' connecting' : ''}${modUi.assigning || modUi.dragging ? ' mod-assigning' : ''}`}
        onPointerDown={(e) => {
          if (e.target === e.currentTarget || (e.target as HTMLElement).classList.contains('chain')) {
            setConnecting((c) => (c?.mode === 'pending' ? null : c));
            setSelectedWire(null);
          }
        }}
      >
        {assigningName && (
          <p className="connect-hint mod-hint" role="status" style={{ ['--mod-color' as string]: modUi.colorOf(modUi.assigning!) }}>
            Modulating from <strong>{assigningName}</strong>: click highlighted controls on any card (each gets its own instance).{' '}
            <button type="button" className="toggle small on" onClick={modUi.stopAssign}>
              Done
            </button>
          </p>
        )}
        {hasModulation && (
          <button type="button" className={`toggle small mod-showall${modUi.showAll ? ' on' : ''}`} aria-pressed={modUi.showAll} onClick={() => modUi.setShowAll(!modUi.showAll)} title="Show every modulation line (otherwise only the modulator under the pointer or selected)">
            ◈ Show all modulation
          </button>
        )}
        {connecting?.mode === 'pending' && (
          <p className="connect-hint" role="status">
            Choose a highlighted port to connect, or click empty space to cancel.
          </p>
        )}
        <div
          className="chain"
          ref={chainCallbackRef}
        >
          <EngineNode kind="input" />
          <InsertSlot index={0} />
          {mods.map((m, i) => (
            <div className="card-wrap" key={m.id}>
              <ModuleCard module={m} index={i} total={mods.length} />
              <InsertSlot index={i + 1} />
            </div>
          ))}
          {mods.length === 0 && <p className="empty-hint">Press + to insert a generator such as Gen.</p>}
          <EngineNode kind="output" />
          <WireLayer container={chainEl} />
          <ModWireLayer ui={modUi} container={chainEl} />
        </div>
        <ConnectionList />
        {modUi.editor && <ModEditor ui={modUi} />}
      </div>
     </ModUiContext.Provider>
    </WorkspaceContext.Provider>
  );
}
