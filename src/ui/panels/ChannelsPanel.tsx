/**
 * Channels panel (M6): the bus width, hardware outputs and inputs, the bus →
 * output and input → bus maps (rules or an editable matrix), channel labels and
 * live output activity. Every map shows where each channel goes, and flags any
 * channel that would reach nothing.
 */
import { cssSize } from '../size.ts';
import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { AudioEngine } from '../../audio/engine/AudioEngine.ts';
import type { Actions } from '../../app/actions.ts';
import type { PatchDocument } from '../../types/patch.ts';
import type { ChannelMapSpec, ExpansionRule, ReductionRule } from '../../types/channels.ts';
import { resolveChannelMatrix } from '../../core/channels/map.ts';
import { useFrame } from '../raf.ts';
import { BUS_PRESETS, busName, channelColor, channelLabel, describeMap } from '../channels.ts';

function MapEditor({ title, spec, from, to, fromLabel, toLabel, onChange, testId }: { title: string; spec: ChannelMapSpec; from: number; to: number; fromLabel: (i: number) => string; toLabel: (i: number) => string; onChange: (m: ChannelMapSpec) => void; testId: string }) {
  const m = resolveChannelMatrix(spec, from, to);
  const { text, unrouted } = describeMap(spec, from, to);
  const auto = spec.kind === 'auto' ? spec : { kind: 'auto' as const, expansion: 'duplicate' as ExpansionRule, reduction: 'fold' as ReductionRule };
  const toMatrix = (): ChannelMapSpec => ({ kind: 'matrix', matrix: { sourceChannels: from, destChannels: to, gains: Array.from({ length: to }, (_, d) => Array.from({ length: from }, (_, s) => Math.round(m.gains[d * from + s]! * 1000) / 1000)) } });
  const cycle = (d: number, s: number) => {
    const base = spec.kind === 'matrix' ? spec : (toMatrix() as Extract<ChannelMapSpec, { kind: 'matrix' }>);
    const rows = Array.from({ length: to }, (_, r) => Array.from({ length: from }, (_, c) => base.matrix.gains[r]?.[c] ?? 0));
    const v = rows[d]![s]!;
    rows[d]![s] = v === 0 ? 1 : v >= 0.99 ? 0.707 : v >= 0.7 ? 0.5 : 0;
    onChange({ kind: 'matrix', matrix: { sourceChannels: from, destChannels: to, gains: rows } });
  };
  const big = from * to > 256;
  return (
    <section className="sp-section" data-testid={testId}>
      <h3>{title}</h3>
      <div className="sp-row">
        <select
          value={spec.kind === 'matrix' ? 'matrix' : 'rules'}
          aria-label={`${title} mode`}
          onChange={(e) => onChange(e.target.value === 'matrix' ? toMatrix() : auto)}
        >
          <option value="rules">rules</option>
          <option value="matrix">matrix</option>
        </select>
        {spec.kind === 'auto' && from < to && (
          <select value={auto.expansion} aria-label="Expansion rule" title="When there are fewer source channels than destinations" onChange={(e) => onChange({ ...auto, expansion: e.target.value as ExpansionRule })}>
            <option value="duplicate">repeat</option>
            <option value="distribute">spread out</option>
            <option value="direct">one to one</option>
          </select>
        )}
        {spec.kind === 'auto' && from > to && (
          <select value={auto.reduction} aria-label="Reduction rule" title="When there are more source channels than destinations" onChange={(e) => onChange({ ...auto, reduction: e.target.value as ReductionRule })}>
            <option value="fold">fold (keep power)</option>
            <option value="average">fold (average)</option>
            <option value="sum">fold (sum)</option>
          </select>
        )}
      </div>
      <p className="dim map-text" data-testid={`${testId}-text`}>
        {text}
      </p>
      {unrouted.length > 0 && (
        <p className="warn-text" data-testid={`${testId}-unrouted`}>
          Not routed anywhere: channel{unrouted.length > 1 ? 's' : ''} {unrouted.map((i) => fromLabel(i)).join(', ')}. Give {unrouted.length > 1 ? 'them' : 'it'} a destination in the matrix or switch to rules.
        </p>
      )}
      {big ? (
        <p className="dim">{from} × {to} is too large to draw; the rule above applies.</p>
      ) : (
        <div className="map-grid" style={{ gridTemplateColumns: `2.4em repeat(${from}, 1fr)` }} role="grid" aria-label={`${title} matrix: rows are destinations, columns are sources`}>
          <span />
          {Array.from({ length: from }, (_, s) => (
            <span key={s} className="map-head" style={{ color: channelColor(s) }} title={`Source ${fromLabel(s)}`}>
              {fromLabel(s)}
            </span>
          ))}
          {Array.from({ length: to }, (_, d) => (
            <div key={d} className="map-row" style={{ display: 'contents' }}>
              <span className="map-head">{toLabel(d)}</span>
              {Array.from({ length: from }, (_, s) => {
                const g = m.gains[d * from + s]!;
                return (
                  <button
                    key={s}
                    type="button"
                    className={`map-cell${g !== 0 ? ' on' : ''}`}
                    style={g !== 0 ? { background: channelColor(s), opacity: 0.35 + 0.65 * Math.min(1, Math.abs(g)) } : undefined}
                    title={`${fromLabel(s)} → ${toLabel(d)}: ${g === 0 ? 'off' : `${(20 * Math.log10(Math.abs(g))).toFixed(1)} dB`} (click to change; switches to matrix)`}
                    aria-label={`${fromLabel(s)} to ${toLabel(d)}: ${g === 0 ? 'off' : g.toFixed(2)}`}
                    onClick={() => cycle(d, s)}
                  />
                );
              })}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function OutputActivity({ engine, count, labels }: { engine: AudioEngine; count: number; labels: (i: number) => string }) {
  const peaks = useRef(new Float32Array(32));
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(
    () =>
      engine.onTelemetry((t) => {
        const p = peaks.current;
        for (let i = 0; i < 32; i++) p[i] = Math.max(p[i]! * 0.85, t.outPeak[i] ?? 0);
      }),
    [engine],
  );
  useFrame(() => {
    const cv = ref.current;
    const g = cv?.getContext('2d');
    if (!cv || !g) return;
    const W = cssSize(cv).w || 300;
    const H = cssSize(cv).h || 40;
    const dpr = window.devicePixelRatio || 1;
    if (cv.width !== Math.round(W * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const w = W / Math.max(1, count);
    for (let c = 0; c < count; c++) {
      const db = 20 * Math.log10(Math.max(1e-6, peaks.current[c]!));
      const h = Math.max(0, Math.min(1, (db + 60) / 60)) * (H - 12);
      g.fillStyle = channelColor(c);
      g.globalAlpha = 0.9;
      g.fillRect(c * w + 1, H - 12 - h, Math.max(1, w - 2), h);
      g.globalAlpha = 0.7;
      g.fillStyle = '#ccc';
      g.font = '9px monospace';
      g.fillText(labels(c).slice(0, 3), c * w + 2, H - 2);
    }
  });
  return <canvas ref={ref} className="ch-activity" data-testid="output-activity" aria-label="Output channel activity" />;
}

export function ChannelsPanel({ doc, engine, actions, onClose }: { doc: PatchDocument; engine: AudioEngine; actions: Actions; onClose: () => void }) {
  const st = useSyncExternalStore(engine.subscribe, engine.getStatus);
  const N = doc.audio.channels;
  const M = st.hardwareOutputChannels;
  const maxHw = st.maxHardwareChannels ?? null;
  const K = st.input.enabled ? Math.max(1, st.input.channels) : 0;
  const label = (i: number) => channelLabel(doc.audio.labels, i);
  const custom = !BUS_PRESETS.some((p) => p.n === N);
  return (
    <aside className="side-panel channels-panel" role="dialog" aria-label="Channels" data-testid="channels-panel">
      <header className="sp-head">
        <h2>Channels</h2>
        <span className="dim">
          bus {N} ({busName(N)}) → outputs {M}
        </span>
        <button type="button" className="icon close" aria-label="Close channels" onClick={onClose}>
          ×
        </button>
      </header>
      <div className="sp-body">
        <section className="sp-section">
          <h3>Bus</h3>
          <div className="preset-row" role="radiogroup" aria-label="Bus channels">
            {BUS_PRESETS.map((p) => (
              <button key={p.n} type="button" role="radio" aria-checked={N === p.n} className={`toggle small${N === p.n ? ' on' : ''}`} onClick={() => actions.setChannels(p.n)} data-testid={`bus-${p.n}`}>
                {p.name}
              </button>
            ))}
            <label className="tb-field" title="Any width from 1 to 32">
              <input type="number" min={1} max={32} value={N} style={{ width: '4em' }} className={custom ? 'on' : undefined} aria-label="Bus channels (custom)" onChange={(e) => Number.isFinite(Number(e.target.value)) && actions.setChannels(Number(e.target.value))} />
            </label>
          </div>
          <p className="dim">Every module processes {N} discrete channel{N > 1 ? 's' : ''}. No speaker layout is assumed; channel order is yours to define. Changing the width crossfades.</p>
        </section>

        <section className="sp-section">
          <h3>Outputs</h3>
          <div className="sp-row">
            <select
              value={doc.audio.outputs === null ? 'auto' : String(doc.audio.outputs)}
              aria-label="Hardware outputs"
              data-testid="outputs-select"
              onChange={(e) => actions.setOutputs(e.target.value === 'auto' ? null : Number(e.target.value))}
            >
              <option value="auto">auto ({Math.min(Math.max(2, N), maxHw ?? Math.max(2, N))})</option>
              {Array.from({ length: maxHw ?? 2 }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <span className="dim grow">{maxHw === null ? 'device not opened yet (Start audio)' : `this device offers ${maxHw} output${maxHw > 1 ? 's' : ''}`}</span>
          </div>
          {doc.audio.outputs !== null && maxHw !== null && doc.audio.outputs > maxHw && <p className="warn-text">The patch asks for {doc.audio.outputs} outputs; this device has {maxHw}, so {maxHw} are used and the map folds to them.</p>}
          {st.state !== 'closed' && <OutputActivity engine={engine} count={M} labels={(i) => String(i + 1)} />}
        </section>

        <MapEditor title={`Bus → outputs (${N} → ${M})`} spec={doc.audio.outputMap} from={N} to={M} fromLabel={label} toLabel={(i) => `o${i + 1}`} onChange={(m) => actions.setChannelMap('output', m)} testId="output-map" />
        {K > 0 ? (
          <MapEditor title={`Input → bus (${K} → ${N})`} spec={doc.audio.inputMap} from={K} to={N} fromLabel={(i) => `i${i + 1}`} toLabel={label} onChange={(m) => actions.setChannelMap('input', m)} testId="input-map" />
        ) : (
          <section className="sp-section">
            <h3>Input → bus</h3>
            <p className="dim">Enable the audio input (engine panel) to map its channels onto the bus.</p>
          </section>
        )}

        <section className="sp-section">
          <h3>Labels</h3>
          <div className="label-grid">
            {Array.from({ length: N }, (_, i) => (
              <label key={i} className="label-cell">
                <span className="swatch" style={{ background: channelColor(i) }} />
                <span className="dim">{i + 1}</span>
                <input value={doc.audio.labels[i] ?? ''} placeholder={String(i + 1)} maxLength={24} aria-label={`Label for channel ${i + 1}`} onChange={(e) => actions.setChannelLabel(i, e.target.value)} onBlur={actions.endGesture} />
              </label>
            ))}
          </div>
        </section>
      </div>
    </aside>
  );
}
