/* Sends completed sessions to Strava through the Worker, in the background. It only ever runs when posting is on, the
 * write permission is there and this device is in sync; it never throws, and a failure only means another try later.
 * The Worker keeps the record of what was posted, so two devices, or a retry, can't post one workout twice. */
import { todayKey } from "../domain/dates";
import { postingOn, sessionsToPost, type StravaPost } from "../domain/stravaPost";
import type { Store } from "./store";

/* ok: on Strava (duplicate: it already was). scope: not allowed to post. bad: Strava refused this one for good.
 * off, busy, not_connected, unavailable, failed: nothing was posted, worth another try later. */
export interface PostReply { ok: boolean; duplicate?: boolean; reason?: "off" | "scope" | "not_connected" | "busy" | "bad" | "unavailable" | "failed" }

/* has Strava let the app add activities? */
export const canPostToStrava = (store: Store) => store.strava.canPost === true;

/* Posting can't be turned on without the permission: it stays off, and the caller asks him to authorize. Getting the
 * permission later doesn't turn it on either; he does. Returns whether the setting is now what was asked for. */
export function setStravaPosting(store: Store, on: boolean): boolean {
  if (on && !canPostToStrava(store)) return false;
  store.update((db) => { db.settings.stravaPost = { on, ts: store.stamp() }; });
  return true;
}
/* The setting is on but the permission is gone (he took it back on Strava, or disconnected): it goes off. True when it
 * did, so the caller can ask him to authorize again. */
export function dropPostingWithoutPermission(store: Store): boolean {
  if (!postingOn(store.db) || canPostToStrava(store)) return false;
  return setStravaPosting(store, false);
}

export function createStravaPoster(store: Store, opts: { now?: () => number; posted?: (p: StravaPost) => void; refused?: () => void; onError?: (e: unknown) => void } = {}) {
  const now = () => (opts.now || Date.now)();
  const settled = new Set<string>(); // nothing more to do for these while the app is open
  let running = false;
  const mayPost = () => postingOn(store.db) && store.connected() && store.status === "ok" && canPostToStrava(store);
  const waiting = () => (mayPost() ? sessionsToPost(store.db, store.strava, todayKey(now()), now(), store.health).filter((p) => !settled.has(p.key)) : []);
  async function send() {
    if (!waiting().length) return;
    await store.syncNow(); // he may have reopened the workout, or turned posting off, on another device
    for (const { key } of waiting()) {
      const p = waiting().find((x) => x.key === key); // as it is now: the last one took a while to send
      if (!p) continue;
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
