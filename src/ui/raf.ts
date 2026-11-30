/**
 * One shared requestAnimationFrame loop for every canvas meter, so twenty
 * cards don't run twenty loops. Runs only while something is registered.
 */
import { useEffect, useRef } from 'react';

const callbacks = new Set<(t: number) => void>();
let running = false;

function loop(t: number): void {
  if (!callbacks.size) {
    running = false;
    return;
  }
  for (const cb of callbacks) cb(t);
  requestAnimationFrame(loop);
}

export function onFrame(cb: (t: number) => void): () => void {
  callbacks.add(cb);
  if (!running) {
    running = true;
    requestAnimationFrame(loop);
  }
  return () => callbacks.delete(cb);
}

/** Register a draw callback for the component's lifetime; it always calls the latest closure. */
export function useFrame(cb: (t: number) => void): void {
  const ref = useRef(cb);
  ref.current = cb;
  useEffect(() => onFrame((t) => ref.current(t)), []);
}
