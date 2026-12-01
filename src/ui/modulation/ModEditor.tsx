/**
 * Modulation editor for one destination parameter: nominal and live
 * effective value, the reachable range, and every connection into it with
 * all of its destination-specific settings and a live contribution meter.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ModConnectionId, ModuleId } from '../../types/common.ts';
import type { ModConnection, ModCurve, ModMapping } from '../../types/modulation.ts';
import type { ParamSpec } from '../../types/parameters.ts';
import type { ModSettingsPatch } from '../../core/modulation/connection.ts';
import { layoutFor } from '../../core/graph/registry.ts';
import { modulationRange } from '../../core/modulation/math.ts';
import { continuousParam, frequencyParam } from '../../core/parameters/spec.ts';
import { formatValue } from '../../core/parameters/format.ts';
import { Fader } from '../controls/Fader.tsx';
import { useFrame } from '../raf.ts';
import { engine } from '../../app/engine.ts';
import { useWorkspace } from '../workspace/WorkspaceContext.tsx';
import type { ModUi } from './ModContext.ts';
import { channelColor, channelLabel } from '../channels.ts';

/**
 * Channel scope of one connection (M6): which channels it reaches, and whether each
 * channel gets its own independent instance (its own random trajectory, phase…).
 * Shown only for destinations the module reads per channel, on a bus wider than 1.
 */
function ChannelScope({ c, set }: { c: ModConnection; set: (id: ModConnectionId, patch: ModSettingsPatch) => void }) {
  const ws = useWorkspace();
  const N = ws.doc.audio.channels;
  const m = ws.doc.graph.modules.find((x) => x.id === c.target.moduleId);
  const desc = m && ws.registry.get(m.type);
  if (N < 2 || !desc?.channelParams?.(c.target.paramId)) return null;
  const sel = new Set(c.lanes ?? []);
  const all = c.lanes === null;
  const toggle = (i: number) => {
    const next = new Set(all ? Array.from({ length: N }, (_, k) => k) : sel);
    if (next.has(i)) next.delete(i);
    else next.add(i);
    const list = [...next].sort((a, b) => a - b);
    set(c.id, { lanes: list.length === 0 || list.length >= N ? null : list });
  };
  return (
    <div className="ch-scope" data-testid="ch-scope">
      <div className="sp-row">
        <span className="dim">channels</span>
        <button type="button" className={`toggle small${all ? ' on' : ''}`} onClick={() => set(c.id, { lanes: null })} title="Every channel">
          all
        </button>
        {Array.from({ length: N }, (_, i) => {
          const on = all || sel.has(i);
          return (
            <button key={i} type="button" className={`ch-chip${on ? ' on' : ''}`} style={on ? { background: channelColor(i) } : { borderColor: channelColor(i) }} aria-pressed={on} aria-label={`Channel ${channelLabel(ws.doc.audio.labels, i)}`} onClick={() => toggle(i)} data-testid="ch-chip">
              {channelLabel(ws.doc.audio.labels, i).slice(0, 3)}
            </button>
          );
        })}
      </div>
      <label className="sp-row" title="Each channel runs its own instance of the modulator (its own random path, phase and timing), so channels move independently">
        <input type="checkbox" checked={c.perChannel} onChange={(e) => set(c.id, { perChannel: e.target.checked })} data-testid="ch-independent" />
        <span>independent per channel</span>
      </label>
    </div>
  );
}

const S = {
  amount: continuousParam({ id: 'amount', label: 'Amount', min: -1, max: 1, default: 0.5, precision: 2, display: 'percent', description: 'Depth of this connection (negative = opposite direction)' }),
  offset: continuousParam({ id: 'offset', label: 'Offset', min: -1, max: 1, default: 0, precision: 2, display: 'percent', description: 'Shifts this connection’s contribution (units of the destination’s modulation span)' }),
  rangeRel: continuousParam({ id: 'range', label: 'Clip', min: -1, max: 1, default: 0, precision: 2, display: 'percent', description: 'Limit of this connection’s contribution' }),
  rangeAbs: continuousParam({ id: 'range', label: 'Range', min: 0, max: 1, default: 0, precision: 2, display: 'percent', description: 'Part of the destination’s range the source sweeps (absolute mode)' }),
  smoothing: continuousParam({ id: 'smoothing', label: 'Smooth', min: 0, max: 2000, default: 0, precision: 0, unit: 'ms', curve: 3, description: 'Smoothing of this connection only' }),
  phase: continuousParam({ id: 'phase', label: 'Phase', min: 0, max: 1, default: 0, precision: 2, display: 'percent', description: 'This destination’s start phase / time offset' }),
  rateScale: { ...frequencyParam({ id: 'rateScale', label: 'Rate ×', min: 0.125, max: 8, default: 1, unit: 'x', description: 'This destination’s rate relative to the source' }), displayPrecision: 3, display: 'ratio' },
  bend: continuousParam({ id: 'bend', label: 'Bend', min: -1, max: 1, default: 0, precision: 2, description: 'Curve bend (− fast start, + slow start)' }),
  steps: continuousParam({ id: 'steps', label: 'Steps', min: 2, max: 32, default: 4, precision: 0, description: 'Number of steps' }),
} satisfies Record<string, ParamSpec>;

const MAPPING_LABEL: Record<ModMapping, string> = {
  parameter: 'parameter (natural)',
  normalized: 'normalised (fader)',
  linear: 'linear (units)',
  log: 'logarithmic (octaves)',
};

export function ModEditor({ ui }: { ui: ModUi }) {
  const ws = useWorkspace();
  const ed = ui.editor!;
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxH: number }>({ left: ed.anchor.x, top: ed.anchor.y + ed.anchor.h + 6, maxH: 400 });
  const live = useRef<HTMLSpanElement>(null);
  const meters = useRef(new Map<string, HTMLSpanElement>());

  const m = ws.doc.graph.modules.find((x) => x.id === ed.moduleId);
  const desc = m && ws.registry.get(m.type);
  const spec = m && desc ? layoutFor(desc, m.config).specs.find((s) => s.id === ed.paramId) : undefined;
  const conns = ui.connectionsTo(ed.moduleId, ed.paramId);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const below = vh - (ed.anchor.y + ed.anchor.h) - 12;
    const above = ed.anchor.y - 12;
    const placeBelow = below >= 320 || below >= above;
    const maxH = Math.max(200, placeBelow ? below : above);
    const h = Math.min(el.scrollHeight, maxH);
    setPos({
      left: Math.max(8, Math.min(vw - w - 8, ed.anchor.x)),
      top: placeBelow ? ed.anchor.y + ed.anchor.h + 6 : Math.max(8, ed.anchor.y - h - 6),
      maxH,
    });
  }, [ed.anchor.x, ed.anchor.y, ed.anchor.h, conns.length]);

  useEffect(() => {
    if (!ed.focus) return;
    ref.current?.querySelector(`[data-conn="${CSS.escape(ed.focus)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [ed.focus]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element;
      if (ref.current?.contains(t) || t.closest?.('.mod-badge, .dest-row')) return;
      ui.closeEditor();
    };
    window.addEventListener('pointerdown', onDown, true);
    return () => window.removeEventListener('pointerdown', onDown, true);
  }, [ui]);

  useFrame(() => {
    if (spec && live.current) {
      const v = engine.getModulatedValue(ed.moduleId, ed.paramId);
      live.current.textContent = v === undefined ? '—' : formatValue(spec, v);
    }
    for (const [id, el] of meters.current) {
      const v = engine.getModConnValue(id) ?? 0;
      const x = Math.max(-1, Math.min(1, v));
      el.style.left = x < 0 ? `${50 + x * 50}%` : '50%';
      el.style.width = `${Math.abs(x) * 50}%`;
    }
  });

  if (!m || !spec) return null;
  const nominal = m.params[spec.id] ?? spec.default;
  const [lo, hi] = modulationRange(spec, nominal, conns, ui.polarityOf);
  const set = (id: ModConnectionId, patch: ModSettingsPatch) => ws.actions.updateModulation(id, patch);
  const end = ws.actions.endGesture;
  const nameOf = (id: string) => ws.doc.graph.modules.find((x) => x.id === id)?.name ?? id;

  return (
    <div ref={ref} className="mod-editor" role="dialog" aria-label={`Modulation of ${m.name} ${spec.label}`} style={{ left: pos.left, top: pos.top, maxHeight: pos.maxH }}>
      <header>
        <strong>
          {m.name} › {spec.label}
        </strong>
        <button type="button" className="icon" aria-label="Close" onClick={ui.closeEditor}>
          ×
        </button>
      </header>
      <dl className="mod-summary">
        <dt>Nominal</dt>
        <dd>{formatValue(spec, nominal)}</dd>
        <dt>Effective</dt>
        <dd>
          <span ref={live}>—</span>
        </dd>
        <dt>Range</dt>
        <dd>
          {formatValue(spec, lo)} … {formatValue(spec, hi)}
        </dd>
        <dt>Space</dt>
        <dd title="The parameter’s own modulation domain and the contribution at amount 100%">
          {spec.modulation.domain}, ±{spec.modulation.span} {spec.modulation.domain === 'octaves' ? 'oct' : spec.modulation.domain === 'decibels' ? 'dB' : ''}
        </dd>
      </dl>
      {conns.length === 0 && <p className="dim">No modulation. Drag a modulator’s ◎ handle onto this control to add one.</p>}
      {conns.map((c) => (
        <ConnRow key={c.id} c={c} ui={ui} sourceName={nameOf(c.sourceId)} set={set} end={end} meters={meters.current} focused={ed.focus === c.id} />
      ))}
    </div>
  );
}

function ConnRow(props: {
  c: ModConnection;
  ui: ModUi;
  sourceName: string;
  set: (id: ModConnectionId, p: ModSettingsPatch) => void;
  end: () => void;
  meters: Map<string, HTMLSpanElement>;
  focused: boolean;
}) {
  const { c, ui, sourceName, set, end, meters, focused } = props;
  const ws = useWorkspace();
  const color = ui.colorOf(c.sourceId);
  const problem = ui.inactive.get(c.id);
  const abs = c.mode === 'absolute';
  const f = (spec: ParamSpec, value: number, onChange: (v: number) => void, label?: string) => (
    <Fader spec={spec} value={value} onChange={onChange} onGestureEnd={end} {...(label ? { label } : {})} />
  );
  const seg = <T extends string>(label: string, value: T, opts: readonly T[], onPick: (v: T) => void) => (
    <div className="segmented" role="radiogroup" aria-label={label}>
      <span className="seg-label">{label}</span>
      {opts.map((o) => (
        <button key={o} type="button" role="radio" aria-checked={value === o} className={value === o ? 'on' : ''} onClick={() => onPick(o)}>
          {o}
        </button>
      ))}
    </div>
  );
  const curveKind = c.curve.kind === 'parameter' ? 'linear' : c.curve.kind;
  const setCurve = (curve: ModCurve) => set(c.id, { curve });

  return (
    <section className={`mod-conn${c.enabled ? '' : ' off'}${focused ? ' focused' : ''}`} data-conn={c.id} style={{ ['--mod-color' as string]: color }}>
      <div className="mod-conn-head">
        <span className="mod-dot" aria-hidden="true" />
        <button
          type="button"
          className="linkish"
          title="Show this modulator"
          onClick={() => {
            ws.setSelectedModule(c.sourceId as ModuleId);
            document.querySelector(`[data-module="${CSS.escape(c.sourceId)}"]`)?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
            ui.setHoverSource(c.sourceId as ModuleId);
          }}
        >
          {sourceName}
        </button>
        <span className="mod-meter" title="This connection’s output right now">
          <span
            ref={(el) => {
              if (el) meters.set(c.id, el);
              else meters.delete(c.id);
            }}
          />
        </span>
        <button type="button" className={`toggle small${c.enabled ? ' on' : ''}`} aria-pressed={c.enabled} onClick={() => set(c.id, { enabled: !c.enabled })}>
          {c.enabled ? 'On' : 'Off'}
        </button>
        <button type="button" className="icon danger" aria-label={`Remove modulation from ${sourceName}`} title="Remove this connection" onClick={() => ws.actions.removeModulation(c.id)}>
          ×
        </button>
      </div>
      {problem && <p className="warn">Inactive: {problem}</p>}
      {f(S.amount, c.amount, (v) => set(c.id, { amount: v }))}
      <div className="row2">
        {seg('', c.polarity, ['bipolar', 'unipolar'] as const, (v) => set(c.id, { polarity: v }))}
        <button type="button" className={`toggle${c.invert ? ' on' : ''}`} aria-pressed={c.invert} onClick={() => set(c.id, { invert: !c.invert })} title="Flip the source">
          Invert
        </button>
      </div>
      {seg('Mode', c.mode, ['relative', 'absolute'] as const, (v) => set(c.id, { mode: v, ...(v === 'absolute' ? { rangeMin: c.rangeMin ?? 0, rangeMax: c.rangeMax ?? 1 } : { rangeMin: null, rangeMax: null }) }))}
      {!abs && (
        <label className="select-field" title="Space the contribution is added in">
          <span>Mapping</span>
          <select value={c.mapping} onChange={(e) => set(c.id, { mapping: e.target.value as ModMapping })}>
            {(Object.keys(MAPPING_LABEL) as ModMapping[]).map((k) => (
              <option key={k} value={k}>
                {MAPPING_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="row2">
        <label className="select-field" title="Response curve applied to the source">
          <span>Curve</span>
          <select
            value={curveKind}
            onChange={(e) => {
              const k = e.target.value;
              setCurve(k === 'exponential' ? { kind: 'exponential', amount: 0.5 } : k === 'stepped' ? { kind: 'stepped', steps: 4 } : { kind: 'linear' });
            }}
          >
            <option value="linear">linear</option>
            <option value="exponential">bend</option>
            <option value="stepped">stepped</option>
          </select>
        </label>
        {c.curve.kind === 'exponential' && f(S.bend, c.curve.amount, (v) => setCurve({ kind: 'exponential', amount: v }))}
        {c.curve.kind === 'stepped' && f(S.steps, c.curve.steps, (v) => setCurve({ kind: 'stepped', steps: Math.round(v) }))}
      </div>
      {!abs && f(S.offset, c.offset, (v) => set(c.id, { offset: v }))}
      <div className="row2 range-row">
        {c.rangeMin === null && !abs ? (
          <button type="button" className="toggle" onClick={() => set(c.id, { rangeMin: -1, rangeMax: 1 })} title="Limit this connection’s contribution">
            Clip…
          </button>
        ) : (
          <>
            {f(abs ? S.rangeAbs : S.rangeRel, c.rangeMin ?? (abs ? 0 : -1), (v) => set(c.id, { rangeMin: Math.min(v, c.rangeMax ?? 1) }), abs ? 'From' : 'Min')}
            {f(abs ? S.rangeAbs : S.rangeRel, c.rangeMax ?? 1, (v) => set(c.id, { rangeMax: Math.max(v, c.rangeMin ?? -1) }), abs ? 'To' : 'Max')}
          </>
        )}
      </div>
      {c.rangeMin !== null && !abs && (
        <button type="button" className="toggle small" onClick={() => set(c.id, { rangeMin: null, rangeMax: null })}>
          No clip
        </button>
      )}
      {f(S.smoothing, c.smoothingMs, (v) => set(c.id, { smoothingMs: v }))}
      <div className="row2" title="This destination’s own trajectory: start phase and rate relative to the source">
        {f(S.phase, c.phase, (v) => set(c.id, { phase: v }))}
        {f(S.rateScale, c.rateScale, (v) => set(c.id, { rateScale: v }))}
      </div>
      <ChannelScope c={c} set={set} />
    </section>
  );
}
