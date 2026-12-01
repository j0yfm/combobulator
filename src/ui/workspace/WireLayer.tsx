/**
 * SVG layer (beneath the cards, so ports always receive the pointer) that draws audio connections between port positions measured
 * from the DOM. Click a wire to select it; the × at its middle (or the
 * Delete key) removes it. Auto-routed and manual wires look different, and a
 * live wire follows the pointer while connecting.
 */
import { useLayoutEffect, useState } from 'react';
import type { AudioConnection } from '../../types/graph.ts';
import { isChainEdge } from '../../core/graph/ops.ts';
import { useWorkspace } from './WorkspaceContext.tsx';
import { portKey } from './ports.ts';

interface Pt {
  x: number;
  y: number;
}

interface Geom {
  pts: Map<string, Pt>;
  w: number;
  h: number;
  /** Lowest card edge: backward wires loop beneath it so they stay visible. */
  floor: number;
}

function measure(container: HTMLElement): Geom {
  const base = container.getBoundingClientRect();
  let floor = 0;
  container.querySelectorAll<HTMLElement>('.card').forEach((el) => {
    floor = Math.max(floor, el.getBoundingClientRect().bottom - base.top);
  });
  const pts = new Map<string, Pt>();
  container.querySelectorAll<HTMLElement>('[data-port]').forEach((el) => {
    const r = el.getBoundingClientRect();
    pts.set(el.dataset['port']!, { x: r.left + r.width / 2 - base.left, y: r.top + r.height / 2 - base.top });
  });
  return { pts, w: container.scrollWidth, h: container.scrollHeight, floor };
}

/** Geometry is re-measured on every patch change; skip the re-render when nothing moved (M8). */
function sameGeom(a: Geom, b: Geom): boolean {
  if (a.w !== b.w || a.h !== b.h || a.floor !== b.floor || a.pts.size !== b.pts.size) return false;
  for (const [k, p] of a.pts) {
    const q = b.pts.get(k);
    if (!q || q.x !== p.x || q.y !== p.y) return false;
  }
  return true;
}

/** Forward wires between neighbours go straight across the gap; anything spanning a card is routed beneath the row. */
const SPAN_DIRECT = 120;

function isDirect(a: Pt, b: Pt): boolean {
  return b.x > a.x + 10 && b.x - a.x < SPAN_DIRECT;
}

/** `lane` separates wires that run beneath the cards so they don't overlap. */
function wirePath(a: Pt, b: Pt, floor: number, lane = 0): string {
  if (isDirect(a, b)) {
    const dx = Math.max(16, (b.x - a.x) / 2);
    return `M${a.x},${a.y} C${a.x + dx},${a.y} ${b.x - dx},${b.y} ${b.x},${b.y}`;
  }
  const drop = Math.max(a.y, b.y, floor) + 18 + lane * 9;
  const r = 14;
  return `M${a.x},${a.y} L${a.x + 10},${a.y} Q${a.x + 10 + r},${a.y} ${a.x + 10 + r},${a.y + r} L${a.x + 10 + r},${drop - r} Q${a.x + 10 + r},${drop} ${a.x + 10},${drop} L${b.x - 10},${drop} Q${b.x - 10 - r},${drop} ${b.x - 10 - r},${drop - r} L${b.x - 10 - r},${b.y + r} Q${b.x - 10 - r},${b.y} ${b.x - 10},${b.y} L${b.x},${b.y}`;
}

function midpoint(a: Pt, b: Pt, floor: number, lane = 0): Pt {
  if (isDirect(a, b)) return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  return { x: (a.x + b.x) / 2, y: Math.max(a.y, b.y, floor) + 18 + lane * 9 };
}

export function WireLayer({ container }: { container: HTMLDivElement | null }) {
  const ws = useWorkspace();
  const [geom, setGeom] = useState<Geom>({ pts: new Map(), w: 0, h: 0, floor: 0 });
  const [pointer, setPointer] = useState<Pt | null>(null);

  useLayoutEffect(() => {
    const el = container;
    if (!el) return;
    let raf = 0;
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const next = measure(el);
        setGeom((g) => (sameGeom(g, next) ? g : next));
      });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    el.querySelectorAll('.card').forEach((c) => ro.observe(c));
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener('resize', update);
    };
  }, [container, ws.doc.graph, ws.layoutVersion]);

  // Live wire end follows the pointer while dragging.
  const c = ws.connecting;
  useLayoutEffect(() => {
    if (!c || c.mode !== 'drag' || !container) {
      setPointer((p) => (p === null ? p : null));
      return;
    }
    const base = container.getBoundingClientRect();
    setPointer({ x: c.x - base.left, y: c.y - base.top });
  }, [c, container]);

  const wires = ws.doc.graph.audio
    .map((e: AudioConnection) => {
      const a = geom.pts.get(portKey(e.from, 'out'));
      const b = geom.pts.get(portKey(e.to, 'in'));
      return a && b ? { e, a, b } : null;
    })
    .filter((x): x is { e: AudioConnection; a: Pt; b: Pt } => !!x);

  const from = c ? geom.pts.get(c.from.key) : undefined;

  return (
    <svg className="wires" width={geom.w} height={geom.h} aria-hidden="false" role="group" aria-label="Audio connections">
      {wires.map(({ e, a, b }, i) => {
        const sel = ws.selectedWire === e.id;
        const lane = isDirect(a, b) ? 0 : wires.slice(0, i).filter((w) => !isDirect(w.a, w.b)).length;
        const d = wirePath(a, b, geom.floor, lane);
        const m = midpoint(a, b, geom.floor, lane);
        return (
          <g key={e.id} className={`wire ${isChainEdge(e) ? 'auto' : 'manual'}${sel ? ' sel' : ''}`}>
            <path d={d} className="wire-hit" onClick={(ev) => {
              ev.stopPropagation();
              ws.setSelectedWire(sel ? null : e.id);
            }} />
            <path d={d} className="wire-line" />
            {sel && (
              <g
                className="wire-remove"
                role="button"
                tabIndex={0}
                aria-label="Remove connection"
                transform={`translate(${m.x},${m.y})`}
                onClick={(ev) => {
                  ev.stopPropagation();
                  ws.actions.disconnect(e.id);
                  ws.setSelectedWire(null);
                }}
                onKeyDown={(ev) => {
                  if (ev.key === 'Enter') {
                    ws.actions.disconnect(e.id);
                    ws.setSelectedWire(null);
                  }
                }}
              >
                <circle r="9" />
                <path d="M-4,-4 L4,4 M4,-4 L-4,4" />
              </g>
            )}
          </g>
        );
      })}
      {from && pointer && <path className="wire-live" d={c!.from.dir === 'out' ? wirePath(from, pointer, 0) : wirePath(pointer, from, 0)} />}
    </svg>
  );
}
