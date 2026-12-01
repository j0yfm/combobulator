/**
 * Band view: live input (grey) and output (amber) spectra with the gain curve
 * the DSP applies (computed with the same shape.ts), then grouped controls.
 * Drag on the display to move the band (left/right = Freq, up/down = In band gain).
 */
import { useRef } from 'react';
import type { ModuleViewProps } from '../../../ui/workspace/moduleView.ts';
import { ParamField } from '../../../ui/controls/ParamField.tsx';
import { fitCanvas, useAnalysis } from '../../../ui/visualization/useAnalysis.ts';
import { bandGain } from './shape.ts';
import { BAND_FFT_SIZES, BAND_SPECTRUM_BINS } from './descriptor.ts';

const F0 = 20;
const DB_TOP = 12;
const DB_BOTTOM = -84;

export function BandView({ module, layout, setParam, endGesture, setConfig, services }: ModuleViewProps) {
  const spec = (id: string) => layout.specs[layout.indexOf[id]!]!;
  const val = (id: string) => module.params[id] ?? spec(id).default;
  const field = (id: string, label?: string) => <ParamField key={id} spec={spec(id)} value={val(id)} onChange={(v) => setParam(id, v)} onGestureEnd={endGesture} {...(label ? { label } : {})} />;
  const cv = useRef<HTMLCanvasElement>(null);
  const sr = useRef(48000);
  const drag = useRef(false);
  const fftSize = Number(module.config['fftSize'] ?? 2048);

  const shape = {
    freq: val('freq'),
    width: val('width'),
    inDb: val('inGain') <= -60 ? -120 : val('inGain'),
    outDb: val('outGain') <= -60 ? -120 : val('outGain'),
    soft: val('soft'),
    tilt: val('tilt'),
    stripes: val('stripes'),
    stripeDepth: val('stripeDepth'),
    stripePhase: val('stripePhase'),
  };

  useAnalysis(
    services,
    0,
    (data) => {
      const c = cv.current;
      const fit = c && fitCanvas(c);
      if (!fit) return;
      const { g, W, H } = fit;
      if (data) sr.current = data[BAND_SPECTRUM_BINS * 2] ?? 48000;
      const f1 = sr.current / 2;
      const X = (f: number) => (Math.log(f / F0) / Math.log(f1 / F0)) * W;
      const Y = (db: number) => ((DB_TOP - Math.max(DB_BOTTOM, Math.min(DB_TOP, db))) / (DB_TOP - DB_BOTTOM)) * H;
      g.fillStyle = '#0d0d0f';
      g.fillRect(0, 0, W, H);
      g.fillStyle = '#222';
      for (const f of [100, 1000, 10000]) g.fillRect(Math.round(X(f)), 0, 1, H);
      g.fillRect(0, Math.round(Y(0)), W, 1);
      // Selected band
      const lo = shape.freq * Math.pow(2, -shape.width / 2);
      const hi = shape.freq * Math.pow(2, shape.width / 2);
      g.fillStyle = 'rgba(232,184,74,0.06)';
      g.fillRect(X(lo), 0, X(hi) - X(lo), H);
      const spectrum = (off: number, color: string, fill: boolean) => {
        if (!data) return;
        g.beginPath();
        g.moveTo(0, H);
        for (let i = 0; i < BAND_SPECTRUM_BINS; i++) g.lineTo(((i + 0.5) / BAND_SPECTRUM_BINS) * W, Y(data[off + i]!));
        g.lineTo(W, H);
        if (fill) {
          g.fillStyle = color;
          g.fill();
        } else {
          g.strokeStyle = color;
          g.lineWidth = 1.2;
          g.stroke();
        }
      };
      spectrum(0, 'rgba(140,140,150,0.35)', true);
      spectrum(BAND_SPECTRUM_BINS, '#e8b84a', false);
      // Gain curve (what the DSP applies), 0 dB at the centre line.
      g.strokeStyle = '#6fc3ff';
      g.lineWidth = 1.5;
      g.beginPath();
      for (let x = 0; x <= W; x += 2) {
        const f = F0 * Math.pow(f1 / F0, x / W);
        const gain = bandGain(f, shape);
        const y = Y(gain > 0 ? 20 * Math.log10(gain) : DB_BOTTOM);
        if (x === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.stroke();
      if (!data) {
        g.fillStyle = '#666';
        g.font = '10px system-ui, sans-serif';
        g.fillText('Start audio to see the spectrum', 6, 14);
      }
    },
    [JSON.stringify(shape)],
  );

  const fromPointer = (e: React.PointerEvent) => {
    const r = cv.current!.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    setParam('freq', F0 * Math.pow(sr.current / 2 / F0, x));
    setParam('inGain', Math.max(-60, Math.min(24, DB_TOP - y * (DB_TOP - DB_BOTTOM))));
  };

  return (
    <div className="params">
      <canvas
        ref={cv}
        className="spectrum"
        role="img"
        aria-label="Spectrum: input (grey), output (amber) and the applied gain curve (blue). Drag to move the band."
        title="Drag: left/right moves the band, up/down sets its gain"
        onPointerDown={(e) => {
          (e.target as Element).setPointerCapture(e.pointerId);
          drag.current = true;
          fromPointer(e);
        }}
        onPointerMove={(e) => drag.current && fromPointer(e)}
        onPointerUp={() => {
          drag.current = false;
          endGesture();
        }}
      />
      {field('freq')}
      {field('width')}
      {field('inGain')}
      {field('outGain')}
      {field('soft')}
      <details className="param-group" open>
        <summary>Movement</summary>
        {field('shift')}
        {field('stretch')}
        {field('blur')}
        {field('freeze')}
      </details>
      <details className="param-group">
        <summary>Shaping</summary>
        {field('tilt')}
        {field('stripes')}
        {field('stripeDepth', 'Stripe depth')}
        {field('stripePhase', 'Stripe phase')}
        {field('drift')}
        {field('gate')}
        {field('gateMode')}
        {field('diffuse')}
      </details>
      {field('mix')}
      {field('gain')}
      <div className="row2">
        {field('window')}
        <label className="select-field" title="FFT size: frequency resolution vs. latency (latency = size)">
          <span>FFT</span>
          <select value={fftSize} onChange={(e) => setConfig({ fftSize: Number(e.target.value) })}>
            {BAND_FFT_SIZES.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}
