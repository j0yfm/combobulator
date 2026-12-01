/**
 * Pitch view: mode, a readout of what the module is doing (combined ratio in
 * semitones, or the shift in Hz), and the controls relevant to the mode.
 */
import type { ModuleViewProps } from '../../../ui/workspace/moduleView.ts';
import { ParamField } from '../../../ui/controls/ParamField.tsx';
import { PITCH_FFT_SIZES, pitchRatio } from './descriptor.ts';

export function PitchView({ module, layout, setParam, endGesture, setConfig }: ModuleViewProps) {
  const spec = (id: string) => layout.specs[layout.indexOf[id]!]!;
  const val = (id: string) => module.params[id] ?? spec(id).default;
  const field = (id: string, label?: string) => <ParamField key={id} spec={spec(id)} value={val(id)} onChange={(v) => setParam(id, v)} onGestureEnd={endGesture} {...(label ? { label } : {})} />;
  const mode = val('mode') | 0;
  const r = pitchRatio(val('transpose'), val('fine'), val('ratio'));
  const st = 12 * Math.log2(r);
  const shift = val('shift');
  const fftSize = Number(module.config['fftSize'] ?? 2048);
  const readout =
    mode === 2
      ? `every partial ${shift >= 0 ? '+' : ''}${shift.toFixed(1)} Hz`
      : `×${r.toFixed(3)}  (${st >= 0 ? '+' : ''}${st.toFixed(2)} st)${mode === 1 && shift !== 0 ? `  ${shift >= 0 ? '+' : ''}${shift.toFixed(0)} Hz` : ''}`;
  return (
    <div className="params">
      {field('mode')}
      <p className="pitch-readout" title="What the module is doing right now (nominal values)">
        {readout}
      </p>
      {mode !== 2 && (
        <>
          {field('transpose')}
          {field('fine')}
          {field('ratio')}
        </>
      )}
      {mode !== 0 && field('shift')}
      {mode === 0 && (
        <>
          {field('grain')}
          {field('jitter')}
        </>
      )}
      {mode === 1 && (
        <label className="select-field" title="FFT size: larger = cleaner on tones, more transient smearing and latency (latency = size)">
          <span>FFT</span>
          <select value={fftSize} onChange={(e) => setConfig({ fftSize: Number(e.target.value) })}>
            {PITCH_FFT_SIZES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      )}
      {field('mix')}
      {field('gain')}
    </div>
  );
}
