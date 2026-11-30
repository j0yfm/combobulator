/**
 * Compact horizontal fader driven by a ParamSpec (Governing Spec §16, §19, §20).
 *  - drag: relative, so grabbing never jumps the value; Shift = fine (×0.1)
 *  - wheel: ±1% (Shift ±0.1%)
 *  - keys: ←/→ ↑/↓ ±1% (Shift ±0.1%), PageUp/PageDown ±10%, Home/End, Enter = type a value
 *  - double-click: reset to default
 *  - bipolar ranges fill from zero; touch works through Pointer Events
 *  - role="slider" with a readable aria-valuetext
 */
import { useEffect, useRef, useState } from 'react';
import type { ParamSpec } from '../../types/parameters.ts';
import { fromNormalized, toNormalized } from '../../core/parameters/mapping.ts';
import { formatValue, parseValue } from '../../core/parameters/format.ts';

export interface FaderProps {
  spec: ParamSpec;
  value: number;
  onChange: (value: number) => void;
  onGestureEnd?: () => void;
  label?: string;
  disabled?: boolean;
}

export function Fader({ spec, value, onChange, onGestureEnd, label, disabled }: FaderProps) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; n: number; id: number } | null>(null);
  const [editing, setEditing] = useState(false);
  const n = toNormalized(spec, value);
  const latest = useRef({ spec, n, onChange, onGestureEnd, disabled });
  latest.current = { spec, n, onChange, onGestureEnd, disabled };

  const set = (nn: number) => onChange(fromNormalized(spec, Math.min(1, Math.max(0, nn))));

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const cur = latest.current;
      if (cur.disabled) return;
      e.preventDefault();
      const step = (e.shiftKey ? 0.001 : 0.01) * (e.deltaY < 0 ? 1 : -1);
      cur.onChange(fromNormalized(cur.spec, Math.min(1, Math.max(0, cur.n + step))));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const zero = spec.min < 0 && spec.max > 0 && spec.mapping.kind !== 'decibel' ? toNormalized(spec, 0) : 0;
  const lo = Math.min(zero, n);
  const hi = Math.max(zero, n);
  const text = formatValue(spec, value);
  const name = label ?? spec.shortLabel ?? spec.label;

  if (editing) {
    return (
      <input
        className="fader-edit"
        autoFocus
        defaultValue={text}
        aria-label={`${spec.label} value`}
        onBlur={() => setEditing(false)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            const v = parseValue(spec, (e.target as HTMLInputElement).value);
            if (v !== null) onChange(v);
            setEditing(false);
          } else if (e.key === 'Escape') {
            e.stopPropagation();
            setEditing(false);
          }
        }}
      />
    );
  }

  return (
    <div
      ref={ref}
      className={`fader${disabled ? ' disabled' : ''}`}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={spec.label}
      aria-valuemin={0}
      aria-valuemax={1}
      aria-valuenow={Number(n.toFixed(4))}
      aria-valuetext={text}
      aria-disabled={disabled || undefined}
      title={`${spec.description ?? spec.label}\nDrag (Shift = fine), wheel, arrows; double-click resets; Enter types a value.`}
      onPointerDown={(e) => {
        if (disabled || e.button !== 0) return;
        e.preventDefault();
        (e.currentTarget as HTMLDivElement).setPointerCapture(e.pointerId);
        (e.currentTarget as HTMLDivElement).focus();
        drag.current = { x: e.clientX, n, id: e.pointerId };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d || d.id !== e.pointerId || !ref.current) return;
        const w = ref.current.getBoundingClientRect().width || 1;
        const scale = e.shiftKey ? 0.1 : 1;
        const nn = d.n + ((e.clientX - d.x) / w) * scale;
        if (e.shiftKey) {
          // Re-anchor so switching to fine mode mid-drag doesn't jump.
          d.x = e.clientX;
          d.n = Math.min(1, Math.max(0, nn));
        }
        set(nn);
      }}
      onPointerUp={(e) => {
        if (drag.current?.id === e.pointerId) {
          drag.current = null;
          onGestureEnd?.();
        }
      }}
      onPointerCancel={() => {
        drag.current = null;
        onGestureEnd?.();
      }}
      onDoubleClick={() => {
        if (!disabled) {
          onChange(spec.default);
          onGestureEnd?.();
        }
      }}
      onKeyDown={(e) => {
        if (disabled) return;
        const fine = e.shiftKey ? 0.001 : 0.01;
        let nn: number | null = null;
        switch (e.key) {
          case 'ArrowRight':
          case 'ArrowUp':
            nn = n + fine;
            break;
          case 'ArrowLeft':
          case 'ArrowDown':
            nn = n - fine;
            break;
          case 'PageUp':
            nn = n + 0.1;
            break;
          case 'PageDown':
            nn = n - 0.1;
            break;
          case 'Home':
            nn = 0;
            break;
          case 'End':
            nn = 1;
            break;
          case 'Enter':
            e.preventDefault();
            setEditing(true);
            return;
          default:
            return;
        }
        if (e.altKey) return; // Alt+arrows are reserved for moving modules
        e.preventDefault();
        e.stopPropagation();
        // Discrete parameters: make sure a key press always moves at least one step.
        if (spec.type === 'integer' && nn !== null) {
          const step = 1 / Math.max(1, spec.max - spec.min);
          nn = n + Math.sign(nn - n) * Math.max(step, Math.abs(nn - n));
        }
        set(nn);
        onGestureEnd?.();
      }}
    >
      <div className="fader-fill" style={{ left: `${lo * 100}%`, width: `${(hi - lo) * 100}%` }} />
      <span className="fader-label">{name}</span>
      <span className="fader-value">{text}</span>
    </div>
  );
}
