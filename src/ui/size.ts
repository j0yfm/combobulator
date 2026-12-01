/**
 * Cached element sizes for per-frame drawing (M8). Reading clientWidth after the
 * previous frame's style writes forces a synchronous layout; with a dozen
 * canvases drawing every frame that was ~220 forced layouts per second. Sizes
 * are read once, then kept current by one shared ResizeObserver.
 */
const sizes = new WeakMap<Element, { w: number; h: number }>();
let observer: ResizeObserver | null = null;

function ro(): ResizeObserver | null {
  if (observer || typeof ResizeObserver === 'undefined') return observer;
  observer = new ResizeObserver((entries) => {
    for (const e of entries) {
      const s = sizes.get(e.target);
      if (s) {
        s.w = (e.target as HTMLElement).clientWidth;
        s.h = (e.target as HTMLElement).clientHeight;
      }
    }
  });
  return observer;
}

/** The element's CSS client size, measured once and then updated only when it resizes. */
export function cssSize(el: HTMLElement): { w: number; h: number } {
  let s = sizes.get(el);
  if (!s) {
    s = { w: el.clientWidth, h: el.clientHeight };
    sizes.set(el, s);
    ro()?.observe(el);
  }
  return s;
}
