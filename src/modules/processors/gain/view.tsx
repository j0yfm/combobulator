/** Gain view: main gains, channel shaping, and per-channel trims for the active bus width. */
import type { ModuleViewProps } from '../../../ui/workspace/moduleView.ts';
import { ParamField } from '../../../ui/controls/ParamField.tsx';
import { laneParamId } from './descriptor.ts';
import { DbMeter } from '../../../ui/visualization/DbMeter.tsx';

export function GainView({ module, layout, channels, setParam, endGesture, services }: ModuleViewProps) {
  const spec = (id: string) => layout.specs[layout.indexOf[id]!]!;
  const field = (id: string, label?: string) => {
    const s = spec(id);
    const props = { spec: s, value: module.params[id] ?? s.default, onChange: (v: number) => setParam(id, v), onGestureEnd: endGesture };
    return <ParamField key={id} {...props} {...(label ? { label } : {})} />;
  };
  const laneControls = Number(module.config['laneControls'] ?? 8);
  const shown = Math.min(channels, laneControls);

  return (
    <div className="params">
      <DbMeter levels={services.levels} label={module.name} />
      {field('input')}
      {field('gain')}
      {field('balance')}
      {field('width')}
      <div className="row2">
        {field('rotate')}
        {field('invert')}
      </div>
      {field('mix')}
      <details className="param-group">
        <summary>
          Channels ({shown}
          {channels > laneControls ? `; lanes beyond ${laneControls} reuse controls` : ''})
        </summary>
        {Array.from({ length: shown }, (_, l) => (
          <div key={l} className="lane-row">
            {field(laneParamId(l, 'trim'))}
            {field(laneParamId(l, 'mute'), 'M')}
          </div>
        ))}
      </details>
    </div>
  );
}
