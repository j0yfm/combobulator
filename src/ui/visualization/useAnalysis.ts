/**
 * Analysis frames for a module view: subscribes while mounted (so engines only
 * compute what someone is looking at) and calls `draw` on the shared animation
 * frame whenever a new frame arrived, or when `deps` change. No React state:
 * drawing never re-renders components.
 */
import { cssSize } from '../size.ts';
import { useEffect, useRef } from 'react';
import type { ModuleServices } from '../workspace/moduleView.ts';
import { useFrame } from '../raf.ts';

export function useAnalysis(services: ModuleServices, key: number, draw: (data: Float32Array | undefined, isNew: boolean) => void, deps: readonly unknown[] = []): void {
  const lastSeq = useRef(-1);
  const dirty = useRef(true);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  // Subscribe once per mount (a card's services object is rebuilt on every render; its module ID isn't).
  const svc = useRef(services);
  svc.current = services;
  useEffect(() => svc.current.subscribeAnalysis(), []);
  useEffect(() => {
    dirty.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useFrame(() => {
    const a = svc.current.analysis(key);
    const seq = a?.seq ?? 0;
    const isNew = seq !== lastSeq.current;
    if (!isNew && !dirty.current) return;
    lastSeq.current = seq;
    dirty.current = false;
    drawRef.current(a?.data, isNew);
  });
}

/** Size a canvas's backing store to its CSS box (device pixels); returns the 2D context in CSS pixels. */
export function fitCanvas(c: HTMLCanvasElement): { g: CanvasRenderingContext2D; W: number; H: number } | null {
  const g = c.getContext('2d');
  if (!g) return null;
  const dpr = window.devicePixelRatio || 1;
  const W = cssSize(c).w || 220;
  const H = cssSize(c).h || 100;
  if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
    c.width = Math.round(W * dpr);
    c.height = Math.round(H * dpr);
  }
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { g, W, H };
}
