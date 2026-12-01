/**
 * Modulator scope: the source's own preview trajectory (white, one point per
 * render quantum, ~2.7 s across), plus a faint trail per connection in its
 * destination colour, so you can see that every destination moves its own
 * way. Values come from engine telemetry; drawing runs on the shared
 * animation frame and never touches the audio thread.
 */
import { cssSize } from '../size.ts';
import { useRef } from 'react';
import type { ModConnection } from '../../types/modulation.ts';
import { engine } from '../../app/engine.ts';
import { useFrame } from '../raf.ts';
import { MOD_COLORS } from './ModContext.ts';

const TRAIL = 160; // frames of connection trail (~2.7 s at 60 fps)

export function SourceScope({ moduleId, conns, polarity, label, height = 64 }: { moduleId: string; conns: readonly ModConnection[]; polarity: 'bipolar' | 'unipolar'; label: string; height?: number }) {
  const cv = useRef<HTMLCanvasElement>(null);
  const trails = useRef(new Map<string, { data: Float32Array; n: number }>());

  useFrame(() => {
    const c = cv.current;
    const g = c?.getContext('2d');
    if (!c || !g) return;
    const dpr = window.devicePixelRatio || 1;
    const W = cssSize(c).w || 220;
    const H = cssSize(c).h || height;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0d0d0f';
    g.fillRect(0, 0, W, H);
    const lo = polarity === 'bipolar' ? -1 : 0;
    const Y = (v: number) => H - 3 - ((Math.max(lo, Math.min(1, v)) - lo) / (1 - lo)) * (H - 6);
    // Grid: zero line (bipolar) and extremes.
    g.fillStyle = '#26262b';
    g.fillRect(0, Math.round(Y(polarity === 'bipolar' ? 0 : 0.5)), W, 1);

    // Connection trails (one sample per animation frame).
    const live = new Set<string>();
    conns.forEach((cn, i) => {
      live.add(cn.id);
      const v = engine.getModConnRaw(cn.id);
      let t = trails.current.get(cn.id);
      if (!t) trails.current.set(cn.id, (t = { data: new Float32Array(TRAIL), n: 0 }));
      if (v !== undefined) t.data[t.n++ % TRAIL] = v;
      const count = Math.min(t.n, TRAIL);
      if (count < 2) return;
      g.strokeStyle = MOD_COLORS[(i + 1) % MOD_COLORS.length]!;
      g.globalAlpha = 0.55;
      g.lineWidth = 1;
      g.beginPath();
      for (let k = 0; k < count; k++) {
        const x = W - ((count - 1 - k) / (TRAIL - 1)) * W;
        const y = Y(t.data[(t.n - count + k) % TRAIL]!);
        if (k === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.stroke();
      g.globalAlpha = 1;
    });
    for (const id of trails.current.keys()) if (!live.has(id)) trails.current.delete(id);

    // The source's preview trajectory, quantum resolution.
    const h = engine.getModSourceHistory(moduleId);
    if (h && h.write > 1) {
      const N = h.data.length;
      const count = Math.min(h.write, N);
      g.strokeStyle = '#f2efe6';
      g.lineWidth = 1.4;
      g.beginPath();
      for (let k = 0; k < count; k++) {
        const x = W - ((count - 1 - k) / (N - 1)) * W;
        const y = Y(h.data[(h.write - count + k) % N]!);
        if (k === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.stroke();
      const last = h.data[(h.write - 1) % N]!;
      g.fillStyle = '#f2efe6';
      g.beginPath();
      g.arc(W - 3, Y(last), 2.5, 0, Math.PI * 2);
      g.fill();
    } else {
      g.fillStyle = '#555';
      g.font = '10px system-ui, sans-serif';
      g.fillText('Start audio to see the movement', 6, H / 2 + 3);
    }
  });

  return <canvas ref={cv} className="source-scope" style={{ height }} role="img" aria-label={`${label}: source trajectory and destination trails`} />;
}
