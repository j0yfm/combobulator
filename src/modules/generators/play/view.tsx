/**
 * Play view: file loading (button or drop), metadata, a zoomable waveform with
 * the loop region, start marker and playhead, transport buttons and the
 * parameters.
 *
 * Waveform gestures: drag = scrub (audible, tape-like); Alt+drag = set the
 * loop region; Shift+click = set the start position; double-click = seek;
 * wheel = zoom around the pointer.
 */
import { cssSize } from '../../../ui/size.ts';
import { useRef, useState, useSyncExternalStore } from 'react';
import type { ModuleViewProps } from '../../../ui/workspace/moduleView.ts';
import { ParamField } from '../../../ui/controls/ParamField.tsx';
import { useFrame } from '../../../ui/raf.ts';
import { PLAY_TELEMETRY } from './descriptor.ts';

const ACCEPT = 'audio/*,.wav,.aif,.aiff,.aifc,.mp3,.flac,.ogg,.oga,.m4a,.webm';

function fmtTime(s: number): string {
  const m = Math.floor(s / 60);
  const r = s - m * 60;
  return `${m}:${r.toFixed(2).padStart(5, '0')}`;
}

export function PlayView({ module, layout, setParam, endGesture, services }: ModuleViewProps) {
  useSyncExternalStore(services.subscribeAssets, services.assetVersion);
  const { ref, fileName, info } = services.asset('sample');
  const fileInput = useRef<HTMLInputElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [view, setView] = useState<[number, number]>([0, 1]);
  const [dragOver, setDragOver] = useState(false);
  const drag = useRef<{ mode: 'scrub' | 'loop'; anchor: number } | null>(null);
  const time = useRef<HTMLSpanElement>(null);

  const spec = (id: string) => layout.specs[layout.indexOf[id]!]!;
  const val = (id: string) => module.params[id] ?? spec(id).default;
  const field = (id: string, label?: string) => {
    const s = spec(id);
    return <ParamField key={id} spec={s} value={val(id)} onChange={(v) => setParam(id, v)} onGestureEnd={endGesture} {...(label ? { label } : {})} />;
  };

  const load = async (file: File | undefined) => {
    if (file) await services.loadFile('sample', file);
  };

  const fracAt = (clientX: number) => {
    const c = canvas.current!;
    const r = c.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    return view[0] + x * (view[1] - view[0]);
  };

  // Draw: waveform (peaks), loop region, start marker, playhead.
  useFrame(() => {
    const c = canvas.current;
    const g = c?.getContext('2d');
    if (!c || !g) return;
    const dpr = window.devicePixelRatio || 1;
    const W = cssSize(c).w || 300;
    const H = cssSize(c).h || 70;
    if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
      c.width = Math.round(W * dpr);
      c.height = Math.round(H * dpr);
    }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#0d0d0f';
    g.fillRect(0, 0, W, H);
    const [v0, v1] = view;
    const X = (f: number) => ((f - v0) / (v1 - v0)) * W;
    const peaks = info?.peaks;
    // Loop region
    const loopOn = val('loop') >= 0.5;
    const ls = Math.min(val('loopStart'), val('loopEnd'));
    const le = Math.max(val('loopStart'), val('loopEnd'));
    g.fillStyle = loopOn ? 'rgba(232,197,71,0.13)' : 'rgba(255,255,255,0.04)';
    g.fillRect(X(ls), 0, X(le) - X(ls), H);
    if (peaks) {
      const ch = peaks.channels.length;
      const lh = H / ch;
      g.fillStyle = '#8a8a90';
      for (let k = 0; k < ch; k++) {
        const mm = peaks.channels[k]!;
        const mid = lh * k + lh / 2;
        for (let x = 0; x < W; x++) {
          const a = Math.floor((v0 + (x / W) * (v1 - v0)) * peaks.buckets);
          const b = Math.max(a + 1, Math.floor((v0 + ((x + 1) / W) * (v1 - v0)) * peaks.buckets));
          let lo = 0;
          let hi = 0;
          for (let i = a; i < b && i < peaks.buckets; i++) {
            if (mm[i * 2]! < lo) lo = mm[i * 2]!;
            if (mm[i * 2 + 1]! > hi) hi = mm[i * 2 + 1]!;
          }
          const y0 = mid - hi * (lh / 2) * 0.95;
          const y1 = mid - lo * (lh / 2) * 0.95;
          g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
        }
      }
    } else {
      g.fillStyle = '#555';
      g.font = '11px system-ui, sans-serif';
      g.fillText(info?.state === 'loading' ? 'Decoding…' : 'Drop an audio file here or use Load', 8, H / 2 + 4);
    }
    // Loop edges, start marker, playhead
    g.fillStyle = '#e8c547';
    g.fillRect(X(ls), 0, 1, H);
    g.fillRect(X(le) - 1, 0, 1, H);
    g.fillStyle = '#5fb3d9';
    const sx = X(val('start'));
    g.beginPath();
    g.moveTo(sx, 0);
    g.lineTo(sx + 6, 0);
    g.lineTo(sx, 7);
    g.fill();
    g.fillRect(sx, 0, 1, H);
    const pos = services.scalar(PLAY_TELEMETRY.position);
    if (pos !== undefined && ref) {
      g.fillStyle = '#fff';
      g.fillRect(Math.round(X(pos)), 0, 1.5, H);
      if (time.current) time.current.textContent = `${fmtTime(pos * ref.durationSec)} / ${fmtTime(ref.durationSec)}`;
    }
  });

  const zoom = (factor: number, centre: number) => {
    const [a, b] = view;
    const w = Math.min(1, Math.max(0.002, (b - a) * factor));
    let s = centre - (centre - a) * (w / (b - a));
    s = Math.max(0, Math.min(1 - w, s));
    setView([s, s + w]);
  };

  const missing = info?.state === 'missing';
  return (
    <div className="params play">
      <div
        className={`dropzone${dragOver ? ' over' : ''}`}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            setDragOver(true);
          }
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          void load(e.dataTransfer.files[0]);
        }}
      >
        <div className="play-file">
          <button type="button" onClick={() => fileInput.current?.click()} title="Load an audio file (WAV, AIFF, MP3, FLAC, OGG…; whatever this browser decodes)">
            {ref || fileName ? 'Replace…' : 'Load…'}
          </button>
          <span className="file-name" title={fileName ?? ''}>
            {fileName ?? 'No file'}
          </span>
          {(ref || fileName) && (
            <button type="button" className="icon" title="Unload this file" aria-label="Unload file" onClick={() => services.clearAsset('sample')}>
              ×
            </button>
          )}
          <input ref={fileInput} type="file" accept={ACCEPT} hidden onChange={(e) => void load(e.target.files?.[0] ?? undefined).then(() => (e.target.value = ''))} />
        </div>
        {missing && <p className="warn">This file isn’t stored in this browser. Load it again to relink (settings are kept).</p>}
        {info?.state === 'error' && <p className="warn">{info.error}</p>}
        {ref && (
          <p className="meta">
            {(ref.sampleRate / 1000).toFixed(1)} kHz · {ref.channels === 1 ? 'mono' : ref.channels === 2 ? 'stereo' : `${ref.channels} ch`} · {fmtTime(ref.durationSec)} · {(ref.byteSize / 1048576).toFixed(1)} MB
          </p>
        )}
        <canvas
          ref={canvas}
          className="waveform"
          role="img"
          aria-label="Waveform: drag to scrub, Alt+drag to set the loop, Shift+click to set the start, wheel to zoom"
          onPointerDown={(e) => {
            if (!ref) return;
            (e.target as Element).setPointerCapture(e.pointerId);
            const f = fracAt(e.clientX);
            if (e.shiftKey) {
              setParam('start', f);
              endGesture();
              return;
            }
            if (e.altKey) {
              drag.current = { mode: 'loop', anchor: f };
              setParam('loopStart', f);
              setParam('loopEnd', f);
              return;
            }
            drag.current = { mode: 'scrub', anchor: f };
            services.command('scrub-start');
            services.command('scrub', [f]);
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            const f = fracAt(e.clientX);
            if (d.mode === 'scrub') services.command('scrub', [f]);
            else {
              setParam('loopStart', Math.min(d.anchor, f));
              setParam('loopEnd', Math.max(d.anchor, f));
            }
          }}
          onPointerUp={() => {
            const d = drag.current;
            drag.current = null;
            if (!d) return;
            if (d.mode === 'scrub') services.command('scrub-end');
            else endGesture();
          }}
          onDoubleClick={(e) => ref && services.command('seek', [fracAt(e.clientX)])}
          onWheel={(e) => {
            if (!ref) return;
            zoom(e.deltaY > 0 ? 1.25 : 0.8, fracAt(e.clientX));
          }}
        />
        <div className="play-transport">
          <button type="button" title="Play" aria-label="Play" onClick={() => services.command('play')}>
            ▶
          </button>
          <button type="button" title="Pause" aria-label="Pause" onClick={() => services.command('pause')}>
            ❚❚
          </button>
          <button type="button" title="Stop (returns to the start position)" aria-label="Stop" onClick={() => services.command('stop')}>
            ■
          </button>
          <button type="button" title="Restart from the start position" aria-label="Restart" onClick={() => services.command('restart')}>
            ⟲
          </button>
          <span ref={time} className="play-time" />
          <button type="button" className="icon" title="Zoom in" aria-label="Zoom in" onClick={() => zoom(0.5, (services.scalar(PLAY_TELEMETRY.position) ?? 0.5))}>
            +
          </button>
          <button type="button" className="icon" title="Zoom out" aria-label="Zoom out" onClick={() => zoom(2, (view[0] + view[1]) / 2)}>
            −
          </button>
          <button type="button" className="icon" title="Show the whole file" aria-label="Zoom to fit" onClick={() => setView([0, 1])}>
            ↔
          </button>
        </div>
      </div>
      <div className="row2">
        {field('loop')}
        {field('reverse')}
      </div>
      {field('speed')}
      {field('start')}
      <div className="row2">
        {field('loopStart')}
        {field('loopEnd')}
      </div>
      {field('xfade')}
      {field('scan')}
      {field('gain')}
    </div>
  );
}
