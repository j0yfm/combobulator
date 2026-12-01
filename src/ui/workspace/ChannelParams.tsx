/**
 * Per-channel values on a module card (M6). For parameters the module reads per
 * channel, each channel can sit above or below the shared value: one bar per
 * channel (drag to set), plus distribution patterns. Offsets are stored in
 * normalised units (−1..1 of the control's travel) and the bars show the value
 * each channel actually gets. Collapsed to one line until opened.
 */
import { useRef, useState } from 'react';
import type { ModuleId } from '../../types/common.ts';
import type { ModuleInstance } from '../../types/graph.ts';
import type { ModuleDescriptor } from '../../types/modules.ts';
import type { ParamLayout } from '../../types/parameters.ts';
import { formatValue } from '../../core/parameters/format.ts';
import { fromNormalized, toNormalized } from '../../core/parameters/mapping.ts';
import { channelColor, channelLabel, patternOffsets } from '../channels.ts';

export function ChannelParams({ module, desc, layout, channels, labels, setLaneOffsets }: { module: ModuleInstance; desc: ModuleDescriptor; layout: ParamLayout; channels: number; labels: readonly string[]; setLaneOffsets: (id: ModuleId, paramId: string, offsets: number[] | null) => void }) {
  const [open, setOpen] = useState(false);
  const specs = layout.specs.filter((s) => desc.channelParams?.(s.id));
  const active = Object.keys(module.lanes ?? {});
  const [sel, setSel] = useState<string>(active[0] ?? specs[0]?.id ?? '');
  const [depth, setDepth] = useState(0.25);
  const [focus, setFocus] = useState(0);
  const seed = useRef(1);
  const barsRef = useRef<HTMLDivElement>(null);
  if (!specs.length || channels < 2) return null;
  const spec = specs.find((s) => s.id === sel) ?? specs[0]!;
  const base = module.params[spec.id] ?? spec.default;
  const offs = Array.from({ length: channels }, (_, i) => module.lanes?.[spec.id]?.[i] ?? 0);
  const valueAt = (o: number) => fromNormalized(spec, Math.max(0, Math.min(1, toNormalized(spec, base) + o)));
  const set = (next: number[]) => setLaneOffsets(module.id, spec.id, next.some((v) => Math.abs(v) > 1e-4) ? next.map((v) => Math.round(v * 1000) / 1000) : null);
  const dragTo = (e: React.PointerEvent, i: number) => {
    const el = barsRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height; // 0 top .. 1 bottom
    const next = [...offs];
    next[i] = Math.max(-1, Math.min(1, (0.5 - y) * 2));
    set(next);
  };

  if (!open)
    return (
      <button type="button" className="ch-params-toggle" onClick={() => setOpen(true)} data-testid="ch-params-open" title="Give channels their own values for some parameters">
        per channel ▸{active.length ? ` ${active.length} set` : ''}
      </button>
    );
  return (
    <div className="ch-params" data-testid="ch-params">
      <div className="sp-row">
        <button type="button" className="ch-params-toggle" onClick={() => setOpen(false)}>
          per channel ▾
        </button>
        <select value={spec.id} onChange={(e) => setSel(e.target.value)} aria-label="Parameter to vary per channel" data-testid="ch-param-select">
          {specs.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
              {module.lanes?.[s.id] ? ' •' : ''}
            </option>
          ))}
        </select>
      </div>
      <div className="ch-bars" ref={barsRef} role="group" aria-label={`${spec.label} per channel`}>
        {offs.map((o, i) => (
          <div
            key={i}
            className="ch-bar"
            title={`${channelLabel(labels, i)}: ${formatValue(spec, valueAt(o))}${o ? ` (${o > 0 ? '+' : ''}${Math.round(o * 100)}% of the range)` : ' (shared value)'}`}
            data-testid="ch-bar"
            onPointerDown={(e) => {
              (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
              dragTo(e, i);
            }}
            onPointerMove={(e) => e.buttons === 1 && dragTo(e, i)}
            onDoubleClick={() => {
              const next = [...offs];
              next[i] = 0;
              set(next);
            }}
          >
            <span className="ch-bar-fill" style={{ background: channelColor(i), bottom: o >= 0 ? '50%' : `${50 + o * 50}%`, height: `${Math.abs(o) * 50}%` }} />
            <span className="ch-bar-label">{channelLabel(labels, i).slice(0, 3)}</span>
          </div>
        ))}
      </div>
      <div className="pb-actions">
        {(['ramp', 'alternate', 'random', 'solo', 'invert'] as const).map((k) => (
          <button
            key={k}
            type="button"
            className="toggle small"
            data-testid={`ch-pattern-${k}`}
            title={{ ramp: 'Even steps from the first to the last channel', alternate: 'Every other channel up / down', random: 'A random value per channel', solo: 'The focus channel keeps the shared value; the others move down', invert: 'Flip every offset' }[k]}
            onClick={() => {
              seed.current = (seed.current * 1103515245 + 12345) >>> 0;
              set(patternOffsets(k, channels, depth, offs, seed.current, focus));
            }}
          >
            {k}
          </button>
        ))}
        <button type="button" className="toggle small" onClick={() => set(offs.map(() => 0))} data-testid="ch-pattern-clear">
          clear
        </button>
      </div>
      <div className="sp-row">
        <label className="tb-field grow" title="Size of the pattern, as a share of the control's range">
          depth
          <input type="range" min={0} max={1} step={0.01} value={depth} onChange={(e) => setDepth(Number(e.target.value))} className="grow" aria-label="Pattern depth" />
        </label>
        <label className="tb-field" title="Channel kept at the shared value by 'solo'">
          focus
          <select value={focus} onChange={(e) => setFocus(Number(e.target.value))} aria-label="Focus channel">
            {Array.from({ length: channels }, (_, i) => (
              <option key={i} value={i}>
                {channelLabel(labels, i)}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}
