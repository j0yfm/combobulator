/**
 * Channels view: the placement as a grid (rows = sources after folding, columns =
 * output channels; brightness = gain at the current Rotate), with live input and
 * output levels per channel underneath, then the controls.
 */
import { useRef } from 'react';
import type { ModuleViewProps } from '../../../ui/workspace/moduleView.ts';
import { ParamField } from '../../../ui/controls/ParamField.tsx';
import { fitCanvas, useAnalysis } from '../../../ui/visualization/useAnalysis.ts';
import { channelColor } from '../../../ui/channels.ts';
import { newPlacement, placeChannels } from './placement.ts';

export function ChannelsView({ module, layout, channels, setParam, endGesture, services }: ModuleViewProps) {
  const spec = (id: string) => layout.specs[layout.indexOf[id]!]!;
  const val = (id: string) => module.params[id] ?? spec(id).default;
  const field = (id: string) => <ParamField key={id} spec={spec(id)} value={val(id)} onChange={(v) => setParam(id, v)} onGestureEnd={endGesture} />;
  const N = channels;
  const K = Math.max(1, Math.min(N, Math.round(val('inputs'))));
  const M = Math.max(1, Math.min(N, Math.round(val('outputs'))));
  const place = useRef(newPlacement());
  placeChannels(place.current, val('layout') | 0, K, M, val('spread'), val('rotate'));
  const levels = useRef<HTMLCanvasElement>(null);
  const peaks = useRef(new Float32Array(64));
  useAnalysis(
    services,
    0,
    (data) => {
      const cv = levels.current;
      if (!cv) return;
      const f = fitCanvas(cv);
      if (!f) return;
      const { g, W, H } = f;
      const pk = peaks.current;
      if (data) for (let i = 0; i < 64; i++) pk[i] = Math.max(pk[i]! * 0.8, data[i] ?? 0);
      g.clearRect(0, 0, W, H);
      const w = W / N;
      const row = (H - 2) / 2;
      for (let r = 0; r < 2; r++) {
        for (let c = 0; c < N; c++) {
          const db = 20 * Math.log10(Math.max(1e-6, pk[r * 32 + c]!));
          const h = Math.max(0, Math.min(1, (db + 60) / 60)) * row;
          g.fillStyle = channelColor(c);
          g.globalAlpha = r === 1 && c >= M ? 0.25 : 0.85;
          g.fillRect(c * w + 1, r * (row + 2) + row - h, Math.max(1, w - 2), h);
        }
      }
      g.globalAlpha = 1;
    },
    [N, M],
  );
  const pl = place.current;
  return (
    <div className="params">
      <div className="ch-grid" style={{ gridTemplateColumns: `repeat(${M}, 1fr)` }} role="img" aria-label={`${K} source channel${K > 1 ? 's' : ''} placed on ${M} output${M > 1 ? 's' : ''}`} data-testid="channels-grid">
        {Array.from({ length: K * M }, (_, i) => {
          const k = Math.floor(i / M);
          const d = i % M;
          const gn = pl.gains[d * 32 + k]!;
          return <span key={i} className="ch-cell" style={{ background: gn > 0 ? channelColor(k) : undefined, opacity: gn > 0 ? 0.25 + 0.75 * gn : 1 }} title={`source ${k + 1} → output ${d + 1}: ${gn > 0 ? `${(20 * Math.log10(gn)).toFixed(1)} dB` : 'off'}`} />;
        })}
      </div>
      <canvas ref={levels} className="ch-levels" aria-label="Input (top) and output (bottom) level per channel" />
      <p className="dim ch-caption">
        {N} → {K} source{K > 1 ? 's' : ''} → {M} output{M > 1 ? 's' : ''}
        {M < N ? ` (channels ${M + 1}–${N} silent)` : ''}
      </p>
      {field('inputs')}
      {K < N && field('fold')}
      {field('outputs')}
      {field('layout')}
      {(val('layout') | 0) === 0 && field('spread')}
      {field('rotate')}
      {field('gain')}
      {field('mix')}
    </div>
  );
}
