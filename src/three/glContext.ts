/* WebGL context loss: iOS drops the GPU context under memory pressure or after the app sits in the
 * background. Without handling, the canvas goes blank for good. This guard cancels the default (which
 * is what lets the browser restore the context), reports lost / restored so the view can show a clean
 * fallback and rebuild GPU-only resources, and removes its listeners on dispose.
 *
 * Restoring is two steps on purpose. `restored` rebuilds GPU resources while the status is still "lost"
 * (if it throws, the view stays in the fallback). Only then does the status flip to "ok", and `resumed`
 * runs: that is where the scene draws its first frame and restarts its loop, because a scene's render()
 * and start() refuse to run while the context is lost. */
export type GlStatus = "ok" | "lost";

export interface GlGuard {
  readonly status: GlStatus;
  /* listen for status changes; returns an unsubscribe */
  subscribe(fn: (s: GlStatus) => void): () => void;
  dispose(): void;
}

export function guardContext(canvas: EventTarget, hooks: { lost?: () => void; restored?: () => void; resumed?: () => void } = {}): GlGuard {
  let status: GlStatus = "ok";
  let disposed = false;
  const listeners = new Set<(s: GlStatus) => void>();
  const set = (s: GlStatus) => {
    if (status === s) return;
    status = s;
    listeners.forEach((fn) => { try { fn(s); } catch { /* one bad listener must not stop the rest */ } });
  };
  const onLost = (e: Event) => {
    e.preventDefault(); // tells the browser we will handle a restore
    if (disposed) return;
    try { hooks.lost?.(); } catch { /* the fallback still has to show */ }
    set("lost");
  };
  const onRestored = () => {
    if (disposed) return;
    try { hooks.restored?.(); } catch { return; /* rebuilding failed: stay in the fallback */ }
    set("ok");
    try { hooks.resumed?.(); } catch { /* the context is back; the next interaction draws again */ }
  };
  canvas.addEventListener("webglcontextlost", onLost, false);
  canvas.addEventListener("webglcontextrestored", onRestored, false);
  return {
    get status() { return status; },
    subscribe(fn) { listeners.add(fn); return () => void listeners.delete(fn); },
    dispose() {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener("webglcontextlost", onLost, false);
      canvas.removeEventListener("webglcontextrestored", onRestored, false);
      listeners.clear();
    },
  };
}
