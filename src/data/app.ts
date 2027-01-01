/* The running app: one store, the bits of UI state that cross views, and the background jobs. */
import { useEffect, useState } from "preact/hooks";
import { atom } from "../ui/atom";
import { addDays, todayKey } from "../domain/dates";
import { joinUndos, undoChanges, type Undo } from "../domain/changes";
import { autoDowngrade } from "../domain/run";
import { coachKey, todayPayload } from "../domain/coach";
import { createPwa } from "./pwa";
import { createStore } from "./store";
import { applyThemeMeta } from "../ui/themeMeta";
import { createWakeLock } from "../ui/wakeLock";

export const store = createStore({
  storage: localStorage,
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
  toast(r.ok ? "Undone" : r.error);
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

function afterData() {
  if (autoDowngrade(store, today.get())) toast("Recovery is red, today swapped to easy");
  void refreshCoachCard();
}

export async function pullStrava(force = false) {
  if (!store.connected()) return;
  const j = await store.api("/strava/activities?days=400" + (force ? "&force=1" : ""), undefined, "GET");
  if (!j) return;
  store.setStrava({ connected: !!j.connected, acts: j.acts || [], fetchedAt: j.fetchedAt || Date.now(), athlete: j.athlete || null });
  afterData();
}
export async function connectStrava() {
  if (!store.connected()) return toast("Connect cloud sync first");
  const j = await store.api<{ url?: string }>("/strava/connect");
  if (j?.url) location.href = j.url;
  else toast("Couldn't start the Strava connection");
}
export async function disconnectStrava() {
  if (!confirm("Disconnect Strava? The plan will stop checking itself off.")) return;
  if (!(await store.api("/strava/disconnect"))) return toast("Couldn't reach the backend");
  store.setStrava({ acts: [], fetchedAt: Date.now(), connected: false, athlete: null });
  toast("Strava disconnected");
}

export function syncAll() {
  void store.syncNow().then(afterData);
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
  window.addEventListener("online", () => void store.syncNow());
  window.setInterval(rollDay, 60000);
  window.setInterval(() => void store.pullHealth(), 60000);
  window.setInterval(() => void pullStrava(false), 5 * 60000);
  // back from Strava's Authorize screen (/strava/callback bounces here with ?strava=connected|error)
  const result = new URLSearchParams(location.search).get("strava");
  if (result) {
    history.replaceState({}, "", location.pathname);
    if (result === "connected") { toast("Strava connected"); goTab("run"); void pullStrava(true); }
    else toast("Strava connection failed. Try again from settings.");
  }
}
