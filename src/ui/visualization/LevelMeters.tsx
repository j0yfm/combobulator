/**
 * Canvas level meters fed straight from engine telemetry. Data never passes
 * through React state; a requestAnimationFrame loop draws the latest values.
 * Peak bar with a hold, RMS bar, and a clip latch per lane (click to clear).
 */
import { cssSize } from '../size.ts';
import { useEffect, useRef } from 'react';
import type { AudioEngine, TelemetryReport } from '../../audio/engine/AudioEngine.ts';

const FLOOR_DB = -60;
const LANE_COLORS = ['#e8c547', '#5fb3d9', '#e0795b', '#8ccf7e', '#c792ea', '#f2a65a', '#6fd3c7', '#d96f9e'];

const toDb = (x: number) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
const toFrac = (db: number) => (db <= FLOOR_DB ? 0 : Math.min(1, (db - FLOOR_DB) / -FLOOR_DB));

export function LevelMeters({ engine, source, label }: { engine: AudioEngine; source: 'out' | 'in'; label: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const latest = useRef<TelemetryReport | null>(null);
  const hold = useRef<{ db: number[]; until: number[]; clip: boolean[] }>({ db: [], until: [], clip: [] });

  useEffect(() => engine.onTelemetry((t) => (latest.current = t)), [engine]);

  useEffect(() => {
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const canvas = canvasRef.current;
      const t = latest.current;
      if (!canvas) return;
      const g = canvas.getContext('2d');
      if (!g) return;
      // Draw at device resolution for the displayed size.
      const dpr = window.devicePixelRatio || 1;
      const cssW = cssSize(canvas).w || 320;
      const cssH = cssSize(canvas).h || canvas.height;
      if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const peak = t ? (source === 'out' ? t.outPeak : t.inPeak) : new Float32Array(0);
      const rms = t ? (source === 'out' ? t.outRms : t.inRms) : new Float32Array(0);
      const lanes = Math.max(1, peak.length);
      const W = cssW;
      const H = cssH;
      g.fillStyle = '#121212';
      g.fillRect(0, 0, W, H);
      const laneH = H / lanes;
      const now = performance.now();
      const h = hold.current;
      for (let c = 0; c < peak.length; c++) {
        const pDb = toDb(peak[c]!);
        const rDb = toDb(rms[c]!);
        if (!(h.db[c]! >= pDb) || now > (h.until[c] ?? 0)) {
          h.db[c] = pDb;
          h.until[c] = now + 1200;
        }
        if (source === 'out' && t && (t.clipped & (1 << c)) !== 0) h.clip[c] = true;
        const y = c * laneH + 2;
        const bh = laneH - 4;
        const color = LANE_COLORS[c % LANE_COLORS.length]!;
        g.fillStyle = '#2a2a2a';
        g.fillRect(28, y, W - 64, bh);
        g.fillStyle = color + '66';
        g.fillRect(28, y, (W - 64) * toFrac(pDb), bh);
        g.fillStyle = color;
        g.fillRect(28, y, (W - 64) * toFrac(rDb), bh);
        const hx = 28 + (W - 64) * toFrac(h.db[c]!);
        g.fillRect(hx - 1, y, 2, bh);
        g.fillStyle = h.clip[c] ? '#ff3b3b' : '#333';
        g.fillRect(W - 30, y, 26, bh);
        g.fillStyle = '#aaa';
        g.font = '10px ui-monospace, monospace';
        g.fillText(String(c + 1), 6, y + bh / 2 + 3);
      }
      if (!peak.length) {
        g.fillStyle = '#666';
        g.font = '11px ui-monospace, monospace';
        g.fillText('no signal data', 8, H / 2 + 4);
      }
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [source]);

  return (
    <figure className="meters">
      <figcaption>{label}</figcaption>
      <canvas
        ref={canvasRef}
        style={{ height: source === 'out' ? 64 : 40 }}
        role="img"
        aria-label={`${label} level meters; click to clear clip indicators`}
        onClick={() => (hold.current.clip = [])}
      />
    </figure>
  );
}
