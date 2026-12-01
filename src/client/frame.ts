/**
 * Runs `fn` right after the island has been drawn, every frame. Labels and
 * speech bubbles pinned to things on the island use this: positioned from the
 * very camera the frame was drawn with, they stay glued while the view pans or
 * zooms (a separate animation loop would trail the picture by a frame and swim).
 * Returns a function that stops it.
 */
export const onIslandFrame = (fn: () => void): (() => void) => {
  let raf = 0;
  let off: (() => void) | null = null;
  let stopped = false;
  const attach = (): void => {
    if (stopped) return;
    const engine = window.__engine;
    if (engine) off = engine.addFrameListener(fn);
    else raf = requestAnimationFrame(attach);
  };
  attach();
  return () => {
    stopped = true;
    cancelAnimationFrame(raf);
    off?.();
  };
};
