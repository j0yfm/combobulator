/**
 * "+" slot between cards: opens the module library to insert at this
 * position, and acts as a drop target when reordering.
 */
import { useEffect, useRef, useState } from 'react';
import type { ModuleId } from '../../types/common.ts';
import type { ModuleCategory } from '../../types/modules.ts';
import { useWorkspace } from './WorkspaceContext.tsx';
import { MODULE_DRAG_TYPE } from './ModuleCard.tsx';

const CATEGORIES: Array<{ id: ModuleCategory; label: string; empty: string }> = [
  { id: 'generator', label: 'Generators', empty: '' },
  { id: 'processor', label: 'Processors', empty: '' },
  { id: 'modulator', label: 'Modulators', empty: '' },
  { id: 'analysis', label: 'Analysis', empty: '' },
];

export function InsertSlot({ index }: { index: number }) {
  const ws = useWorkspace();
  const [open, setOpen] = useState(false);
  // The library is fixed-positioned next to its + button (the workspace scroller would clip it).
  const [pos, setPos] = useState<{ left: number; top: number; maxH: number } | null>(null);
  const [dropHover, setDropHover] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);

  const modules = ws.registry.list();

  return (
    <div
      ref={ref}
      className={`slot${dropHover ? " drop" : ""}${open ? " open" : ""}`}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(MODULE_DRAG_TYPE)) {
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setDropHover(true);
        }
      }}
      onDragLeave={() => setDropHover(false)}
      onDrop={(e) => {
        setDropHover(false);
        const id = e.dataTransfer.getData(MODULE_DRAG_TYPE) as ModuleId;
        if (!id) return;
        e.preventDefault();
        const from = ws.doc.graph.modules.findIndex((m) => m.id === id);
        if (from < 0) return;
        ws.actions.move(id, from < index ? index - 1 : index);
      }}
    >
      <button
        type="button"
        className="add"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Insert module at position ${index + 1}`}
        title="Insert a module here"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const width = Math.min(560, window.innerWidth - 16);
          const top = Math.min(r.bottom + 8, window.innerHeight - 240);
          setPos({ left: Math.max(8, Math.min(window.innerWidth - width - 8, r.left - 8)), top, maxH: window.innerHeight - top - 12 });
          setOpen((o) => !o);
        }}
      >
        +
      </button>
      {open && (
        <div className="library" role="dialog" aria-label="Module library" style={pos ? { left: pos.left, top: pos.top, maxHeight: pos.maxH } : undefined}>
          {CATEGORIES.map((cat) => {
            const items = modules.filter((m) => m.category === cat.id);
            return (
              <div key={cat.id} className="lib-cat">
                <h4>{cat.label}</h4>
                {items.length === 0 && cat.empty && <p className="lib-empty">{cat.empty}</p>}
                {items.map((m) => (
                  <button
                    key={m.type}
                    type="button"
                    className="lib-item"
                    onClick={() => {
                      const id = ws.actions.insert(m.type, index);
                      setOpen(false);
                      if (id) ws.setSelectedModule(id);
                    }}
                  >
                    <span className="lib-name">{m.displayName}</span>
                    <span className="lib-desc">{m.description}</span>
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
