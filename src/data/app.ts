/* The running app: one store, the bits of UI state that cross views, and the background jobs. */
import { useEffect, useState } from "preact/hooks";
import { atom } from "../ui/atom";
import { addDays, todayKey } from "../domain/dates";
import { joinUndos, undoChanges, type Undo } from "../domain/changes";
import { coachKey, todayPayload } from "../domain/coach";
import { HOLD_MS, postingOn } from "../domain/stravaPost";
import { createPwa } from "./pwa";
import { createStore } from "./store";
import { canPostToStrava, createStravaPoster, dropPostingWithoutPermission, setStravaPosting } from "./stravaPoster";
import { applyThemeMeta } from "../ui/themeMeta";
import { createWakeLock } from "../ui/wakeLock";

export const store = createStore({
  storage: localStorage,
  locks: navigator.locks, // undefined in an old browser
  fetch: (input, init) => window.fetch(input, init),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (id) => window.clearTimeout(id),
  onError: (e) => console.error(e),
});

export function useStore() {
  const [, set] = useState(store.rev);
  const seen = store.rev;
  useEffect(() => {
    const off = store.subscribe(() => set(store.rev));
    if (store.rev !== seen) set(store.rev);
    return off;
  }, []);
  return store;
}

export type Tab = "today" | "train" | "run" | "fuel";
export const tab = atom<Tab>("today");
export const today = atom(todayKey());
export const viewing = atom(todayKey());

export interface SheetState { id: string; props?: any }
export const sheet = atom<SheetState | null>(null);
export const openSheet = (id: string, props?: any) => sheet.set({ id, props });
export const closeSheet = () => sheet.set(null);

export interface ToastAction { label: string; run: () => void }
export const toastMessage = atom<{ text: string; n: number; action?: ToastAction } | null>(null);
/* one with a button stays long enough to reach it */
export const TOAST_MS = 2200, TOAST_ACTION_MS = 6000;
let toasts = 0;
export function toast(text: string, action?: ToastAction) {
  const n = ++toasts;
  toastMessage.set({ text, n, action });
  window.setTimeout(() => { if (toastMessage.get()?.n === n) toastMessage.set(null); }, action ? TOAST_ACTION_MS : TOAST_MS);
}
export const flash = atom<string | null>(null);
export function showFlash(text: string) {
  flash.set(text);
  window.setTimeout(() => flash.set(null), 2400);
}

/* the last plan change, while it can still be taken back with one tap */
export const UNDO_MS = 60000;
export const undoable = atom<Undo | null>(null);
export function offerUndo(list: Undo[]) {
  if (!list.length) return;
  const undo = joinUndos(list);
  undoable.set(undo);
  window.setTimeout(() => { if (undoable.get() === undo) undoable.set(null); }, UNDO_MS);
}
export function takeBack() {
  const undo = undoable.get();
  if (!undo) return;
  undoable.set(null);
  const r = undoChanges(store, undo);
  toast(!r.ok ? r.error : store.saved ? "Undone" : "Undone on this screen only. It isn't saved yet.");
}

export function goTab(next: Tab) {
  tab.set(next);
  window.scrollTo(0, 0);
  if (next === "fuel") void store.pullHealth();
}

/* ---------- theme ---------- */
export type Theme = "dark" | "light";
function storedTheme(): Theme {
  try { return localStorage.getItem("platform.theme") === "light" ? "light" : "dark"; } catch { return "dark"; }
}
export const theme = atom<Theme>(storedTheme());
function applyTheme(t: Theme) {
  document.documentElement.dataset.theme = t;
  applyThemeMeta(document, t); // address bar colour and the iOS status bar text
}
export function toggleTheme() {
  const next = theme.get() === "dark" ? "light" : "dark";
  theme.set(next);
  applyTheme(next);
  try { localStorage.setItem("platform.theme", next); } catch { /* private mode */ }
}

/* ---------- screen wake lock ---------- */
export const wakeLock = createWakeLock(navigator as never, document);

/* ---------- service worker ---------- */
export const pwa = createPwa({
  sw: navigator.serviceWorker,
  base: import.meta.env.BASE_URL,
  reload: () => location.reload(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
});

/* ---------- background jobs ---------- */
export const coachCardState = atom<"idle" | "loading" | "error">("idle");
export async function refreshCoachCard(force = false) {
  const k = today.get(), key = coachKey(store, k), current = store.db.coachToday[k];
  if (!force && current?.key === key) return;
  // wait for the cloud reconcile so a stale copy is never treated as the truth
  if (!store.connected() || !store.strava.fetchedAt || !store.synced || coachCardState.get() === "loading") return;
  coachCardState.set("loading");
  const card = await store.api<{ headline?: string; why?: string; call?: string }>("/ai/today", todayPayload(store, k));
  if (!card?.headline) { coachCardState.set("error"); return; }
  store.cache((db) => {
    db.coachToday[k] = { key, headline: card.headline!, why: card.why || "", call: card.call || "go", ts: Date.now() };
    const old = addDays(k, -7);
    Object.keys(db.coachToday).forEach((d) => { if (d < old) delete db.coachToday[d]; });
  });
  coachCardState.set("idle");
}

export async function pullStrava(force = false) {
  if (!store.connected()) return;
  const j = await store.api("/strava/activities?days=400" + (force ? "&force=1" : ""), undefined, "GET");
  if (!j) return;
  store.setStrava({ connected: !!j.connected, acts: j.acts || [], fetchedAt: j.fetchedAt || Date.now(), athlete: j.athlete || null, canPost: !!j.canPost });
  if (dropPostingWithoutPermission(store)) askStravaAuth("Strava posting is off. It needs permission");
  void refreshCoachCard();
  void postSessions();
}
/* set while he is on Strava's screen for the permission to post, so the app can pick up there when he is back */
const ASKED_KEY = "platform.stravaWrite";
/* write: also ask Strava for permission to post */
export async function connectStrava(write = postingOn(store.db)) {
  if (!store.connected()) return toast("Connect cloud sync first");
  const j = await store.api<{ url?: string }>("/strava/connect", write ? { write: true } : undefined);
  if (!j?.url) return toast("Couldn't start the Strava connection");
  try { if (write) localStorage.setItem(ASKED_KEY, "1"); else localStorage.removeItem(ASKED_KEY); } catch { /* private mode */ }
  location.href = j.url;
}
/* Back from Strava. If he went there for the permission to post, the setting is still off: he turns it on, here or in
 * Settings. */
async function stravaConnected() {
  let asked = false;
  try { asked = localStorage.getItem(ASKED_KEY) === "1"; localStorage.removeItem(ASKED_KEY); } catch { /* private mode */ }
  toast("Strava connected");
  goTab("run");
  await pullStrava(true);
  if (!asked || postingOn(store.db) || !store.strava.fetchedAt) return;
  if (canPostToStrava(store)) toast("Strava can post now", { label: "Turn on", run: () => { if (setStravaPosting(store, true)) toast("Posting to Strava is on"); } });
  else askStravaAuth("Strava can't post yet");
}
export async function disconnectStrava() {
  if (!confirm("Disconnect Strava? The plan will stop checking itself off.")) return;
  if (!(await store.api("/strava/disconnect"))) return toast("Couldn't reach the backend");
  store.setStrava({ acts: [], fetchedAt: Date.now(), connected: false, athlete: null, canPost: false });
  dropPostingWithoutPermission(store);
  toast("Strava disconnected");
}

/* ---------- posting to Strava (off unless he turns it on) ---------- */
const askStravaAuth = (text: string) => toast(text, { label: "Re-authorize", run: () => void connectStrava(true) });
export const postSessions = createStravaPoster(store, {
  posted: () => { toast("Posted to Strava"); void pullStrava(); },
  refused: () => { dropPostingWithoutPermission(store); askStravaAuth("Strava posting is off. It needs permission"); },
  onError: (e) => console.error(e),
});
/* Finish was tapped. The workout is saved already, and nothing waits for this. It is posted once HOLD_MS has passed
 * without him reopening it; if the app is closed by then, the next time it opens. */
export function finishedWorkout() {
  if (!postingOn(store.db)) return;
  void store.syncNow();
  window.setTimeout(() => void postSessions(), HOLD_MS + 1000);
}

export function syncAll() {
  void store.syncNow().then(() => { void refreshCoachCard(); void postSessions(); });
  void store.pullHealth();
  void pullStrava(false);
}

function rollDay() {
  const now = todayKey();
  if (now === today.get()) return;
  if (viewing.get() === today.get()) viewing.set(now);
  today.set(now);
}

/* the between-sets timer was removed; clear the countdown it left in storage on older installs */
const RETIRED_TIMER_KEY = "platform.rest";

export function boot() {
  applyTheme(theme.get());
  try { localStorage.removeItem(RETIRED_TIMER_KEY); } catch { /* private mode */ }
  if (store.connected()) syncAll();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) return;
    rollDay();
    syncAll();
  });
  window.addEventListener("online", () => void store.syncNow().then(postSessions));
  window.setInterval(rollDay, 60000);
  window.setInterval(() => void store.pullHealth(), 60000);
  window.setInterval(() => void pullStrava(false), 5 * 60000);
  // back from Strava's Authorize screen (/strava/callback bounces here with ?strava=connected|error)
  const result = new URLSearchParams(location.search).get("strava");
  if (result) {
    history.replaceState({}, "", location.pathname);
    if (result === "connected") void stravaConnected();
    else toast("Strava connection failed. Try again from settings.");
  }
}
