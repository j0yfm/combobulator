/**
 * Modulation lines: dashed, coloured per source, drawn above the cards
 * (pointer-transparent) from a modulator's ◎ handle to each destination
 * control. To keep the workspace calm they only show for the modulator under
 * the pointer or selected, the one being assigned or dragged, the parameter
 * being edited, or everything when "Show all" is on.
 */
import { useLayoutEffect, useState } from 'react';
import type { ModConnection } from '../../types/modulation.ts';
import { useWorkspace } from '../workspace/WorkspaceContext.tsx';
import type { ModUi } from './ModContext.ts';

interface Pt {
  x: number;
  y: number;
}

function centerOf(el: Element, base: DOMRect, side: 'center' | 'left'): Pt {
  const r = el.getBoundingClientRect();
  return { x: (side === 'left' ? r.left + 6 : r.left + r.width / 2) - base.left, y: r.top + r.height / 2 - base.top };
}

type Pt2 = { x: number; y: number };
const samePt = (a: Pt2, b: Pt2) => a.x === b.x && a.y === b.y;
function sameLines(
  a: { lines: Array<{ c: ModConnection; a: Pt2; b: Pt2 }>; live: { a: Pt2; b: Pt2; color: string } | null; w: number; h: number },
  b: typeof a,
): boolean {
  if (a.w !== b.w || a.h !== b.h || a.lines.length !== b.lines.length) return false;
  if (!a.live !== !b.live || (a.live && b.live && (!samePt(a.live.a, b.live.a) || !samePt(a.live.b, b.live.b) || a.live.color !== b.live.color))) return false;
  return a.lines.every((l, i) => {
    const m = b.lines[i]!;
    return l.c === m.c && samePt(l.a, m.a) && samePt(l.b, m.b);
  });
}

export function ModWireLayer({ ui, container }: { ui: ModUi; container: HTMLDivElement | null }) {
  const ws = useWorkspace();
  const [geom, setGeom] = useState<{ lines: Array<{ c: ModConnection; a: Pt; b: Pt }>; live: { a: Pt; b: Pt; color: string } | null; w: number; h: number }>({ lines: [], live: null, w: 0, h: 0 });

  const visible = (c: ModConnection) =>
    ui.showAll ||
    c.sourceId === ui.hoverSource ||
    c.sourceId === ui.assigning ||
    c.sourceId === ws.selectedModule ||
    (ui.editor && c.target.moduleId === ui.editor.moduleId && c.target.paramId === ui.editor.paramId);

  useLayoutEffect(() => {
    if (!container) return;
    const measure = () => {
      const base = container.getBoundingClientRect();
      const lines: Array<{ c: ModConnection; a: Pt; b: Pt }> = [];
      for (const c of ws.doc.graph.modulation) {
        if (!visible(c)) continue;
        const src = container.querySelector(`[data-mod-source="${CSS.escape(c.sourceId)}"]`);
        const dst =
          container.querySelector(`[data-mod-target="${CSS.escape(`${c.target.moduleId}|${c.target.paramId}`)}"]`) ??
          container.querySelector(`[data-module="${CSS.escape(c.target.moduleId)}"] .card-head`);
        if (!src || !dst) continue;
        lines.push({ c, a: centerOf(src, base, 'center'), b: centerOf(dst, base, 'left') });
      }
      let live: { a: Pt; b: Pt; color: string } | null = null;
      if (ui.dragging) {
        const src = container.querySelector(`[data-mod-source="${CSS.escape(ui.dragging.sourceId)}"]`);
        if (src) live = { a: centerOf(src, base, 'center'), b: { x: ui.dragging.x - base.left, y: ui.dragging.y - base.top }, color: ui.colorOf(ui.dragging.sourceId) };
      }
      const next = { lines, live, w: container.scrollWidth, h: container.scrollHeight };
      // Re-measured on every patch change; keep the old state when nothing moved (M8).
      setGeom((g) => (sameLines(g, next) ? g : next));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    container.querySelectorAll('.card').forEach((c) => ro.observe(c));
    container.addEventListener('scroll', measure, true);
    return () => {
      ro.disconnect();
      container.removeEventListener('scroll', measure, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [container, ws.doc, ws.layoutVersion, ws.selectedModule, ui.showAll, ui.hoverSource, ui.assigning, ui.dragging, ui.editor]);

  const path = (a: Pt, b: Pt) => {
    const lift = Math.min(120, 30 + Math.abs(b.x - a.x) * 0.25);
    const top = Math.max(4, Math.min(a.y, b.y) - lift);
    return `M${a.x},${a.y} C${a.x},${top} ${b.x},${top} ${b.x},${b.y}`;
  };

  if (!geom.lines.length && !geom.live) return null;
  return (
    <svg className="mod-wires" width={geom.w} height={geom.h} aria-hidden="true">
      {geom.lines.map(({ c, a, b }) => (
        <g key={c.id} className={`mod-wire${c.enabled && !ui.inactive.has(c.id) ? '' : ' off'}`} style={{ ['--mod-color' as string]: ui.colorOf(c.sourceId) }}>
          <path d={path(a, b)} />
          <circle cx={b.x} cy={b.y} r={3} />
        </g>
      ))}
      {geom.live && (
        <g className="mod-wire live" style={{ ['--mod-color' as string]: geom.live.color }}>
          <path d={path(geom.live.a, geom.live.b)} />
        </g>
      )}
    </svg>
  );
}
