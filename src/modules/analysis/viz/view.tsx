/**
 * Viz view: one canvas, five displays (Scope, Waveform, Spectrum,
 * Spectrogram, Meters), channel selection and freeze. Frames arrive at
 * ≤ 30 Hz only while this view is mounted; everything is drawn on the shared
 * animation frame from refs (no React re-render per frame). The spectrogram
 * and waveform keep their history on the main thread (the engine keeps none).
 */
import { useRef } from 'react';
import type { ModuleViewProps } from '../../../ui/workspace/moduleView.ts';
import { ParamField } from '../../../ui/controls/ParamField.tsx';
import { fitCanvas, useAnalysis } from '../../../ui/visualization/useAnalysis.ts';
import { LANE_COLORS } from '../../../ui/visualization/ModuleMeter.tsx';
import { VIZ_HEADER, VIZ_VIEWS } from './descriptor.ts';

const F0 = 20;
const DB_TOP = 6;
const DB_FLOOR = -96;
const WAVE_COLS = 300;

/** Spectrogram colour: dark blue → violet → amber → white. */
function heat(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  if (x < 0.35) return [10 + 80 * (x / 0.35), 10 + 20 * (x / 0.35), 30 + 110 * (x / 0.35)];
  if (x < 0.7) return [90 + 150 * ((x - 0.35) / 0.35), 30 + 120 * ((x - 0.35) / 0.35), 140 - 100 * ((x - 0.35) / 0.35)];
  return [240 + 15 * ((x - 0.7) / 0.3), 150 + 105 * ((x - 0.7) / 0.3), 40 + 215 * ((x - 0.7) / 0.3)];
}

/** Drawing statistics, for the performance check (window.__vizStats). */
const stats = { frames: 0, drawMs: 0 };
(globalThis as unknown as { __vizStats?: typeof stats }).__vizStats = stats;

export function VizView({ module, layout, setParam, endGesture, setConfig, services }: ModuleViewProps) {
  const spec = (id: string) => layout.specs[layout.indexOf[id]!]!;
  const val = (id: string) => module.params[id] ?? spec(id).default;
  const field = (id: string, label?: string) => <ParamField key={id} spec={spec(id)} value={val(id)} onChange={(v) => setParam(id, v)} onGestureEnd={endGesture} {...(label ? { label } : {})} />;
  const view = String(module.config['view'] ?? 'scope');
  const cv = useRef<HTMLCanvasElement>(null);
  const readout = useRef<HTMLSpanElement>(null);
  // Main-thread histories (spectrogram image and waveform columns), reset when the layout changes.
  const sgram = useRef<{ img: ImageData | null; ch: number }>({ img: null, ch: -1 });
  const wave = useRef<{ cols: Float32Array[]; n: number; ch: number }>({ cols: [], n: 0, ch: -1 });
  const clip = useRef<number[]>([]);
  const freeze = val('freeze') >= 0.5;

  useAnalysis(
    services,
    0,
    (d, isNew) => {
      const c = cv.current;
      const fit = c && fitCanvas(c);
      if (!fit) return;
      const t0 = performance.now();
      const { g, W, H } = fit;
      g.fillStyle = '#0d0d0f';
      g.fillRect(0, 0, W, H);
      if (!d) {
        g.fillStyle = '#666';
        g.font = '10px system-ui, sans-serif';
        g.fillText('Start audio to analyse', 6, 14);
        return;
      }
      const C = d[0]! | 0;
      const S = d[1]! | 0;
      const B = d[2]! | 0;
      const sr = d[3]!;
      const corr = d[4]!;
      const win = d[6]!;
      const statsAt = VIZ_HEADER;
      const scopeAt = statsAt + C * 4;
      const specAt = scopeAt + C * S;
      const color = (ch: number) => (C === 1 && val('channel') >= 3 ? LANE_COLORS[(val('channel') - 3) % LANE_COLORS.length]! : LANE_COLORS[ch % LANE_COLORS.length]!);
      const dbY = (db: number) => ((DB_TOP - Math.max(DB_FLOOR, Math.min(DB_TOP, db))) / (DB_TOP - DB_FLOOR)) * H;

      // Update histories with every new frame, whichever display is shown.
      if (isNew) {
        const wv = wave.current;
        if (wv.ch !== C) {
          wv.cols = Array.from({ length: C }, () => new Float32Array(WAVE_COLS * 2));
          wv.n = 0;
          wv.ch = C;
        }
        for (let ch = 0; ch < C; ch++) {
          const at = (wv.n % WAVE_COLS) * 2;
          wv.cols[ch]![at] = d[statsAt + ch * 4 + 2]!;
          wv.cols[ch]![at + 1] = d[statsAt + ch * 4 + 3]!;
        }
        wv.n++;
        while (clip.current.length < C) clip.current.push(0);
        for (let ch = 0; ch < C; ch++) if (d[statsAt + ch * 4]! >= 1) clip.current[ch] = 1;
      }

      if (view === 'scope') {
        g.fillStyle = '#26262b';
        g.fillRect(0, Math.round(H / 2), W, 1);
        for (let ch = 0; ch < C; ch++) {
          g.strokeStyle = color(ch);
          g.lineWidth = 1.2;
          g.beginPath();
          for (let j = 0; j < S; j++) {
            const x = (j / (S - 1)) * W;
            const y = H / 2 - d[scopeAt + ch * S + j]! * (H / 2 - 2);
            if (j === 0) g.moveTo(x, y);
            else g.lineTo(x, y);
          }
          g.stroke();
        }
        if (readout.current) readout.current.textContent = `${((win / sr) * 1000).toFixed(1)} ms${d[7] ? ' · triggered' : ''}`;
      } else if (view === 'waveform') {
        const wv = wave.current;
        const lane = H / Math.max(1, C);
        for (let ch = 0; ch < C; ch++) {
          const mid = lane * ch + lane / 2;
          g.fillStyle = color(ch);
          const cols = Math.min(wv.n, WAVE_COLS);
          for (let k = 0; k < cols; k++) {
            const idx = ((wv.n - cols + k) % WAVE_COLS) * 2;
            const x = W - ((cols - k) / WAVE_COLS) * W;
            const lo = mid - wv.cols[ch]![idx]! * (lane / 2 - 1);
            const hi = mid - wv.cols[ch]![idx + 1]! * (lane / 2 - 1);
            g.fillRect(x, hi, Math.max(1, W / WAVE_COLS), Math.max(1, lo - hi));
          }
        }
        if (readout.current) readout.current.textContent = `last ${(WAVE_COLS / 30).toFixed(0)} s (peak envelope)`;
      } else if (view === 'spectrum') {
        g.fillStyle = '#222';
        const xOf = (f: number) => (Math.log(f / F0) / Math.log(sr / 2 / F0)) * W;
        for (const f of [100, 1000, 10000]) g.fillRect(Math.round(xOf(f)), 0, 1, H);
        for (const db of [-24, -48, -72]) g.fillRect(0, Math.round(dbY(db)), W, 1);
        for (let ch = 0; ch < C; ch++) {
          g.strokeStyle = color(ch);
          g.lineWidth = 1.2;
          g.beginPath();
          for (let b = 0; b < B; b++) {
            const x = ((b + 0.5) / B) * W;
            const y = dbY(d[specAt + ch * B + b]!);
            if (b === 0) g.moveTo(x, y);
            else g.lineTo(x, y);
          }
          g.stroke();
        }
        // Peak readout (first channel).
        let best = 0;
        for (let b = 1; b < B; b++) if (d[specAt + b]! > d[specAt + best]!) best = b;
        const fPeak = F0 * Math.pow(sr / 2 / F0, (best + 0.5) / B);
        if (readout.current) readout.current.textContent = `peak ≈ ${fPeak < 1000 ? fPeak.toFixed(0) + ' Hz' : (fPeak / 1000).toFixed(2) + ' kHz'} · ${d[specAt + best]!.toFixed(1)} dB`;
      } else if (view === 'spectrogram') {
        const dpr = c.width / W;
        const pw = c.width;
        const ph = c.height;
        const sg = sgram.current;
        if (!sg.img || sg.img.width !== pw || sg.img.height !== ph || sg.ch !== C) {
          sg.img = g.createImageData(pw, ph);
          sg.ch = C;
          for (let i = 3; i < sg.img.data.length; i += 4) sg.img.data[i] = 255;
        }
        const img = sg.img;
        if (isNew) {
          // Scroll one column left, then draw the newest frame (first channel, or the mean of all) at the right.
          const data = img.data;
          for (let y = 0; y < ph; y++) data.copyWithin(y * pw * 4, y * pw * 4 + 4, (y + 1) * pw * 4);
          for (let y = 0; y < ph; y++) {
            const b = Math.min(B - 1, Math.floor((1 - (y + 0.5) / ph) * B));
            let db = 0;
            for (let ch = 0; ch < C; ch++) db += d[specAt + ch * B + b]!;
            db /= Math.max(1, C);
            const [r, gg, bb] = heat((db - DB_FLOOR) / (DB_TOP - DB_FLOOR));
            const at = (y * pw + pw - 1) * 4;
            data[at] = r;
            data[at + 1] = gg;
            data[at + 2] = bb;
          }
        }
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.putImageData(img, 0, 0);
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (readout.current) readout.current.textContent = `~${(pw / 30).toFixed(0)} s · log frequency, ${DB_FLOOR} … +${DB_TOP} dB`;
      } else {
        // Meters: peak (bar), RMS (inner bar), clip latch, correlation.
        const rowH = Math.min(22, (H - 18) / Math.max(1, C));
        const dbX = (v: number) => (Math.max(0, Math.min(1, (20 * Math.log10(Math.max(v, 1e-6)) + 60) / 66)) * (W - 30));
        for (let ch = 0; ch < C; ch++) {
          const pk = d[statsAt + ch * 4]!;
          const rms = d[statsAt + ch * 4 + 1]!;
          const y = 4 + ch * rowH;
          g.fillStyle = '#1b1b1f';
          g.fillRect(0, y, W - 30, rowH - 4);
          g.fillStyle = color(ch);
          g.globalAlpha = 0.45;
          g.fillRect(0, y, dbX(pk), rowH - 4);
          g.globalAlpha = 1;
          g.fillRect(0, y + (rowH - 4) * 0.3, dbX(rms), (rowH - 4) * 0.4);
          g.fillStyle = '#555';
          g.fillRect(dbX(1), y, 1, rowH - 4);
          g.fillStyle = clip.current[ch] ? '#ff4a3d' : '#2a2a2f';
          g.fillRect(W - 26, y, 22, rowH - 4);
        }
        const cy = H - 12;
        g.fillStyle = '#1b1b1f';
        g.fillRect(0, cy, W - 30, 8);
        g.fillStyle = '#555';
        g.fillRect((W - 30) / 2, cy - 2, 1, 12);
        if (corr === corr) {
          g.fillStyle = corr < 0 ? '#ff7a6b' : '#8ccf7e';
          g.fillRect(((corr + 1) / 2) * (W - 30) - 2, cy - 2, 4, 12);
        }
        const pk0 = d[statsAt]!;
        const rms0 = d[statsAt + 1]!;
        if (readout.current) readout.current.textContent = `peak ${(20 * Math.log10(pk0 + 1e-9)).toFixed(1)} dB · RMS ${(20 * Math.log10(rms0 + 1e-9)).toFixed(1)} dB · corr ${corr === corr ? corr.toFixed(2) : '—'}`;
      }
      stats.frames++;
      stats.drawMs += performance.now() - t0;
    },
    [view, val('channel')],
  );

  return (
    <div className="params viz">
      <div className="viz-tabs" role="tablist" aria-label="Display">
        {VIZ_VIEWS.map((v) => (
          <button key={v} type="button" role="tab" aria-selected={v === view} className={v === view ? 'on' : ''} onClick={() => setConfig({ view: v })}>
            {v}
          </button>
        ))}
      </div>
      <canvas
        ref={cv}
        className="viz-canvas"
        role="img"
        aria-label={`${view} display`}
        title={view === 'meters' ? 'Click to reset the clip indicators' : undefined}
        onClick={() => (clip.current = clip.current.map(() => 0))}
      />
      <div className="viz-foot">
        <span ref={readout} className="dim small" />
        <button type="button" className={`toggle small${freeze ? ' on' : ''}`} aria-pressed={freeze} onClick={() => setParam('freeze', freeze ? 0 : 1)}>
          {freeze ? 'Frozen' : 'Freeze'}
        </button>
      </div>
      {field('channel')}
      {view === 'scope' && (
        <div className="row2">
          {field('timebase')}
          {field('trigger')}
        </div>
      )}
      {(view === 'spectrum' || view === 'spectrogram') && field('smoothing')}
    </div>
  );
}
