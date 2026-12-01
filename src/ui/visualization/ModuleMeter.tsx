/** Thin per-lane output activity meter for a module card (engine telemetry, drawn by the shared rAF loop). */
import { cssSize } from '../size.ts';
import { useRef } from 'react';
import type { AudioEngine } from '../../audio/engine/AudioEngine.ts';
import { useFrame } from '../raf.ts';

export const LANE_COLORS = ['#e8c547', '#5fb3d9', '#e0795b', '#8ccf7e', '#c792ea', '#f2a65a', '#6fd3c7', '#d96f9e'];
const FLOOR = -60;

export function ModuleMeter({ engine, moduleId, label }: { engine: AudioEngine; moduleId: string; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const smooth = useRef<number[]>([]);
  useFrame(() => {
    const cv = ref.current;
    if (!cv) return;
    const g = cv.getContext('2d');
    if (!g) return;
    const lv = engine.getModuleLevels(moduleId);
    const lanes = Math.max(1, lv?.length ?? 1);
    const dpr = window.devicePixelRatio || 1;
    const W = cssSize(cv).w || 200;
    const H = cssSize(cv).h || 6;
    if (cv.width !== Math.round(W * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    const h = H / lanes;
    for (let c = 0; c < lanes; c++) {
      const p = lv?.[c] ?? 0;
      const db = p > 0 ? 20 * Math.log10(p) : -Infinity;
      const f = db <= FLOOR ? 0 : Math.min(1, (db - FLOOR) / -FLOOR);
      const prev = smooth.current[c] ?? 0;
      const v = f > prev ? f : prev * 0.9 + f * 0.1; // fast attack, gentle fall
      smooth.current[c] = v;
      g.fillStyle = p > 1 ? '#ff4a3d' : LANE_COLORS[c % LANE_COLORS.length]!;
      g.fillRect(0, c * h, W * v, Math.max(1, h - 1));
    }
  });
  return <canvas ref={ref} className="module-meter" role="img" aria-label={`${label} output level`} />;
}
