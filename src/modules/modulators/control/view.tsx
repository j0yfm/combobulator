/**
 * Control view: a large macro fader with the live output value, the response
 * curve (mapping, scaling, min/max, polarity, offset) with the current
 * position, the source settings and the destinations.
 */
import { useRef } from 'react';
import type { ModuleViewProps } from '../../../ui/workspace/moduleView.ts';
import { ModulatorView } from '../../../ui/modulation/ModulatorView.tsx';
import { ParamField } from '../../../ui/controls/ParamField.tsx';
import { useFrame } from '../../../ui/raf.ts';
import { engine } from '../../../app/engine.ts';
import { controlMap } from './map.ts';

export function ControlView(props: ModuleViewProps) {
  const { module, layout, setParam, endGesture } = props;
  const spec = (id: string) => layout.specs[layout.indexOf[id]!]!;
  const val = (id: string) => module.params[id] ?? spec(id).default;
  const out = useRef<HTMLSpanElement>(null);
  const bar = useRef<HTMLSpanElement>(null);
  const dot = useRef<SVGCircleElement>(null);
  const bipolar = val('polarity') >= 0.5;
  const lo = val('min');
  const hi = val('max');
  const off = val('offset');
  const mapping = val('mapping') | 0;
  const c = val('curve');
  const outOf = (u: number) => {
    let v = lo + (hi - lo) * controlMap(mapping, c, u);
    if (bipolar) v = 2 * v - 1;
    v += off;
    return Math.max(bipolar ? -1 : 0, Math.min(1, v));
  };
  const W = 200;
  const H = 54;
  const yOf = (v: number) => H - 3 - ((v - (bipolar ? -1 : 0)) / (bipolar ? 2 : 1)) * (H - 6);
  let d = '';
  for (let k = 0; k <= 60; k++) d += `${k ? 'L' : 'M'}${((k / 60) * W).toFixed(1)},${yOf(outOf(k / 60)).toFixed(1)}`;

  useFrame(() => {
    const h = engine.getModSourceHistory(module.id);
    if (!h || h.write === 0) return;
    const v = h.data[(h.write - 1) % h.data.length]!;
    if (out.current) out.current.textContent = `${v >= 0 && bipolar ? '+' : ''}${(v * 100).toFixed(1)}%`;
    if (bar.current) {
      const z = bipolar ? 50 : 0;
      const p = bipolar ? 50 + v * 50 : v * 100;
      bar.current.style.left = `${Math.min(z, p)}%`;
      bar.current.style.width = `${Math.abs(p - z)}%`;
    }
    if (dot.current) dot.current.setAttribute('cy', String(yOf(v)));
  });

  const extra = (
    <div className="params macro">
      <div className="macro-fader">
        <ParamField spec={spec('value')} value={val('value')} onChange={(v) => setParam('value', v)} onGestureEnd={endGesture} label="Macro" />
      </div>
      <div className="macro-out" title="The Control's output right now (before each destination's own scaling)">
        <span className="dim small">Output</span>
        <span className="macro-meter">
          <span ref={bar} />
        </span>
        <span ref={out} className="macro-num">
          —
        </span>
      </div>
      <svg className="macro-curve" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Response curve: Value (left to right) to output (bottom to top)">
        {bipolar && <line x1="0" x2={W} y1={yOf(0)} y2={yOf(0)} className="axis" />}
        <path d={d} />
        <line x1={val('value') * W} x2={val('value') * W} y1="0" y2={H} className="pos" />
        <circle ref={dot} cx={val('value') * W} cy={yOf(outOf(val('value')))} r="3" />
      </svg>
    </div>
  );
  // The macro fader is shown above, so the generic list skips it.
  const rest = { ...props, layout: { ...layout, specs: layout.specs.filter((s) => s.id !== 'value') } };
  return <ModulatorView {...rest} extra={extra} />;
}
