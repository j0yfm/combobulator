/**
 * Peak view: Trigger button (flashes on every trigger from any source), the
 * envelope contour drawn from its parameters, a scope of its activity with
 * each destination's own envelope, the trigger sources (audio input meter
 * against the threshold, module events, modulation Trig in, clock), the
 * envelope settings and the destinations.
 */
import { useRef } from 'react';
import type { ModuleViewProps } from '../../../ui/workspace/moduleView.ts';
import type { ParamSpec } from '../../../types/parameters.ts';
import { SourceScope } from '../../../ui/modulation/SourceScope.tsx';
import { DestinationList } from '../../../ui/modulation/DestinationList.tsx';
import { ParamField } from '../../../ui/controls/ParamField.tsx';
import { useFrame } from '../../../ui/raf.ts';
import { engine } from '../../../app/engine.ts';
import { useWorkspace } from '../../../ui/workspace/WorkspaceContext.tsx';
import type { ModuleId } from '../../../types/common.ts';

const W = 200;
const H = 46;

/** Envelope contour (A, H, D, S for Gate, R) on a time axis scaled to its total length. */
function contour(v: (id: string) => number): string {
  const a = v('attack');
  const h = v('hold');
  const d = v('decay');
  const g = v('gate');
  const r = v('release');
  const sus = v('sustain');
  const lvl = v('level');
  const k = Math.pow(2, 2 * v('curve'));
  const total = a + h + d + g + r || 1;
  const pts: string[] = [];
  const Y = (l: number) => H - 2 - Math.pow(Math.max(0, l), k) * lvl * (H - 4);
  const seg = (t0: number, dt: number, l0: number, l1: number) => {
    for (let i = 0; i <= 16; i++) {
      const t = t0 + (dt * i) / 16;
      pts.push(`${((t / total) * W).toFixed(1)},${Y(l0 + ((l1 - l0) * i) / 16).toFixed(1)}`);
    }
  };
  seg(0, a, 0, 1);
  seg(a, h, 1, 1);
  seg(a + h, d, 1, sus);
  seg(a + h + d, g, sus, sus);
  seg(a + h + d + g, r, sus, 0);
  return `M${pts.join('L')}`;
}

export function PeakView(props: ModuleViewProps) {
  const { module, layout, setParam, endGesture, setConfig, services } = props;
  const ws = useWorkspace();
  const spec = (id: string): ParamSpec => layout.specs[layout.indexOf[id]!]!;
  const val = (id: string) => module.params[id] ?? spec(id).default;
  const field = (id: string, label?: string) => <ParamField key={id} spec={spec(id)} value={val(id)} onChange={(x) => setParam(id, x)} onGestureEnd={endGesture} {...(label ? { label } : {})} />;
  const btn = useRef<HTMLButtonElement>(null);
  const lvl = useRef<HTMLSpanElement>(null);
  const thr = useRef<HTMLSpanElement>(null);
  const count = useRef<HTMLSpanElement>(null);
  const lastCount = useRef(-1);

  const conns = ws.doc.graph.modulation.filter((c) => c.sourceId === module.id);
  const inputConnected = ws.doc.graph.audio.some((c) => c.to.kind === 'module' && c.to.moduleId === module.id);
  const emitters = ws.doc.graph.modules.filter((m) => m.id !== module.id && (ws.registry.get(m.type)?.events?.length ?? 0) > 0);
  const listen = String(module.config['listen'] ?? '');
  const listenEvent = String(module.config['listenEvent'] ?? '');
  const listenEvents = ws.registry.get(ws.doc.graph.modules.find((m) => m.id === listen)?.type ?? '')?.events ?? [];

  useFrame(() => {
    const st = engine.getModSourceStats(module.id);
    if (!st) return;
    const pos = (x: number) => Math.max(0, Math.min(1, (20 * Math.log10(Math.max(1e-6, x)) + 60) / 60)) * 100;
    if (lvl.current) lvl.current.style.width = `${pos(st[0]!)}%`;
    if (thr.current) thr.current.style.left = `${pos(st[1]!)}%`;
    const n = st[2]!;
    if (lastCount.current >= 0 && n !== lastCount.current && btn.current) {
      btn.current.classList.remove('flash');
      void btn.current.offsetWidth; // restart the CSS animation
      btn.current.classList.add('flash');
    }
    if (count.current && n !== lastCount.current) count.current.textContent = `${n} shared trigger${n === 1 ? "" : "s"} (button, audio, events, Trig in)`;
    lastCount.current = n;
  });

  const extra = (
    <div className="params peak-top">
      <button ref={btn} type="button" className="trigger-btn" title="Fire the envelope on every destination (always fires, ignoring Probability)" onPointerDown={() => services.command('trigger')}>
        ● Trigger
      </button>
      <svg className="env-contour" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Envelope contour: attack, hold, decay, sustain for the gate time, release">
        <path d={contour(val)} />
      </svg>
      <SourceScope moduleId={module.id} conns={conns} polarity="unipolar" label={module.name} height={46} />
      <span ref={count} className="dim small">
        No shared triggers yet (each destination’s clock fires on its own)
      </span>
    </div>
  );

  // Envelope, then trigger sources, then the destinations (custom layout, no generic list).
  return (
    <>
      {extra}
      <div className="params">
        {field('attack')}
        {field('hold')}
        {field('decay')}
        {field('sustain')}
        {field('gate')}
        {field('release')}
        {field('curve', 'Shape')}
        {field('level')}
        {field('retrigger')}
        {field('variation')}
        <details className="param-group" open>
          <summary>Trigger sources</summary>
          <div className="trig-src">
            {field('audio', 'Audio in')}
            {field('sensitivity')}
            <div className="trig-meter" title="Trig input level (bar) against the threshold (line)">
              <span ref={lvl} className="lvl" />
              <span ref={thr} className="thr" />
            </div>
            {!inputConnected && <p className="dim small">Connect any audio output to this card’s Trig input (left port) to trigger from sound.</p>}
            {field('holdoff')}
            <label className="select-field" title="Fire on another module’s events">
              <span>Events</span>
              <select value={listen} onChange={(e) => setConfig({ listen: e.target.value, listenEvent: '' })}>
                <option value="">none</option>
                {emitters.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
            {listen && (
              <label className="select-field">
                <span>Event</span>
                <select value={listenEvent} onChange={(e) => setConfig({ listenEvent: e.target.value })}>
                  <option value="">any</option>
                  {listenEvents.map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {field('trigIn')}
            {field('clock')}
            {field('clockRate')}
            {field('probability')}
            {field('jitter')}
          </div>
        </details>
      </div>
      <DestinationList sourceId={module.id as ModuleId} />
    </>
  );
}

