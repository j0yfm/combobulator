/**
 * Gen view: a strip of component tiles (on/off, waveform, frequency at a
 * glance); the selected component's parameters below; generator-level
 * controls at the top.
 */
import { useState } from 'react';
import type { ModuleViewProps } from '../../../ui/workspace/moduleView.ts';
import { ParamField } from '../../../ui/controls/ParamField.tsx';
import { formatValue } from '../../../core/parameters/format.ts';
import { GEN_COMPONENT_PARAMS, GEN_MAX_COMPONENTS, GEN_WAVEFORMS, componentParamId } from './descriptor.ts';

const WAVE_ABBR: Record<string, string> = { sine: 'SIN', triangle: 'TRI', saw: 'SAW', square: 'SQR', pulse: 'PLS', white: 'WHT', pink: 'PNK' };

export function GenView({ module, layout, setParam, endGesture, setConfig, services }: ModuleViewProps) {
  const [sel, setSel] = useState(0);
  const spec = (id: string) => layout.specs[layout.indexOf[id]!]!;
  const val = (id: string) => module.params[id] ?? spec(id).default;
  const count = Number(module.config['components'] ?? 8);
  const c = Math.min(sel, count - 1);
  const field = (id: string, label?: string) => {
    const s = spec(id);
    const props = { spec: s, value: val(id), onChange: (v: number) => setParam(id, v), onGestureEnd: endGesture };
    return <ParamField key={id} {...props} {...(label ? { label } : {})} />;
  };
  const wave = GEN_WAVEFORMS[val(componentParamId(c, 'wave'))] ?? 'sine';
  const refSel = val(componentParamId(c, 'ref'));
  const follows = refSel > 0 && refSel <= c;

  return (
    <div className="params">
      <div className="row2">
        {field('gain')}
        {field('spread')}
      </div>
      {field('detune')}
      <div className="row2">
        {field('headroom')}
        <button type="button" title="Randomise the components (harmonic, inharmonic, cluster, spread or sub families; undo with Ctrl+Z)" onClick={services.randomize}>
          ⚄ Random
        </button>
      </div>
      <div className="row2">
        <label className="select-field" title="Number of components (changing it keeps existing settings)">
          <span>Comps</span>
          <select value={count} onChange={(e) => setConfig({ components: Number(e.target.value) })}>
            {Array.from({ length: GEN_MAX_COMPONENTS }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <span />
      </div>

      <div className="tiles" role="tablist" aria-label="Components">
        {Array.from({ length: count }, (_, i) => {
          const on = val(componentParamId(i, 'on')) >= 0.5;
          const w = GEN_WAVEFORMS[val(componentParamId(i, 'wave'))] ?? 'sine';
          const ref = val(componentParamId(i, 'ref'));
          const freqText = ref > 0 && ref <= i ? `C${ref} ${formatValue(spec(componentParamId(i, 'ratio')), val(componentParamId(i, 'ratio')))}` : formatValue(spec(componentParamId(i, 'freq')), val(componentParamId(i, 'freq')));
          const ampDb = val(componentParamId(i, 'amp'));
          const ampFrac = Math.max(0, Math.min(1, (ampDb + 60) / 60));
          return (
            <button
              key={i}
              type="button"
              role="tab"
              aria-selected={i === c}
              className={`tile${i === c ? ' sel' : ''}${on ? ' on' : ''}`}
              title={`Component ${i + 1}: ${on ? 'on' : 'off'}, ${w}, ${freqText}, ${formatValue(spec(componentParamId(i, 'amp')), ampDb)}. Double-click toggles on/off.`}
              onClick={() => setSel(i)}
              onDoubleClick={() => setParam(componentParamId(i, 'on'), on ? 0 : 1)}
            >
              <span className="tile-n">{i + 1}</span>
              <span className="tile-w">{WAVE_ABBR[w]}</span>
              <span className="tile-amp" style={{ width: `${Math.round(ampFrac * 100)}%` }} aria-hidden="true" />
            </button>
          );
        })}
      </div>

      <div className="component" role="tabpanel" aria-label={`Component ${c + 1}`}>
        <div className="row2">
          {field(componentParamId(c, 'on'), `Comp ${c + 1}`)}
          {field(componentParamId(c, 'wave'))}
        </div>
        {field(componentParamId(c, 'ref'), 'Follows')}
        {GEN_COMPONENT_PARAMS.filter((p) => {
          if (p === 'on' || p === 'wave' || p === 'ref') return false;
          if (p === 'width') return wave === 'pulse';
          // A component that follows another uses its ratio; a free one uses its own frequency.
          if (p === 'freq') return !follows;
          if (p === 'ratio') return follows;
          return true;
        }).map((p) => field(componentParamId(c, p)))}
      </div>
    </div>
  );
}
