/** Small stereo/multichannel output meter for the top bar, with clip latch. */
import { cssSize } from '../size.ts';
import { useEffect, useRef } from 'react';
import { engine } from '../../app/engine.ts';
import type { TelemetryReport } from '../../audio/engine/AudioEngine.ts';
import { useFrame } from '../raf.ts';
import { LANE_COLORS } from './ModuleMeter.tsx';

export function MiniOutputMeter() {
  const ref = useRef<HTMLCanvasElement>(null);
  const latest = useRef<TelemetryReport | null>(null);
  const clip = useRef(0);
  useEffect(() => engine.onTelemetry((t) => {
    latest.current = t;
    if (t.clipped) clip.current = performance.now();
  }), []);
  useFrame(() => {
    const cv = ref.current;
    const g = cv?.getContext('2d');
    if (!cv || !g) return;
    const dpr = window.devicePixelRatio || 1;
    const W = cssSize(cv).w || 80;
    const H = cssSize(cv).h || 18;
    if (cv.width !== Math.round(W * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#1b1b1b';
    g.fillRect(0, 0, W, H);
    const t = latest.current;
    const peaks = t?.outPeak ?? new Float32Array(2);
    const lanes = Math.max(1, peaks.length);
    const h = (H - 2) / lanes;
    for (let c = 0; c < lanes; c++) {
      const p = peaks[c] ?? 0;
      const db = p > 0 ? 20 * Math.log10(p) : -Infinity;
      const f = db <= -60 ? 0 : Math.min(1, (db + 60) / 60);
      g.fillStyle = LANE_COLORS[c % LANE_COLORS.length]!;
      g.fillRect(1, 1 + c * h, (W - 8) * f, Math.max(1, h - 1));
    }
    g.fillStyle = performance.now() - clip.current < 1500 ? '#ff4a3d' : '#333';
    g.fillRect(W - 5, 1, 4, H - 2);
  });
  return <canvas ref={ref} className="mini-meter" role="img" aria-label="Output level" />;
}
