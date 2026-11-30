/**
 * Time view: delay time and feedback first, the loop's tone controls, then a
 * strip of tap tiles (on/off, ratio at a glance) with the selected tap's
 * controls below.
 */
import { useState } from 'react';
import type { ModuleViewProps } from '../../../ui/workspace/moduleView.ts';
import { ParamField } from '../../../ui/controls/ParamField.tsx';
import { formatValue } from '../../../core/parameters/format.ts';
import { TIME_MAX_TAPS, tapCount, tapParamId } from './descriptor.ts';

const MAX_SECONDS = [1, 2, 5, 10, 20, 30];

export function TimeView({ module, layout, setParam, endGesture, setConfig }: ModuleViewProps) {
  const [sel, setSel] = useState(0);
  const spec = (id: string) => layout.specs[layout.indexOf[id]!]!;
  const val = (id: string) => module.params[id] ?? spec(id).default;
  const field = (id: string, label?: string) => {
    const s = spec(id);
    return <ParamField key={id} spec={s} value={val(id)} onChange={(v) => setParam(id, v)} onGestureEnd={endGesture} {...(label ? { label } : {})} />;
  };
  const taps = tapCount(module.config);
  const k = Math.min(sel, taps - 1);
  const maxSec = Number(module.config['maxSeconds'] ?? 10);
  const tapMs = (i: number) => val('time') * val(tapParamId(i, 'ratio'));

  return (
    <div className="params">
      {field('time')}
      {field('feedback')}
      <div className="row2">
        {field('lowcut')}
        {field('hicut')}
      </div>
      <div className="row2">
        {field('drive')}
        {field('diffuse')}
      </div>
      {field('cross')}
      <div className="row2">
        {field('mode')}
        {val('mode') < 0.5 ? field('glide') : <span />}
      </div>
      {field('mix')}
      {field('gain')}
      <div className="row2">
        <label className="select-field" title="Number of taps (changing it keeps existing settings)">
          <span>Taps</span>
          <select value={taps} onChange={(e) => setConfig({ taps: Number(e.target.value) })}>
            {Array.from({ length: TIME_MAX_TAPS }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label className="select-field" title="Longest delay time (memory: about 0.4 MB per second per channel at 48 kHz)">
          <span>Max</span>
          <select value={maxSec} onChange={(e) => setConfig({ maxSeconds: Number(e.target.value) })}>
            {MAX_SECONDS.map((n) => (
              <option key={n} value={n}>
                {n} s
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="tiles" role="tablist" aria-label="Taps">
        {Array.from({ length: taps }, (_, i) => {
          const on = val(tapParamId(i, 'on')) >= 0.5;
          return (
            <button
              key={i}
              type="button"
              role="tab"
              aria-selected={i === k}
              className={`tile${i === k ? ' sel' : ''}${on ? ' on' : ''}`}
              title={`Tap ${i + 1}: ${on ? 'on' : 'off'}, ${tapMs(i).toFixed(0)} ms, ${formatValue(spec(tapParamId(i, 'level')), val(tapParamId(i, 'level')))}. Double-click toggles on/off.`}
              onClick={() => setSel(i)}
              onDoubleClick={() => setParam(tapParamId(i, 'on'), on ? 0 : 1)}
            >
              <span className="tile-n">{i + 1}</span>
              <span className="tile-w">{tapMs(i) < 1000 ? `${tapMs(i).toFixed(0)}` : `${(tapMs(i) / 1000).toFixed(1)}s`}</span>
            </button>
          );
        })}
      </div>
      <div className="component" role="tabpanel" aria-label={`Tap ${k + 1}`}>
        {field(tapParamId(k, 'on'), `Tap ${k + 1}`)}
        {field(tapParamId(k, 'ratio'))}
        {field(tapParamId(k, 'level'))}
        {field(tapParamId(k, 'pos'))}
        {field(tapParamId(k, 'send'))}
      </div>
    </div>
  );
}
