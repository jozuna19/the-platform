/* Sends completed sessions to Strava through the Worker, in the background. It only ever runs when posting is on, the
 * write permission is there and this device is in sync; it never throws, and a failure only means another try later.
 * The Worker keeps the record of what was posted, so two devices, or a retry, can't post one workout twice. */
import { todayKey } from "../domain/dates";
import { postingOn, sessionsToPost, type StravaPost } from "../domain/stravaPost";
import type { Store } from "./store";

/* ok: on Strava (duplicate: it already was). scope: not allowed to post. bad: Strava refused this one for good.
 * off, busy, not_connected, failed: nothing was posted, worth another try later. */
export interface PostReply { ok: boolean; duplicate?: boolean; reason?: "off" | "scope" | "not_connected" | "busy" | "bad" | "failed" }

/* posting is on, but Strava hasn't given the permission: nothing is posted until he re-authorizes */
export const needsStravaAuth = (store: Store) => postingOn(store.db) && store.strava.connected === true && store.strava.canPost !== true;

export function setStravaPosting(store: Store, on: boolean) {
  store.update((db) => { db.settings.stravaPost = { on, ts: store.stamp() }; });
}

export function createStravaPoster(store: Store, opts: { now?: () => number; posted?: (p: StravaPost) => void; refused?: () => void; onError?: (e: unknown) => void } = {}) {
  const now = () => (opts.now || Date.now)();
  const settled = new Set<string>(); // nothing more to do for these while the app is open
  let running = false;
  async function send() {
    if (!postingOn(store.db) || !store.connected() || store.status !== "ok" || store.strava.canPost !== true) return;
    for (const p of sessionsToPost(store.db, store.strava, todayKey(now()), now())) {
      if (settled.has(p.key)) continue;
      if (!postingOn(store.db)) return; // turned off while the last one was on its way
      const r = await store.api<PostReply>("/strava/post", p);
      if (r?.ok || r?.reason === "bad") settled.add(p.key);
      if (r?.ok && !r.duplicate) opts.posted?.(p);
      if (r?.reason === "scope") {
        store.setStrava({ ...store.strava, canPost: false });
        opts.refused?.();
        return;
      }
      if (!r || (!r.ok && r.reason !== "bad")) return;
    }
  }
  return async function post(): Promise<void> {
    if (running) return;
    running = true;
    try { await send(); } catch (e) { opts.onError?.(e); } finally { running = false; }
  };
}
