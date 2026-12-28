/* Keeps the screen on during a workout (Screen Wake Lock API). Browsers without it, or that refuse
 * the request (low battery, not visible), simply keep their normal sleep behaviour. The system drops the
 * lock whenever the page is hidden, so it is taken again when the page becomes visible. */

interface Sentinel { released?: boolean; release(): Promise<void>; addEventListener(type: "release", fn: () => void): void }
export interface WakeNavigator { wakeLock?: { request(type: "screen"): Promise<Sentinel> } }
export interface WakeDocument {
  visibilityState: string;
  addEventListener(type: "visibilitychange", fn: () => void): void;
  removeEventListener(type: "visibilitychange", fn: () => void): void;
}

export interface WakeLock {
  readonly supported: boolean;
  /* true while the screen is actually being held on */
  readonly held: boolean;
  /* turn holding on or off; safe to call repeatedly */
  set(on: boolean): Promise<void>;
}

export function createWakeLock(nav: WakeNavigator | undefined, doc: WakeDocument | undefined): WakeLock {
  const api = nav?.wakeLock;
  let sentinel: Sentinel | null = null;
  let wanted = false;
  let pending: Promise<void> | null = null;

  async function acquire() {
    if (!api || !doc || !wanted || sentinel || doc.visibilityState !== "visible") return;
    if (pending) return pending;
    pending = (async () => {
      try {
        const s = await api.request("screen");
        if (!wanted) { await s.release().catch(() => {}); return; } // turned off while the request was in flight
        sentinel = s;
        s.addEventListener("release", () => { if (sentinel === s) sentinel = null; });
      } catch { /* refused: keep the normal sleep behaviour */ }
    })().finally(() => { pending = null; });
    return pending;
  }

  const onVisible = () => { if (doc?.visibilityState === "visible") void acquire(); };

  return {
    supported: !!api,
    get held() { return !!sentinel && !sentinel.released; },
    async set(on: boolean) {
      if (!api || !doc) return;
      if (on === wanted) return on ? acquire() : undefined;
      wanted = on;
      if (on) {
        doc.addEventListener("visibilitychange", onVisible);
        return acquire();
      }
      doc.removeEventListener("visibilitychange", onVisible);
      const s = sentinel;
      sentinel = null;
      await s?.release().catch(() => {});
    },
  };
}

/* The screen stays on while a rest is counting down, or while today's session is open on the Train tab
 * with a set logged recently. Leaving a finished or idle session open does not drain the battery. */
export const WORKOUT_IDLE_MS = 15 * 60 * 1000;
export function wantWakeLock(s: { resting: boolean; onTrain: boolean; viewingToday: boolean; finished: boolean; lastSetAt: number; now: number }): boolean {
  if (s.resting) return true;
  return s.onTrain && s.viewingToday && !s.finished && s.lastSetAt > 0 && s.now - s.lastSetAt < WORKOUT_IDLE_MS;
}
