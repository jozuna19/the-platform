/* The running app: one store, the bits of UI state that cross views, and the background jobs. */
import { useEffect, useState } from "preact/hooks";
import { atom } from "../ui/atom";
import { addDays, todayKey } from "../domain/dates";
import { autoDowngrade } from "../domain/run";
import { coachKey, todayPayload } from "../domain/coach";
import { createStore } from "./store";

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

export const toastMessage = atom<{ text: string; n: number } | null>(null);
let toasts = 0;
export function toast(text: string) {
  const n = ++toasts;
  toastMessage.set({ text, n });
  window.setTimeout(() => { if (toastMessage.get()?.n === n) toastMessage.set(null); }, 2200);
}
export const flash = atom<string | null>(null);
export function showFlash(text: string) {
  flash.set(text);
  window.setTimeout(() => flash.set(null), 2400);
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
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", t === "light" ? "#F4F6FA" : "#05070C");
}
export function toggleTheme() {
  const next = theme.get() === "dark" ? "light" : "dark";
  theme.set(next);
  applyTheme(next);
  try { localStorage.setItem("platform.theme", next); } catch { /* private mode */ }
}

/* ---------- rest timer ---------- */
export const rest = atom<{ left: number; total: number } | null>(null);
let restTick = 0;
let restEnds = 0;
let audio: AudioContext | null = null;

function beep() {
  try { navigator.vibrate?.([120, 60, 120]); } catch { /* unsupported */ }
  if (!audio) return;
  const o = audio.createOscillator(), g = audio.createGain();
  o.connect(g);
  g.connect(audio.destination);
  o.frequency.value = 880;
  g.gain.value = 0.05;
  o.start();
  o.stop(audio.currentTime + 0.25);
}
function tickRest() {
  const cur = rest.get();
  if (!cur) return;
  const left = Math.max(0, Math.ceil((restEnds - Date.now()) / 1000)); // wall clock: survives a locked phone
  if (left === cur.left) return;
  rest.set({ ...cur, left });
  if (left === 0) {
    window.clearInterval(restTick);
    beep();
    window.setTimeout(() => { if (rest.get()?.left === 0) rest.set(null); }, 4000);
  }
}
export function startRest(sec = store.db.settings.restSec || 90) {
  try { audio ||= new AudioContext(); void audio.resume(); } catch { /* no sound */ } // must be created inside a tap
  window.clearInterval(restTick);
  restEnds = Date.now() + sec * 1000;
  rest.set({ left: sec, total: sec });
  restTick = window.setInterval(tickRest, 250);
}
export function adjustRest(delta: number) {
  const cur = rest.get();
  if (!cur) return;
  const left = Math.max(5, cur.left + delta);
  if (cur.left === 0) return startRest(left);
  restEnds = Date.now() + left * 1000;
  rest.set({ left, total: Math.max(cur.total, left) });
}
export function stopRest() {
  window.clearInterval(restTick);
  rest.set(null);
}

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

export function boot() {
  applyTheme(theme.get());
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
