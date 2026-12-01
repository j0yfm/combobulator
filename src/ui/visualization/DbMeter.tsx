/**
 * Per-lane peak meter with a dB scale (−60…+6 dBFS), 1.5 s peak hold and a
 * numeric readout of the loudest lane. Values above 0 dBFS show red (the
 * engine's safety stage still limits the final output).
 */
import { cssSize } from '../size.ts';
import { useRef } from 'react';
import { useFrame } from '../raf.ts';
import { LANE_COLORS } from './ModuleMeter.tsx';

const FLOOR = -60;
const TOP = 6;
const HOLD_MS = 1500;
const pos = (db: number) => Math.max(0, Math.min(1, (db - FLOOR) / (TOP - FLOOR)));

export function DbMeter({ levels, label }: { levels: () => Float32Array | undefined; label: string }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const out = useRef<HTMLSpanElement>(null);
  const state = useRef<{ v: number[]; hold: number[]; holdT: number[]; shown: string }>({ v: [], hold: [], holdT: [], shown: '' });
  useFrame((t) => {
    const c = cv.current;
    const g = c?.getContext('2d');
    if (!c || !g) return;
    const lv = levels();
    const lanes = Math.max(1, lv?.length ?? 1);
    const dpr = window.devicePixelRatio || 1;
    const W = cssSize(c).w || 200;
    const H = cssSize(c).h || 14;
    if (c.width !== Math.round(W * dpr)) {
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);
    // 0 dB and −12 dB ticks
    g.fillStyle = '#333';
    for (const d of [-48, -36, -24, -12, -6, 0]) g.fillRect(Math.round(pos(d) * W), 0, 1, H);
    const s = state.current;
    const h = H / lanes;
    let maxDb = -Infinity;
    for (let l = 0; l < lanes; l++) {
      const p = lv?.[l] ?? 0;
      const db = p > 0 ? 20 * Math.log10(p) : -Infinity;
      if (db > maxDb) maxDb = db;
      const f = pos(db);
      const prev = s.v[l] ?? 0;
      const v = f > prev ? f : prev - 0.012; // fast attack, ~20 dB/s fall
      s.v[l] = Math.max(0, v);
      if (f >= (s.hold[l] ?? 0) || t - (s.holdT[l] ?? 0) > HOLD_MS) {
        s.hold[l] = f;
        s.holdT[l] = t;
      }
      g.fillStyle = db > 0 ? '#ff4a3d' : LANE_COLORS[l % LANE_COLORS.length]!;
      g.fillRect(0, l * h, W * s.v[l]!, Math.max(1, h - 1));
      g.fillStyle = (s.hold[l] ?? 0) > pos(0) ? '#ff4a3d' : '#ddd';
      g.fillRect(Math.round(W * (s.hold[l] ?? 0)) - 1, l * h, 2, Math.max(1, h - 1));
    }
    const text = maxDb === -Infinity || maxDb < FLOOR ? '−∞' : `${maxDb >= 0 ? '+' : ''}${maxDb.toFixed(1)}`;
    if (out.current && text !== s.shown) {
      out.current.textContent = `${text} dB`;
      s.shown = text;
    }
  });
  return (
    <div className="db-meter" title="Output peak per channel (−60…+6 dBFS, 1.5 s peak hold)">
      <canvas ref={cv} role="img" aria-label={`${label} level`} />
      <span ref={out} className="db-readout">
        −∞ dB
      </span>
    </div>
  );
}
