/** Builds the ModUi state for the workspace (assignment, dragging, editor, highlighting). */
import { useCallback, useMemo, useRef, useState } from 'react';
import type { ModConnectionId, ModuleId } from '../../types/common.ts';
import type { PatchDocument } from '../../types/patch.ts';
import type { ModConnection, ModPolarity } from '../../types/modulation.ts';
import type { DescriptorRegistry } from '../../core/graph/registry.ts';
import type { Actions } from '../../app/actions.ts';
import { createModConnection } from '../../core/modulation/connection.ts';
import { inactiveModConnections, validateModConnection } from '../../core/modulation/graph.ts';
import { MOD_COLORS, type ModEditorTarget, type ModUi } from './ModContext.ts';

export function useModulationUi(doc: PatchDocument, registry: DescriptorRegistry, actions: Actions): ModUi {
  const [assigning, setAssigning] = useState<ModuleId | null>(null);
  const [dragging, setDragging] = useState<ModUi['dragging']>(null);
  const [hoverSource, setHoverSource] = useState<ModuleId | null>(null);
  const [editor, setEditor] = useState<ModEditorTarget | null>(null);
  const [showAll, setShowAll] = useState(false);
  const docRef = useRef(doc);
  docRef.current = doc;

  const inactive = useMemo(() => inactiveModConnections(doc.graph, registry), [doc.graph, registry]);
  const byTarget = useMemo(() => {
    const m = new Map<string, ModConnection[]>();
    for (const c of doc.graph.modulation) {
      const k = `${c.target.moduleId}|${c.target.paramId}`;
      m.set(k, [...(m.get(k) ?? []), c]);
    }
    return m;
  }, [doc.graph.modulation]);
  const colors = useMemo(() => {
    const m = new Map<string, string>();
    doc.graph.modules.filter((x) => registry.get(x.type)?.category === 'modulator').forEach((x, i) => m.set(x.id, MOD_COLORS[i % MOD_COLORS.length]!));
    return m;
  }, [doc.graph.modules, registry]);
  const polarity = useMemo(() => {
    const m = new Map<string, ModPolarity>();
    for (const x of doc.graph.modules) {
      const d = registry.get(x.type);
      if (d?.category !== 'modulator') continue;
      const out = d.modOutputs[0];
      const pp = out?.polarityParam;
      m.set(x.id, pp ? ((x.params[pp] ?? 0) >= 0.5 ? 'bipolar' : 'unipolar') : (out?.polarity ?? 'bipolar'));
    }
    return m;
  }, [doc.graph.modules, registry]);

  const validity = useCallback(
    (moduleId: ModuleId, paramId: string) => {
      const src = assigning ?? dragging?.sourceId;
      if (!src) return { ok: false, message: 'No modulator selected' };
      const probe = createModConnection('probe' as ModConnectionId, src, { moduleId, paramId: paramId as never }, 0);
      const v = validateModConnection(docRef.current.graph, registry, probe);
      return v.ok ? { ok: true } : { ok: false, message: v.message };
    },
    [assigning, dragging?.sourceId, registry],
  );

  const assignFrom = useCallback(
    (src: ModuleId, moduleId: ModuleId, paramId: string) => {
      actions.addModulation(src, { moduleId, paramId: paramId as never });
    },
    [actions],
  );

  const beginSourceDrag = useCallback(
    (sourceId: ModuleId, e: React.PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const start = { x: e.clientX, y: e.clientY };
      let moved = false;
      const move = (ev: PointerEvent) => {
        if (!moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 5) moved = true;
        if (moved) setDragging({ sourceId, x: ev.clientX, y: ev.clientY });
      };
      const up = (ev: PointerEvent) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        setDragging(null);
        if (!moved) {
          setAssigning((a) => (a === sourceId ? null : sourceId));
          return;
        }
        const el = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>('[data-mod-target]');
        const key = el?.dataset['modTarget'];
        if (key) {
          const [moduleId, paramId] = key.split('|') as [ModuleId, string];
          assignFrom(sourceId, moduleId, paramId);
        }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    },
    [assignFrom],
  );

  return useMemo<ModUi>(
    () => ({
      assigning,
      dragging,
      hoverSource,
      editor,
      showAll,
      beginSourceDrag,
      toggleAssign: (id) => setAssigning((a) => (a === id ? null : id)),
      stopAssign: () => setAssigning(null),
      assignTo: (moduleId, paramId) => {
        const src = assigning ?? dragging?.sourceId;
        if (src) assignFrom(src, moduleId, paramId);
      },
      validity,
      openEditor: (moduleId, paramId, anchor, focus) => {
        const r = anchor.getBoundingClientRect();
        setEditor({ moduleId, paramId, anchor: { x: r.left, y: r.top, w: r.width, h: r.height }, ...(focus ? { focus } : {}) });
      },
      closeEditor: () => setEditor(null),
      setHoverSource,
      setShowAll,
      colorOf: (id) => colors.get(id) ?? MOD_COLORS[0]!,
      connectionsTo: (moduleId, paramId) => byTarget.get(`${moduleId}|${paramId}`) ?? [],
      inactive,
      polarityOf: (c) => polarity.get(c.sourceId) ?? 'bipolar',
    }),
    [assigning, dragging, hoverSource, editor, showAll, beginSourceDrag, validity, assignFrom, colors, byTarget, inactive, polarity],
  );
}
