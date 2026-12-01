/**
 * Comb view: the voices on a log-frequency axis (height = level after Voice
 * tilt, colour position = placement across channels), with their harmonic
 * series faintly behind, then the controls.
 */
import type { ModuleViewProps } from '../../../ui/workspace/moduleView.ts';
import { ParamField } from '../../../ui/controls/ParamField.tsx';
import { combVoiceRatio } from './descriptor.ts';

const W = 220;
const H = 56;
const F0 = 20;
const F1 = 20000;
const X = (f: number) => (Math.log(f / F0) / Math.log(F1 / F0)) * W;

function Line(props: { x1: number; x2: number; y1: number; y2: number; stroke: string; strokeOpacity: number; strokeWidth: number }) {
  return <line {...props} />;
}

export function CombView({ module, layout, setParam, endGesture }: ModuleViewProps) {
  const spec = (id: string) => layout.specs[layout.indexOf[id]!]!;
  const val = (id: string) => module.params[id] ?? spec(id).default;
  const field = (id: string, label?: string) => <ParamField key={id} spec={spec(id)} value={val(id)} onChange={(v) => setParam(id, v)} onGestureEnd={endGesture} {...(label ? { label } : {})} />;
  const voices = Math.max(1, Math.round(val('voices')));
  const relation = val('relation') | 0;
  const negative = (val('polarity') | 0) === 1;
  const lines: ReturnType<typeof Line>[] = [];
  for (let v = 0; v < voices; v++) {
    const f = val('freq') * combVoiceRatio(relation, v, val('interval'), val('stretch'));
    if (f >= F1) continue;
    const level = Math.pow(10, (val('tilt') * v) / 20);
    const pos = voices > 1 ? (-1 + (2 * v) / (voices - 1)) * val('distribute') : 0;
    const hue = 200 + pos * 60;
    // The resonances of this voice: k·f (positive) or (k − ½)·f (negative feedback).
    for (let k = 1; k <= 24; k++) {
      const fk = negative ? (k - 0.5) * f : k * f;
      if (fk >= F1) break;
      lines.push(<Line key={`${v}-${k}`} x1={X(fk)} x2={X(fk)} y1={H} y2={H - (H - 6) * level * (k === 1 ? 1 : 0.35)} stroke={`hsl(${hue} 70% 65%)`} strokeOpacity={k === 1 ? 0.95 : 0.25} strokeWidth={k === 1 ? 2 : 1} />);
    }
  }
  return (
    <div className="params">
      <svg className="comb-voices" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label="Comb voices on a log frequency axis (bright) with their resonances (faint)">
        {[100, 1000, 10000].map((f) => (
          <line key={f} x1={X(f)} x2={X(f)} y1={0} y2={H} className="grid" />
        ))}
        {lines}
      </svg>
      {field('freq')}
      {field('voices')}
      {field('relation')}
      {relation === 5 && field('interval')}
      {relation === 6 && field('stretch')}
      {field('decay')}
      {field('damping')}
      {field('polarity')}
      {field('structure')}
      {field('spread')}
      {field('distribute')}
      {field('tilt')}
      {field('drive')}
      {field('mix')}
      {field('gain')}
    </div>
  );
}
