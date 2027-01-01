/* Run coach: fitness (VDOT from a real result), the generated plan, race list, Strava mirror,
 * readiness and shoes. Ported from the classic app. */
import type { Activity, ClearedRun, Doc, EditedRun, Health, PlannedRun, Race, RemovedRun, RunProfile, RunType, Shoe, Step, Strava } from "../data/types";
import type { Store } from "../data/store";
import { Sync } from "../data/sync";
import { addDays, clockTime, dayKey, dowOf, gapDays, mondayOf } from "./dates";
import { isSplitRunDow, runRoles, splitDay, splitRunDays, splitRunSchedule } from "./program";
import { chosenKind } from "./training";

/* ---------- pace engine (Daniels VDOT) ---------- */
export function vdotFrom(meters: number, sec: number) {
  const t = sec / 60, v = meters / t;
  const vo2 = -4.6 + 0.182258 * v + 0.000104 * v * v;
  const pct = 0.8 + 0.1894393 * Math.exp(-0.012778 * t) + 0.2989558 * Math.exp(-0.1932605 * t);
  return vo2 / pct;
}
function velAt(vdot: number, frac: number) { const c = -4.6 - vdot * frac; return (-0.182258 + Math.sqrt(0.182258 * 0.182258 - 4 * 0.000104 * c)) / (2 * 0.000104); }
const spm = (v: number) => (1609.34 / v) * 60;
export function predictSec(vdot: number, meters: number) {
  let lo = (meters / 500) * 60, hi = (meters / 40) * 60;
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (vdotFrom(meters, mid) > vdot) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}
export const DIST_M: Record<string, number> = { "5K": 5000, "10K": 10000, "10 mi": 16093.4, Half: 21097.5, Marathon: 42195, "1 mi": 1609.34 };
export function distMi(d?: string) {
  const s = String(d || "");
  if (/half/i.test(s)) return 13.1;
  if (/marathon/i.test(s)) return 26.2;
  const m = s.match(/([\d.]+)\s*(mi|k)/i);
  if (!m) return 3.1;
  return m[2].toLowerCase() === "k" ? Math.round(+m[1] * 0.621 * 10) / 10 : +m[1];
}
/* is it written as a distance, so distMi doesn't have to guess? */
export const isDist = (x: unknown) => /^(half( marathon)?|marathon|\d+(\.\d+)?\s*(mi|miles?|k))$/i.test(String(x).trim());
export const goalLabel = (mi: number) => (mi >= 26 ? "Marathon" : mi >= 13 ? "Half" : mi >= 9.9 && mi <= 10.1 ? "10 mi" : mi >= 6 ? "10K" : "5K");
export function hms(sec: number) {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s).padStart(2, "0");
}
/* "h:mm:ss" or "m:ss" (2 parts are always minutes and seconds). Null for anything else:
 * empty, negative, letters, or minutes/seconds past 59 after the first part. */
export function parseHms(s: string): number | null {
  const t = String(s ?? "").trim();
  if (!/^\d+(\.\d+)?(:\d{1,2}(\.\d+)?){1,2}$/.test(t)) return null;
  const p = t.split(":").map(Number);
  if (p.slice(1).some((x) => x >= 60)) return null;
  const sec = p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
  return sec > 0 ? sec : null;
}
/* A race goal or result. For a half marathon or longer, "4:30" means 4 h 30 min, never 4 min 30 s;
 * a full "4:30:00" works for any distance. Times that are impossible for the distance are rejected. */
export function parseRaceTime(s: string, mi: number): number | null {
  const t = String(s ?? "").trim();
  const long = mi >= 13;
  let sec: number | null;
  if (long && /^\d{1,2}:\d{2}$/.test(t)) {
    const [h, m] = t.split(":").map(Number);
    sec = m < 60 && h * 60 + m > 0 ? h * 3600 + m * 60 : null;
  } else sec = parseHms(t);
  if (sec == null || !mi) return sec;
  const pace = sec / mi; // seconds per mile
  return pace >= 180 && pace <= 1800 ? sec : null; // 3:00/mi to 30:00/mi
}
export const raceTimeHint = (mi: number) => (mi >= 26 ? "4:30:00 or 4:30" : mi >= 13 ? "2:15:00 or 2:15" : mi >= 6 ? "55:00" : "28:30");
/* A run's time as typed in the log: a bare number is minutes ("42" = 42:00), "mm:ss" or "h:mm:ss". */
export function parseRunTime(s: string): number | null {
  const t = String(s ?? "").trim();
  if (/^\d+(\.\d+)?$/.test(t)) { const min = Number(t); return min > 0 ? Math.round(min * 60) : null; }
  return parseHms(t);
}
export type ManualRunCheck = { ok: true; mi: number; sec: number; t: string } | { ok: false; error: string };
/* validates the Log a run form; t is stored as h:mm:ss / m:ss so every app reads it the same way */
export function checkManualRun(miles: string, time: string): ManualRunCheck {
  const mi = Number(String(miles ?? "").trim());
  if (!String(miles ?? "").trim() || !isFinite(mi)) return { ok: false, error: "Enter the distance in miles." };
  if (mi <= 0) return { ok: false, error: "Distance must be more than 0 miles." };
  if (mi > 200) return { ok: false, error: "That distance looks wrong. Enter miles, like 3.1." };
  if (!String(time ?? "").trim()) return { ok: false, error: "Enter a time: 42 for 42 minutes, 42:30, or 1:05:00." };
  const sec = parseRunTime(time);
  if (!sec) return { ok: false, error: "That time isn't valid. Use 42 for 42 minutes, 42:30, or 1:05:00." };
  const pace = sec / mi;
  if (pace < 180) return { ok: false, error: "That's faster than 3:00/mi. Check the time (42 means 42 minutes)." };
  if (pace > 3600) return { ok: false, error: "That's slower than 60:00/mi. Check the distance and time." };
  return { ok: true, mi: Math.round(mi * 100) / 100, sec, t: hms(sec) };
}
/* m:ss, rounding the whole number of seconds first so 599.6 s is 10:00, never 9:60 */
export const mmss = (sec: number) => {
  if (!isFinite(sec) || sec < 0) return "—";
  const s = Math.round(sec);
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
};
export const fmtPace = (sec?: number | null) => (!sec || !isFinite(sec) ? "—" : mmss(sec));
export const fmtMin = (min: number) => { const m = Math.round(min); return m >= 60 ? Math.floor(m / 60) + "h " + (m % 60) + "m" : m + " min"; };
export function fmtSec(s: number) {
  s = Math.round(s || 0);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0");
}
export function manualPace(mi: number, t: string) {
  const sec = parseRunTime(t);
  if (!sec || !mi || !isFinite(mi) || mi <= 0) return "—";
  return mmss(sec / mi);
}

/* ---------- races ---------- */
export const RACES: Race[] = [
  { d: "2026-07-04", name: "Peachtree Road Race 10K", where: "Atlanta", done: true, result: "1:11" },
  { d: "2026-10-18", name: "Miche 5K", where: "Piedmont Park", dist: "5K" },
  { d: "2026-10-25", name: "PNC Atlanta 10 Miler", where: "Atlantic Station · Buckhead loop", dist: "10 mi" },
  { d: "2026-10-31", name: "Día de Muertos 5K", where: "Plaza Fiesta · Chamblee", dist: "5K" },
  { d: "2026-11-26", name: "Thanksgiving Half Marathon", where: "Center Parc Stadium", dist: "13.1 mi" },
  /* the goal race: the full 26.2, locked so it can never be read as a half */
  { d: "2027-03-07", name: "Atlanta Marathon Weekend", where: "The Home Depot Backyard", dist: "26.2 mi", goal: true },
];
export const MARATHON_DAY = "2027-03-07";
export const MARATHON_NAME = "Atlanta Marathon Weekend";
/* what older builds shipped as the marathon's distance; never a choice John made */
const LEGACY_MARATHON_DIST = "26.2 or 13.1 mi (TBD)";
export function racesAll(db: Doc): Race[] {
  const out: Record<string, Race> = {};
  RACES.forEach((r) => (out[r.name] = { ...r }));
  Object.entries(db.races || {}).forEach(([name, o]) => {
    if (!o) return;
    if (o.removed) { delete out[name]; return; }
    const saved = { ...o };
    if (saved.dist === LEGACY_MARATHON_DIST) delete saved.dist; // a stored copy of the old default, not an edit
    out[name] = { ...(out[name] || {}), ...saved, name } as Race;
  });
  return Object.values(out).sort((a, b) => (a.d < b.d ? -1 : 1));
}
export const upcomingRaces = (db: Doc, today: string) => racesAll(db).filter((r) => !r.done && r.d >= today);
/* the race the plan builds to: his goal race if it's still ahead, else the Atlanta Marathon */
export function goalRace(db: Doc, today: string, name = db.runProfile?.goalRace): Race | null {
  const ahead = upcomingRaces(db, today);
  return ahead.find((r) => name && r.name === name) || ahead.find((r) => r.goal) || ahead.find((r) => /marathon/i.test(r.name)) || ahead[0] || null;
}
export function editRace(store: Store, name: string, change: Partial<Race> | null) {
  store.update((db) => {
    db.races ||= {};
    db.races[name] = changedRace(db, name, change);
  });
}
/* What the calendar stores for a race after a change; null removes it. Adding a removed race back writes removed: false:
 * dropping the mark instead would let another device's copy put it back in a merge. */
export function changedRace(db: Doc, name: string, change: Partial<Race> | null): Partial<Race> {
  const cur = db.races?.[name];
  return change === null ? { removed: true } : { ...(cur || {}), ...change, ...(cur?.removed ? { removed: false } : {}) };
}

/* ---------- plan ---------- */
export const RUN_PLAN: PlannedRun[] = ([
  ["2026-09-21", "easy", 3], ["2026-09-24", "easy", 3, "finish with 4 × 20s strides"], ["2026-09-26", "long", 4],
  ["2026-09-28", "easy", 3], ["2026-10-01", "tempo", 3, "middle 10 min comfortably hard"], ["2026-10-03", "long", 5],
  ["2026-10-05", "easy", 3], ["2026-10-08", "easy", 4], ["2026-10-10", "long", 6],
  ["2026-10-12", "easy", 3], ["2026-10-15", "tempo", 4, "2 × 8 min comfortably hard"], ["2026-10-17", "long", 5, "easy, you race tomorrow"], ["2026-10-18", "race", 3.1, "Miche 5K"],
  ["2026-10-19", "easy", 3], ["2026-10-22", "easy", 3], ["2026-10-24", "shake", 2, "shakeout, race tomorrow"], ["2026-10-25", "race", 10, "PNC Atlanta 10 Miler = this week's long run"],
  ["2026-10-26", "easy", 3], ["2026-10-29", "tempo", 4, "3 × 6 min comfortably hard"], ["2026-10-31", "race", 7, "Día de Muertos 5K, then 4 easy miles"],
  ["2026-11-02", "easy", 4], ["2026-11-05", "easy", 4], ["2026-11-07", "long", 9],
  ["2026-11-09", "easy", 4], ["2026-11-12", "tempo", 5, "20 min comfortably hard"], ["2026-11-14", "long", 11, "peak long run"],
  ["2026-11-16", "easy", 3], ["2026-11-19", "easy", 4], ["2026-11-21", "long", 7, "taper"],
  ["2026-11-23", "easy", 3], ["2026-11-24", "shake", 2, "shakeout"], ["2026-11-26", "race", 13.1, "Thanksgiving Half"],
] as [string, RunType, number, string?][]).map(([d, type, mi, note]) => ({ d, type, mi, note: note || "" }));
const HISTORY_START = "2026-09-07";

export const RUN_TYPE: Record<RunType, { n: string; pace: string }> = {
  easy: { n: "Easy", pace: "conversational · ~11:30–12:30/mi" },
  tempo: { n: "Tempo", pace: "comfortably hard in the work · ~10:00–10:30/mi" },
  interval: { n: "Intervals", pace: "hard repeats, full recoveries" },
  long: { n: "Long run", pace: "easy pace · slower is fine" },
  race: { n: "Race", pace: "run it, enjoy it" },
  shake: { n: "Shakeout", pace: "very easy" },
};

/* his edit of a date's run; one that was taken back is none at all */
export function runEdit(db: Doc, k: string): RemovedRun | EditedRun | null {
  const o = db.runPlan?.[k];
  return !o || "cleared" in o ? null : o;
}
/* May this generated run be shown? A race has its own date, a run he edited by hand is his call, and a past
 * run from before a split change stays as history. Anything else needs a split run day, so a plan built from
 * older run-day picks can't put a run on Push day. */
const allowed = (db: Doc, p: PlannedRun) => p.type === "race" || !!p.kept || !!runEdit(db, p.d) || isSplitRunDow(db, dowOf(p.d));
/* the generated plan as the stored split allows it */
function generatedPlan(db: Doc): PlannedRun[] {
  return (db.genPlan || []).filter((p) => allowed(db, p));
}
/* first day of the generated plan's first week; history before it is the hand-built RUN_PLAN */
const genStart = (db: Doc) => (db.genPlan?.length ? mondayOf(db.genPlan[0].d) : null);

/* base plan: the generated one once he has onboarded, else the original hand-built weeks (history stays either way) */
export function basePlan(db: Doc): PlannedRun[] {
  const start = genStart(db);
  if (start == null) return RUN_PLAN;
  const history: PlannedRun[] = RUN_PLAN.filter((p) => p.d < start).map((p) => ({ phase: "Base", ...p }));
  return history.concat(generatedPlan(db));
}
export function planFor(db: Doc, k: string): PlannedRun | null {
  const base = basePlan(db).find((p) => p.d === k); // a generated run the split doesn't allow isn't in here
  const o = runEdit(db, k);
  if (!o) return base || null;
  if (o.removed) return null;
  return {
    d: k, type: o.type || base?.type || "easy", mi: o.mi != null ? +o.mi : base?.mi || 3,
    note: o.note != null ? o.note : base?.note || "",
    steps: o.steps !== undefined ? o.steps : o.type && o.type !== base?.type ? null : base?.steps, edited: true,
  };
}
/* Once the plan has run out, the weekly split still says which days are for running.
 * Returns that run type only when nothing else claims the day. On a day that holds a lift and a run, doing
 * the split's own lift doesn't cancel the run; picking a different day type does. */
export function splitRun(db: Doc, k: string): RunType | null {
  const day = splitDay(db, dowOf(k)), chosen = chosenKind(db, k);
  if (!day.run || (chosen && chosen !== day.lift) || planFor(db, k) || runEdit(db, k)) return null;
  const last = basePlan(db).at(-1)?.d;
  return !last || k > last ? day.run : null;
}
export function allPlan(db: Doc): PlannedRun[] {
  const dates = new Set([...basePlan(db).map((p) => p.d), ...Object.keys(db.runPlan || {}).filter((d) => runEdit(db, d))]);
  return [...dates].sort().map((d) => planFor(db, d)).filter((p): p is PlannedRun => !!p);
}
export function planSpan(db: Doc) {
  if (!db.genPlan?.length) return { start: "2026-09-21", weeks: 10 };
  const last = db.genPlan[db.genPlan.length - 1].d;
  return { start: HISTORY_START, weeks: Math.floor(gapDays(HISTORY_START, last) / 7) + 1 };
}
export const planWeek = (db: Doc, k: string) => Math.floor(gapDays(planSpan(db).start, k) / 7) + 1;
export function planPhase(db: Doc, w: number): string {
  if (db.genPlan?.length) {
    if (w <= 2) return "Before the plan";
    const hit = basePlan(db).find((p) => p.phase && planWeek(db, p.d) === w);
    if (hit?.phase) return hit.phase;
  }
  return w < 1 ? "Pre-season" : w <= 3 ? "Base" : w <= 6 ? "Race tune-ups" : w <= 8 ? "Peak" : w <= 9 ? "Taper" : "Race week";
}
/* What an edit becomes when it is taken back. Call it once the plan under it is what it will be. */
export const clearedRun = (db: Doc, d: string, ts: number): ClearedRun => ({ cleared: true, ts, ...(basePlan(db).some((p) => p.d === d) ? {} : { removed: true as const }) });
/* The next three write to the document only; editPlan and moveRun below also save it. Every edit is dated, so the
 * later of two wins when devices merge (sync.js). */
export function setRun(db: Doc, d: string, change: RemovedRun | EditedRun | null) {
  db.runPlan ||= {};
  const cur = planFor(db, d), ts = Sync.stamp(db);
  if (change === null || change.removed) {
    // a skipped run keeps what it was: for a run of his own, or an edited one, nothing else remembers it
    const was = change?.skipped && cur ? { type: cur.type, mi: cur.mi, note: cur.note, steps: copySteps(cur.steps) } : {};
    db.runPlan[d] = { ...change, ...was, removed: true, ts };
    return;
  }
  const edit: EditedRun = {
    type: change.type || cur?.type || "easy",
    mi: change.mi != null ? +change.mi : cur?.mi || 3,
    note: change.note != null ? String(change.note) : cur?.note || "",
    ts,
  };
  if (change.steps !== undefined) edit.steps = change.steps;
  db.runPlan[d] = edit;
}
const copySteps = (steps?: Step[] | null) => (steps?.length ? steps.map((x) => ({ ...x })) : null);
/* Moves the run on `from` to `to`. A run already there trades places with it, so no session is lost. The workout's
 * steps go along only while they still add up: another kind of run or another length drops them. False when there
 * is nothing to move or the day is race day, and then nothing changes. */
export function shiftRun(db: Doc, from: string, to: string, change: { type?: RunType; mi?: number; note?: string } = {}): boolean {
  const cur = planFor(db, from), there = from === to ? null : planFor(db, to);
  if (!cur || there?.type === "race") return false;
  const type = change.type || cur.type, mi = change.mi ?? cur.mi;
  setRun(db, to, { type, mi, note: change.note ?? cur.note, steps: type === cur.type && mi === cur.mi ? copySteps(cur.steps) : null });
  if (from !== to) setRun(db, from, there ? { type: there.type, mi: there.mi, note: there.note, steps: copySteps(there.steps) } : { removed: true, movedTo: to });
  return true;
}
/* Did this day's run get here by hand: moved from another day, added, or made another kind of run? Fewer miles or
 * a new note on a run that was already here isn't that. */
export function wasMoved(db: Doc, k: string): boolean {
  const o = runEdit(db, k);
  if (!o || o.removed) return false;
  const base = basePlan(db).find((p) => p.d === k);
  return !base || (!!o.type && o.type !== base.type);
}
export const editPlan = (store: Store, d: string, change: RemovedRun | EditedRun | null) => store.update((db) => setRun(db, d, change));
/* shiftRun, saved. False when that can't be done. */
export function moveRun(store: Store, from: string, to: string, change: { type?: RunType; mi?: number; note?: string } = {}): boolean {
  let moved = false;
  store.update((db) => { moved = shiftRun(db, from, to, change); });
  return moved;
}
export const planLabel = (p: PlannedRun) =>
  p.type === "race" ? p.note || "Race" : (p.steps && p.type !== "easy" && p.type !== "shake" && p.note ? p.note : (RUN_TYPE[p.type] || RUN_TYPE.easy).n) + " " + p.mi + " mi";
export const planShort = (p: PlannedRun) =>
  p.type === "race" ? "Race" : p.type === "long" ? "Long " + p.mi : p.type === "tempo" ? "Tempo " + p.mi : p.type === "interval" ? "Ints " + p.mi : p.type === "shake" ? "Shake" : "Easy " + p.mi;

/* ---------- Strava mirror (read-only) ---------- */
export const actType = (a: Activity) => String(a.type || "").toLowerCase();
export const isGlitch = (a: Activity) => a.paceSec != null && (a.paceSec < 300 || a.paceSec > 1200);
export const isRunAct = (a: Activity) => ["run", "trailrun", "virtualrun"].includes(actType(a)) && !isGlitch(a) && a.mi >= 0.5;
export const isTrainAct = (a: Activity) => { const t = actType(a); return !(t === "walk" || (t === "hike" && a.mi < 2)); };
export const runsOn = (s: Strava, k: string) => s.acts.filter((a) => a.date === k && isRunAct(a));
export function planDone(s: Strava, p: PlannedRun) {
  const runs = runsOn(s, p.d);
  if (!runs.length) return null;
  const mi = runs.reduce((a, r) => a + r.mi, 0);
  return p.type === "race" || mi >= p.mi * 0.7 ? { mi: Math.round(mi * 100) / 100, runs } : null;
}
export function weekMiles(s: Strava, today: string, n: number) {
  const monday = mondayOf(today);
  return Array.from({ length: n }, (_, i) => {
    const start = addDays(monday, -7 * (n - 1 - i)), end = addDays(start, 7);
    const runs = s.acts.filter((a) => isRunAct(a) && a.date >= start && a.date < end);
    return { start, mi: Math.round(runs.reduce((x, a) => x + a.mi, 0) * 10) / 10, runs: runs.length };
  });
}
export function trainStreak(s: Strava, today: string) {
  const days = new Set(s.acts.filter(isTrainAct).map((a) => a.date));
  let n = 0, d = today;
  if (!days.has(d)) d = addDays(d, -1);
  while (days.has(d)) { n++; d = addDays(d, -1); }
  return n;
}

/* ---------- fitness and pace zones ---------- */
/* Fitness is the best (highest-VDOT) qualifying effort: his reference result, or a run on a race day
 * after it that was the race itself (flagged a race on Strava, or about the race's distance). Warm-ups,
 * cool-downs and runs that bundle the race with easy miles all score lower, so they never win. */
export function runFitness(db: Doc, strava: Strava) {
  const prof = db.runProfile;
  if (!prof?.ref) return null;
  const refDate = prof.ref.date || prof.created || "";
  let best: { vdot: number; label: string; date: string; fromRace?: boolean } =
    { vdot: vdotFrom(prof.ref.m, prof.ref.sec), label: prof.ref.label, date: refDate };
  if (!isFinite(best.vdot)) best = { ...best, vdot: 0 };
  const raceDays: Record<string, Race> = {};
  racesAll(db).forEach((r) => (raceDays[r.d] = r));
  strava.acts.filter(isRunAct).forEach((a) => {
    const r = raceDays[a.date];
    if (!r || a.date <= refDate || a.mi < 2.9 || !(a.min > 0)) return;
    const raceMi = distMi(r.dist || r.name);
    if (a.workoutType !== 1 && Math.abs(a.mi - raceMi) > Math.max(0.35, raceMi * 0.08)) return;
    const vdot = vdotFrom(a.mi * 1609.34, a.min * 60);
    if (!isFinite(vdot) || vdot <= best.vdot) return;
    best = { vdot, label: (r.name || "Race") + " · " + a.mi.toFixed(2) + " mi in " + hms(a.min * 60), date: a.date, fromRace: true };
  });
  return best.vdot > 0 ? best : null;
}
/* what the paces rest on: a pace adjustment belongs to one result and ends when a new one replaces it */
export const fitBasis = (f: { label: string; date: string }) => f.label + "|" + f.date;
export type Zones = Record<string, [number, number]>;
export function paceZones(vdot: number | null): Zones | null {
  if (!vdot || !isFinite(vdot) || vdot <= 0) return null;
  const hm = predictSec(vdot, 21097.5) / 13.1094;
  return {
    E: [spm(velAt(vdot, 0.74)), spm(velAt(vdot, 0.62))],
    L: [spm(velAt(vdot, 0.7)), spm(velAt(vdot, 0.6))],
    HM: [hm - 5, hm + 5],
    T: [spm(velAt(vdot, 0.88)) - 5, spm(velAt(vdot, 0.88)) + 5],
    I: [spm(velAt(vdot, 0.975)) - 5, spm(velAt(vdot, 0.975)) + 5],
    R: [spm(velAt(vdot, 1.05)) - 5, spm(velAt(vdot, 1.05)) + 5],
  };
}
export const ZONE_NAME: Record<string, string> = { E: "Easy", L: "Long-run easy", HM: "Half pace", T: "Threshold", I: "Interval", R: "Repetition", G: "Goal race pace" };
/* the goal race's distance; the marathon when there is no race ahead */
export const goalMi = (db: Doc, today: string) => distMi(goalRace(db, today)?.dist || "26.2 mi");
/* Pace zones, always with G (goal race pace): from his goal time, or for a "best effort" plan from what
 * his fitness predicts for the goal race. */
export function curZones(db: Doc, strava: Strava, today: string): Zones | null {
  const f = runFitness(db, strava);
  const z = f ? paceZones(f.vdot) : null;
  if (!z) return null;
  const adj = db.runProfile?.paceAdj;
  if (adj && adj.s && adj.basis === fitBasis(f!)) for (const code of Object.keys(z)) z[code] = [z[code][0] + adj.s, z[code][1] + adj.s];
  const mi = goalMi(db, today), goalSec = db.runProfile?.goalSec;
  const g = goalSec && goalSec > 0 ? goalSec / mi : predictSec(f!.vdot, mi * 1609.34) / mi;
  if (isFinite(g) && g > 0) z.G = [g - 4, g + 4];
  return z;
}
export const zoneTxt = (code: string, z: Zones | null) =>
  z?.[code] && isFinite(z[code][0]) && isFinite(z[code][1]) ? mmss(z[code][0]) + "–" + mmss(z[code][1]) + "/mi" : "";
/* how each zone feels, for when there are no numbers (no fitness result yet) */
export const ZONE_FEEL: Record<string, string> = {
  E: "conversational", L: "easy, conversational", HM: "half-marathon effort", T: "comfortably hard",
  I: "hard, about 5K effort", R: "fast and relaxed", G: "goal race effort",
};
/* a zone's pace, or how it should feel: never blank */
export const paceTxt = (code: string, z: Zones | null) => zoneTxt(code, z) || ZONE_FEEL[code] || "by feel";

/* ---------- workouts ---------- */
function wkSteps(kind: string, lvl: number): { name: string; type: RunType; steps: Step[] } {
  lvl = Math.max(0, Math.min(3, lvl | 0));
  const wu: Step = { k: "wu", mi: 1, z: "E" }, cd: Step = { k: "cd", mi: 1, z: "E" };
  const W: Record<string, { name: string; type: RunType; steps: Step[] }> = {
    cruise: { name: "Cruise intervals", type: "tempo", steps: [wu, { k: "rep", n: [3, 3, 4, 4][lvl], min: [6, 8, 8, 10][lvl], z: "T", rest: "1 min jog" }, cd] },
    tempo: { name: "Tempo run", type: "tempo", steps: [wu, { k: "rep", n: 1, min: [15, 20, 22, 25][lvl], z: "T" }, cd] },
    k800: { name: "800s", type: "interval", steps: [wu, { k: "rep", n: [4, 5, 6, 6][lvl], dist: 800, z: "I", rest: "2 min jog" }, cd] },
    k1000: { name: "1K repeats", type: "interval", steps: [wu, { k: "rep", n: [3, 4, 5, 5][lvl], dist: 1000, z: "I", rest: "2:30 jog" }, cd] },
    hmpace: { name: "Goal-pace miles", type: "tempo", steps: [wu, { k: "rep", n: [2, 2, 3, 2][lvl], dist: [1609, 2414, 2414, 4828][lvl], z: "G", rest: "3 min jog" }, cd] },
    sharpen: { name: "Sharpener", type: "interval", steps: [wu, { k: "rep", n: 4, min: 2, z: "T", rest: "2 min jog" }, { k: "strides", n: 4 }, { k: "cd", mi: 0.5, z: "E" }] },
    strides: { name: "Easy + strides", type: "easy", steps: [{ k: "easy", mi: 0, z: "E" }, { k: "strides", n: 6 }] },
  };
  return W[kind];
}
function stepMiles(s: Step, z: Zones | null) {
  if (s.k === "wu" || s.k === "cd" || s.k === "easy") return s.mi || 0;
  if (s.k === "strides") return 0.3;
  const zone = s.z ? z?.[s.z] : undefined;
  const work = s.dist ? (s.n! * s.dist) / 1609.34 : (s.n! * s.min! * 60) / (zone ? (zone[0] + zone[1]) / 2 : 600);
  return work + (s.n! - 1) * 0.2;
}
export function stepTxt(s: Step, z: Zones | null) {
  if (s.k === "wu") return "Warm up " + s.mi + " mi easy (" + paceTxt("E", z) + ")";
  if (s.k === "cd") return "Cool down " + s.mi + " mi easy";
  if (s.k === "easy") return (s.mi ? s.mi + " mi " : "") + "easy (" + paceTxt(s.z === "L" ? "L" : "E", z) + ")";
  if (s.k === "strides") return s.n + " × 20s strides, quick and relaxed, walk back";
  const len = s.dist ? (s.dist % 1609 === 0 ? (s.dist / 1609.34).toFixed(0) + " mi" : s.dist === 2414 ? "1.5 mi" : s.dist === 4828 ? "3 mi" : s.dist + "m") : s.min + " min";
  const zone = s.z || "T";
  return (s.n! > 1 ? s.n + " × " : "") + len + " @ " + (ZONE_NAME[zone] || "Workout pace") + " " + paceTxt(zone, z) + (s.rest && s.n! > 1 ? " · " + s.rest + " between" : "");
}
/* how to punch it into the Ultra */
export function watchTxt(p: PlannedRun, z: Zones | null, goalSec?: number | null) {
  if (!p.steps?.length) {
    if (p.type === "race") return "Outdoor Run → set a Pacer for " + p.mi + " mi" + (goalSec && p.mi >= 13 ? " at " + hms(goalSec) : "") + ". Turn on Track Detection only at a track.";
    if (p.type === "easy" || p.type === "long" || p.type === "shake") return "Outdoor Run → Custom → Work " + p.mi + " mi, Pace alert " + paceTxt(p.type === "long" ? "L" : "E", z).replace("/mi", "") + " (range). Also add a Heart Rate Zone 2 alert if you'd rather run by feel.";
    return "";
  }
  const out = p.steps.map((s) => {
    if (s.k === "wu") return "Warmup: " + s.mi + " mi";
    if (s.k === "cd") return "Cooldown: " + s.mi + " mi";
    if (s.k === "rep") return "Work: " + (s.dist ? (s.dist / 1609.34 >= 1 ? (s.dist / 1609.34).toFixed(1) + " mi" : s.dist + " m") : s.min + " min") + ", pace alert " + paceTxt(s.z || "T", z).replace("/mi", "") + (s.n! > 1 ? " · Recovery: " + (s.rest || "2 min") + " · Repeat ×" + s.n : "");
    if (s.k === "strides") return "Work: 20 s fast + Recovery 60 s · Repeat ×" + s.n;
    return "Work: " + (s.mi || "most of the run") + " mi easy";
  });
  return "Outdoor Run → ··· → Create Workout → Custom. " + out.join(" → ");
}
export function paceFor(p: PlannedRun | null, z: Zones | null) {
  if (!p) return "";
  if (!z) return RUN_TYPE[p.type]?.pace || "";
  if (p.type === "race") return "race it hard";
  if (p.type === "long") return "easy " + paceTxt("L", z);
  if (p.type === "easy" || p.type === "shake") return "easy " + paceTxt("E", z);
  const rep = p.steps?.find((s) => s.k === "rep");
  return rep ? (ZONE_NAME[rep.z || "T"] || "Workout pace") + " " + paceTxt(rep.z || "T", z) : RUN_TYPE[p.type]?.pace || "";
}

/* ---------- generator ---------- */
const r05 = (x: number) => Math.max(2, Math.round(x * 2) / 2);
/* the longest long run a plan for this goal race builds to */
const peakLongFor = (prof: RunProfile, gMi: number) => prof.peakLong || (gMi >= 20 ? 20 : gMi >= 13 ? 12 : Math.max(6, Math.round(gMi * 1.2)));
export function genRunPlan(db: Doc, strava: Strava, today: string, prof: RunProfile): PlannedRun[] {
  const goal = goalRace(db, today, prof.goalRace);
  if (!goal) return [];
  const races: Record<string, Race> = {};
  racesAll(db).forEach((r) => { if (!r.done && r.d >= today && r.d <= goal.d) races[r.d] = r; });
  const raceMi = (r: Race) => distMi(r.dist);
  const gMi = raceMi(goal), isM = gMi >= 20;
  // run days come from the stored weekly split, never from the profile's old day picks
  const roles = new Map(splitRunDays(db).map((x) => [x.dow, x.role]));
  const ramp = prof.push ? 1.12 : 1.08, peakLong = peakLongFor(prof, gMi);
  const ws = mondayOf(today), nWeeks = Math.ceil((gapDays(today, goal.d) + ((dowOf(today) + 6) % 7) + 1) / 7);
  let vol = Math.max(8, prof.weeklyMi || 12), longMi = Math.max(4, prof.longMi || 5);
  let reached = Math.min(peakLong, longMi); // the longest run so far: the taper comes down from this, not from a peak he never got to
  const plan: PlannedRun[] = [], qCycle = ["cruise", "k800", "tempo", "k1000", "hmpace"];
  let qi = 0;
  const z = curZones(db, strava, today);
  for (let w = 0; w < nWeeks; w++) {
    const wStart = addDays(ws, w * 7), wEnd = addDays(wStart, 6), toGoal = nWeeks - 1 - w;
    const cut = w > 0 && w % 4 === 3 && toGoal > 4;
    const tapW = isM ? 2 : 1; // marathon tapers 2 weeks
    let phase = toGoal === 0 ? "Race week" : toGoal <= tapW ? "Taper" : toGoal <= tapW + 2 ? "Peak" : "";
    let target = toGoal === 0 ? vol * 0.45 : toGoal <= tapW ? vol * (toGoal === 1 ? 0.6 : 0.8) : cut ? vol * 0.8 : vol;
    const lng = toGoal === 0 ? 0 : isM
      ? toGoal === 1 ? Math.round(reached * 0.6) : toGoal === 2 ? Math.round(reached * 0.8) : cut ? Math.max(6, Math.round(longMi * 0.7)) : longMi
      : toGoal === 1 ? Math.min(7, reached) : cut ? Math.max(4, longMi - 2) : longMi;
    if (isM && lng) target = Math.max(target, lng * 1.8); // long run ≈ 55% of the week, not 90%
    const lvl = Math.min(3, Math.floor(w / 2));
    const wkRaces = Object.keys(races).filter((k) => k >= wStart && k <= wEnd);
    const raceTotal = wkRaces.reduce((a, k) => a + raceMi(races[k]), 0);
    const bigRace = wkRaces.some((k) => raceMi(races[k]) >= 9);
    if (!phase) phase = wkRaces.length ? "Tune-up races" : w < 2 ? "Base" : "Build";
    type Slot = Partial<PlannedRun> & { d: string; dow?: number };
    const slots: Slot[] = [];
    for (let i = 0; i < 7; i++) {
      const k = addDays(wStart, i);
      if (k < today || k > goal.d) continue;
      const dw = dowOf(k);
      if (races[k]) { slots.push({ d: k, type: "race", mi: raceMi(races[k]), note: races[k].name, phase }); continue; }
      if (!roles.has(dw)) continue;
      slots.push({ d: k, dow: dw, phase });
    }
    // role assignment around races
    for (const s of slots) {
      if (s.type) continue;
      const role = roles.get(s.dow!);
      const rks = Object.keys(races);
      const before = rks.some((rk) => gapDays(s.d, rk) === 1);
      const after = rks.some((rk) => gapDays(rk, s.d) === 1);
      const near = rks.some((rk) => { const g = gapDays(s.d, rk); return g >= 2 && g <= 3; });
      if (before) { s.type = "shake"; s.mi = 2; s.note = "shakeout, race tomorrow"; s.steps = [{ k: "easy", mi: 1.7, z: "E" }, { k: "strides", n: 4 }]; }
      else if (after) { s.type = "easy"; s.mi = bigRace ? 2.5 : 3; s.note = "recovery jog, very easy"; }
      else if (role === "long" && !bigRace && lng) {
        s.type = "long"; s.mi = lng;
        reached = Math.max(reached, Math.min(peakLong, lng));
        const gpm = toGoal <= tapW + 2 && toGoal >= 2 && lng >= 9 ? (isM ? Math.min(8, Math.round(lng * 0.4)) : 2) : 0;
        if (isM && lng >= 18 && !gpm) s.note = "easy, practice race-day fueling (gel every 45 min)";
        else s.note = gpm ? "last " + gpm + " mi at goal " + goalLabel(gMi).toLowerCase() + " pace" : isM && lng >= 12 ? "easy, fuel every 45 min" : "";
        if (gpm) s.steps = [{ k: "easy", mi: lng - gpm, z: "L" }, { k: "rep", n: 1, dist: Math.round(gpm * 1609.34), z: "G" }];
      } else if (role === "quality" && !near && toGoal > 0) {
        const wk = wkSteps(toGoal === 1 ? "sharpen" : qCycle[qi++ % qCycle.length], lvl);
        s.type = wk.type; s.note = wk.name; s.steps = wk.steps;
      } else if (role === "quality" && near) { s.type = "easy"; s.note = "easy + strides, race this week"; s.steps = wkSteps("strides", 0).steps; }
      else s.type = "easy";
    }
    // fill easy mileage to hit the weekly target
    let fixed = raceTotal;
    const easy: Slot[] = [];
    for (const s of slots) {
      if (s.type === "race") continue;
      if (s.steps && s.type !== "easy" && s.type !== "shake") s.mi = Math.round(s.steps.reduce((a, x) => a + stepMiles(x, z), 0) * 2) / 2;
      if (s.mi) fixed += s.mi; else easy.push(s);
    }
    const each = easy.length ? (target - fixed) / easy.length : 0;
    for (const s of easy) {
      s.mi = r05(Math.min(Math.max(each, 3), Math.max(3, lng * 0.6)));
      if (s.steps) s.steps = [{ k: "easy", mi: s.mi - 0.3, z: "E" }, { k: "strides", n: 6 }];
    }
    for (const { dow: _dow, ...s } of slots) plan.push({ note: "", ...s } as PlannedRun);
    wkRaces.forEach((k) => { const m = raceMi(races[k]); if (m >= 9) { longMi = Math.max(longMi, m - 1); reached = Math.max(reached, Math.min(peakLong, m)); } });
    if (!cut && toGoal > tapW) { vol *= ramp; longMi = Math.min(peakLong, longMi + (isM ? 2 : prof.push ? 1.5 : 1)); }
  }
  return plan;
}
/* Sets the profile's run days to the split's. Returns true when something changed. */
export function alignProfileToSplit(db: Doc): boolean {
  const p = db.runProfile;
  if (!p) return false;
  const s = splitRunSchedule(db), roles = runRoles(db);
  const same = Array.isArray(p.days) && p.days.length === s.days.length && s.days.every((d) => p.days.includes(d));
  // a profile from before roles were stored matches when its days do and no day's role is hidden by them
  const known = p.roles === undefined ? splitRunDays(db).filter((x) => x.role === "quality").length <= 1 : p.roles === roles;
  if (same && known && p.longDay === s.longDay && p.qualityDay === s.qualityDay) return false;
  p.days = s.days.slice(); p.longDay = s.longDay; p.qualityDay = s.qualityDay; p.roles = roles;
  return true;
}
/* Before the split changes: past generated runs he can see now stay visible, whatever day they were on. */
export function keepPastRuns(db: Doc, today: string) {
  for (const p of db.genPlan || []) if (p.d < today && p.type !== "race" && !p.kept && isSplitRunDow(db, dowOf(p.d))) p.kept = true;
}
const isQuality = (t: RunType) => t === "tempo" || t === "interval";
/* Moves the plan's coming runs onto the split's run days: the long run to the long day, workouts to quality
 * days, easy runs to easy days. Each week keeps its own sessions and mileage, so a plan ten weeks into its
 * build doesn't start again at week one. Weeks that hold a race (and runs the week never had) come from a
 * freshly generated plan, which knows how to place runs around a race. Races, past runs, runs he edited by
 * hand and a run already done today stay where they are. Running it twice changes nothing. */
export function refitPlan(db: Doc, strava: Strava, today: string): PlannedRun[] | null {
  const gen = db.genPlan;
  if (!gen?.length) return gen;
  const stays = (p: PlannedRun) => p.d < today || p.type === "race" || !!runEdit(db, p.d) || (p.d === today && !!planDone(strava, p));
  const kept = gen.filter(stays), moving = gen.filter((p) => !stays(p));
  const fresh = db.runProfile ? genRunPlan(db, strava, today, db.runProfile) : [];
  const freshOn = new Map(fresh.filter((p) => p.type !== "race").map((p) => [p.d, p]));
  const last = [...gen, ...fresh].reduce((a, p) => (p.d > a ? p.d : a), today);
  const taken = new Set(kept.filter((p) => p.d >= today).map((p) => p.d));
  for (const d of Object.keys(db.runPlan || {})) if (d >= today && runEdit(db, d)) taken.add(d);
  const raceDays = new Set([...kept, ...fresh].filter((p) => p.type === "race" && p.d >= today).map((p) => p.d));
  const roles = splitRunDays(db), out = [...kept];
  for (let monday = mondayOf(today); monday <= last; monday = addDays(monday, 7)) {
    const inWeek = (d: string) => d >= monday && d <= addDays(monday, 6);
    const slots = roles.map((r) => ({ d: addDays(monday, (r.dow + 6) % 7), role: r.role })).filter((s) => s.d >= today && !taken.has(s.d) && !raceDays.has(s.d));
    // a race in the week, or the day before or after it, changes what the runs around it should be
    if (db.runProfile && [...raceDays].some((d) => inWeek(d) || inWeek(addDays(d, -1)) || inWeek(addDays(d, 1)))) {
      for (const s of slots) { const p = freshOn.get(s.d); if (p) out.push(p); }
      continue;
    }
    const left = moving.filter((p) => inWeek(p.d)), phase = left[0]?.phase;
    const put = (slot: { d: string }, p: PlannedRun, as = p) => { out.push({ ...as, d: slot.d }); left.splice(left.indexOf(p), 1); slots.splice(slots.findIndex((s) => s.d === slot.d), 1); };
    const fits = (role: string, p: PlannedRun) => (role === "long" ? p.type === "long" : role === "quality" ? isQuality(p.type) : p.type !== "long" && !isQuality(p.type));
    for (const s of [...slots]) { const p = left.find((x) => x.d === s.d && fits(s.role, x)); if (p) put(s, p); } // already right
    for (const s of [...slots]) { const p = left.find((x) => fits(s.role, x)); if (p) put(s, p); }
    // no day left for its kind: a session fills an open day as an easy run, never a second hard one
    const longest = Math.max(0, ...out.filter((p) => inWeek(p.d)).map((p) => p.mi));
    for (const s of [...slots]) {
      const p = s.role === "easy" ? left[0] : undefined;
      if (p) put(s, p, { ...p, type: "easy", mi: Math.min(p.mi, Math.max(4, Math.round(longest * 0.6))), note: "", steps: null });
    }
    // a run day still without one gets that day's run from a fresh plan (an easy run stays when there is none). A day can
    // also be open because its run is already behind him this week, so the week never gains more than it is short.
    let short = roles.length - out.filter((p) => inWeek(p.d) && p.type !== "race").length;
    for (const s of slots) {
      const p = freshOn.get(s.d) ?? left.find((x) => x.type !== "long" && !isQuality(x.type));
      if (p && short-- > 0) { out.push({ ...p, d: s.d, phase: phase ?? p.phase }); if (left.includes(p)) left.splice(left.indexOf(p), 1); }
    }
  }
  return out.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
}
const EMPTY_STRAVA: Strava = { acts: [], fetchedAt: 0, connected: null, athlete: null };
/* On load, whenever sync brings a document in, and after the split changes: the profile follows the split, and
 * a generated plan whose coming runs don't match it is refitted from today on. Past generated runs stay as
 * history, and his own runPlan edits are kept. Returns true when the document changed. */
export function migrateRunPlanToSplit(db: Doc, today: string, strava: Strava = EMPTY_STRAVA): boolean {
  const gen = db.genPlan, moved = alignProfileToSplit(db);
  const off = !!gen?.some((p) => p.d >= today && !allowed(db, p));
  if (!gen?.length || (!moved && !off)) return moved;
  const next = refitPlan(db, strava, today);
  if (!moved && JSON.stringify(next) === JSON.stringify(gen)) return false;
  db.genPlan = next?.length ? next : null;
  return true;
}

/* Which of the profile's two mileage numbers he gave for this build. The others come from where his training is now. */
export interface Given { weeklyMi?: boolean; longMi?: boolean }
const AS_GIVEN: Given = { weeklyMi: true, longMi: true };
/* What he is running now: his last weeks on Strava. Without Strava, the weeks behind him in the plan he has; else what
 * the plan was last built on. */
export interface Load { weeklyMi: number; longMi: number; from: "strava" | "plan" | "profile" | "none" }
export function currentLoad(db: Doc, strava: Strava, today: string): Load {
  const { weeklyMi, longMi } = stravaDefaults(strava, today), p = db.runProfile;
  if (strava.acts.some((a) => isRunAct(a) && a.date >= addDays(today, -28))) return { weeklyMi, longMi, from: "strava" };
  if (!p) return { weeklyMi, longMi, from: "none" };
  const saved: Load = { weeklyMi: p.weeklyMi, longMi: p.longMi, from: "profile" };
  if (strava.connected && strava.fetchedAt) return saved; // Strava answered, and he hasn't run: planned miles aren't run miles
  const start = genStart(db), monday = mondayOf(today);
  const weeks = start == null ? [] : [1, 2, 3, 4].map((i) => addDays(monday, -7 * i)).filter((d) => d >= start);
  if (!weeks.length) return saved;
  const behind = allPlan(db).filter((q) => q.d >= weeks[weeks.length - 1] && q.d < monday).map((q) => q.mi);
  const half = (x: number) => Math.round(x * 2) / 2;
  return { weeklyMi: Math.max(p.weeklyMi, half(behind.reduce((a, x) => a + x, 0) / weeks.length)), longMi: Math.max(p.longMi, half(Math.min(26, Math.max(0, ...behind)))), from: "plan" };
}
/* The profile a plan built again starts from. Partway through a plan that is the week he is in, as planned, while that is
 * no big step from what he is running (2 miles on the long run, a fifth on the week), so the build goes on. */
function startFrom(db: Doc, today: string, prof: RunProfile, load: Load, given: Given): RunProfile {
  const monday = mondayOf(today), goal = goalRace(db, today, prof.goalRace);
  const week = db.genPlan?.length ? allPlan(db).filter((p) => p.type !== "race" && p.d >= monday && p.d <= addDays(monday, 6)) : [];
  const between = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
  const long = between(Math.max(0, ...week.filter((p) => p.type === "long").map((p) => p.mi)), load.longMi, load.longMi + 2);
  return {
    ...prof,
    weeklyMi: given.weeklyMi ? prof.weeklyMi : between(week.reduce((a, p) => a + p.mi, 0), load.weeklyMi, load.weeklyMi * 1.2),
    longMi: given.longMi ? prof.longMi : goal ? Math.min(long, peakLongFor(prof, distMi(goal.dist))) : long,
  };
}
/* A typed race result keeps the day it was entered while it is the same result: dated today again, it would count as newer
 * than the races he has run since. */
export const resultDate = (was: RunProfile | null | undefined, dist: string, sec: number, today: string): string =>
  was?.ref?.manual && was.ref.dist === dist && Math.round(was.ref.sec) === Math.round(sec) ? was.ref.date || was.created || today : today;

/* Builds the coming plan again from the profile. Past runs, and edits to past days, are kept. */
export function rebuildRunPlan(store: Store, today: string, given: Given = AS_GIVEN) {
  const n = regenerate(store.db, store.strava, today, given);
  if (store.db.runProfile) store.save();
  return n;
}
/* The same, on a document, without saving. Returns how many runs were built. What he has behind him stays: the plan up to
 * today, and today's run once it is done. keepEdits: his changes to coming runs stay too. */
export function regenerate(db: Doc, strava: Strava, today: string, given: Given = AS_GIVEN, keepEdits = false) {
  const prof = db.runProfile;
  if (!prof) return 0;
  alignProfileToSplit(db);
  let start = prof;
  if (!given.weeklyMi || !given.longMi) {
    const load = currentLoad(db, strava, today);
    start = startFrom(db, today, prof, load, given);
    if (!given.weeklyMi) prof.weeklyMi = load.weeklyMi;
    if (!given.longMi) prof.longMi = load.longMi;
  }
  const now = planFor(db, today), from = now && planDone(strava, now) ? addDays(today, 1) : today; // the first day that is planned again
  const fresh = genRunPlan(db, strava, today, start).filter((p) => p.d >= from);
  db.genPlan = [...(db.genPlan || []).filter((p) => p.d < from), ...fresh];
  if (!keepEdits) {
    const ts = Sync.stamp(db);
    for (const d of Object.keys(db.runPlan || {})) if (d >= from && runEdit(db, d)) db.runPlan[d] = clearedRun(db, d, ts);
    // today's recovery swap was an edit to the old plan; null (not delete) so the clear syncs and a red
    // recovery can be asked about again for the new plan
    if (from === today && db.readyApplied?.[today]) db.readyApplied[today] = null;
  }
  prof.builtAt = Date.now();
  return fresh.length;
}
/* After the race calendar changed: the plan's coming race days follow it. `before` is the document before the change.
 * A new date, distance or race for the goal builds the coming weeks again, from where his training is. Another race only
 * changes its own week and the runs next to it. Past runs and the runs he edited stay, except on a new race day.
 * A plan that has run out is left alone until there is a race ahead that wasn't there before, such as one put off after
 * its day: then the weeks to it are built. */
export function followRaces(db: Doc, strava: Strava, today: string, before: Doc) {
  const gen = db.genPlan || [], prof = db.runProfile, all = racesAll(db), goal = goalRace(db, today), was = goalRace(before, today);
  const samePlace = (a: Race, b: Race) => a.d === b.d && distMi(a.dist) === distMi(b.dist);
  const over = !gen.some((p) => p.d >= today), known = upcomingRaces(before, today);
  const isNew = (r: Race) => !known.some((x) => x.name === r.name && samePlace(x, r));
  if (!gen.length || (over && !upcomingRaces(db, today).some(isNew))) return;
  if (was && all.some((r) => r.name === was.name && r.done && samePlace(r, was))) return; // only marked as run
  const planned = gen.filter((p) => p.type === "race" && p.d >= today), last = goal?.d ?? gen[gen.length - 1].d;
  const ahead = all.filter((r) => !r.done && r.d >= today && r.d <= last);
  const moved = new Set([
    ...planned.filter((p) => { const r = all.find((x) => x.d === p.d); return !r || (!r.done && (r.name !== p.note || distMi(r.dist) !== p.mi)); }).map((p) => p.d),
    ...ahead.filter((r) => !planned.some((p) => p.d === r.d)).map((r) => r.d),
  ]);
  const ts = Sync.stamp(db), edits = Object.keys(db.runPlan || {}).filter((d) => {
    const o = d >= today ? runEdit(db, d) : null;
    return !!o && moved.has(d) && (ahead.some((r) => r.d === d) || (!o.removed && o.type === "race"));
  });
  if (prof && goal && (over || (was && (was.name !== goal.name || !samePlace(was, goal))))) {
    const builtFor = over ? gen.filter((p) => p.type === "race").at(-1)?.mi : distMi(was!.dist);
    if (builtFor !== distMi(goal.dist)) prof.goalSec = null; // a time for another distance
    // a race that was put off didn't happen on its old day, unless he ran that day
    const ran = (d: string) => runsOn(strava, d).length > 0 || db.runs.some((x) => x.d === d);
    const putOff = (p: PlannedRun) => p.type === "race" && p.d < today && !ran(p.d) && all.some((r) => r.name === p.note && !r.done && r.d >= today);
    if (over) db.genPlan = gen.filter((p) => !putOff(p));
    regenerate(db, strava, today, {}, true);
  } else if (moved.size) {
    const fresh = prof && goal ? genRunPlan(db, strava, today, startFrom(db, today, prof, currentLoad(db, strava, today), {})) : [];
    const near = (d: string) => fresh.length > 0 && [...moved].some((r) => [-1, 0, 1].some((i) => mondayOf(addDays(r, i)) === mondayOf(d)));
    const now = planFor(db, today), from = now && planDone(strava, now) ? addDays(today, 1) : today;
    const raceOn = (d: string) => ahead.some((r) => r.d === d);
    const kept = gen.filter((p) => p.d < from || (p.type === "race" ? !moved.has(p.d) : !raceOn(p.d) && (!near(p.d) || !!runEdit(db, p.d))));
    const days = new Set(kept.map((p) => p.d));
    const races: PlannedRun[] = ahead.map((r) => fresh.find((p) => p.d === r.d) ?? { d: r.d, type: "race", mi: distMi(r.dist), note: r.name, phase: "Tune-up races" });
    db.genPlan = [...kept, ...races.filter((p) => p.d >= from && !days.has(p.d)), ...fresh.filter((p) => p.type !== "race" && p.d >= from && near(p.d) && !days.has(p.d))]
      .sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
  }
  for (const d of edits) db.runPlan[d] = clearedRun(db, d, ts);
}
export function stravaDefaults(strava: Strava, today: string) {
  const acts = strava.acts.filter(isRunAct);
  const recent = acts.filter((a) => a.date >= addDays(today, -28));
  const wk = Math.round((recent.reduce((s, a) => s + a.mi, 0) / 4) * 2) / 2;
  const lng = Math.round(Math.max(4, ...acts.filter((a) => a.date >= addDays(today, -42)).map((a) => a.mi)) * 2) / 2;
  let best: { v: number; a: Activity } | null = null;
  for (const a of acts.filter((x) => x.mi >= 2.5 && x.date >= addDays(today, -75))) {
    const v = vdotFrom(a.mi * 1609.34, a.min * 60);
    if (!best || v > best.v) best = { v, a };
  }
  return { weeklyMi: Math.max(6, wk), longMi: lng, best: best as { v: number; a: Activity } | null };
}

/* ---------- readiness: overnight HRV + resting HR vs his 28-day normal, sleep, load ---------- */
export interface Readiness { score: number | null; level: "none" | "green" | "yellow" | "red"; reasons: string[]; have: boolean }
export function readiness(health: Health, strava: Strava, today: string): Readiness {
  const rs = Object.keys(health).sort().filter((d) => health[d]?.recovery).map((d) => ({ d, ...health[d].recovery! }));
  const out: Readiness = { score: null, level: "none", reasons: [], have: rs.length > 0 };
  const recent = rs.filter((r) => r.d >= addDays(today, -2));
  const base = rs.filter((r) => r.d < today && r.d >= addDays(today, -29));
  const mean = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
  const sd = (a: number[]) => { const m = mean(a); return a.length > 2 ? Math.sqrt(mean(a.map((x) => (x - m) * (x - m)))) : null; };
  let score = 100;
  const last = recent[recent.length - 1];
  if (last) {
    const hb = base.map((r) => r.hrv!).filter(Number), rb = base.map((r) => r.rhr!).filter(Number);
    if (last.hrv && hb.length >= 5) {
      const m = mean(hb), s = sd(hb) || m * 0.1, z = (last.hrv - m) / s;
      if (z < -1) { score -= 25; out.reasons.push("HRV " + Math.round(last.hrv) + " ms, well under your normal " + Math.round(m) + " (body still stressed)"); }
      else if (z < -0.5) { score -= 12; out.reasons.push("HRV " + Math.round(last.hrv) + " ms, a bit under your normal " + Math.round(m)); }
      else out.reasons.push("HRV " + Math.round(last.hrv) + " ms, right at or above your normal " + Math.round(m) + " ✓");
    }
    if (last.rhr && rb.length >= 5) {
      const mr = mean(rb), dr = last.rhr - mr;
      if (dr >= 5) { score -= 20; out.reasons.push("Resting HR " + Math.round(last.rhr) + ", " + Math.round(dr) + " above your normal (fatigue or getting sick)"); }
      else if (dr >= 3) { score -= 10; out.reasons.push("Resting HR " + Math.round(last.rhr) + ", a little high (" + Math.round(mr) + " normal)"); }
      else out.reasons.push("Resting HR " + Math.round(last.rhr) + ", normal ✓");
    }
    if (last.sleepHrs != null) {
      const sh = last.sleepHrs;
      if (sh < 6) { score -= 20; out.reasons.push("Only " + sh.toFixed(1) + "h sleep"); }
      else if (sh < 7) { score -= 10; out.reasons.push(sh.toFixed(1) + "h sleep, a bit short"); }
      else out.reasons.push(sh.toFixed(1) + "h sleep ✓");
    }
  }
  const wk = weekMiles(strava, today, 5), cur = wk[wk.length - 1].mi, prev = wk.slice(0, 4).reduce((s, w) => s + w.mi, 0) / 4;
  if (prev > 3 && cur > prev * 1.35) { score -= 10; out.reasons.push("This week's miles (" + cur + ") are way above your usual " + prev.toFixed(1)); }
  const st = trainStreak(strava, today);
  if (st >= 6) { score -= 10; out.reasons.push(st + " training days in a row"); }
  if (!last && !out.reasons.length) return out;
  out.score = Math.max(0, Math.min(100, score));
  out.level = out.score >= 75 ? "green" : out.score >= 50 ? "yellow" : "red";
  return out;
}
export const HARD: Partial<Record<RunType, boolean>> = { tempo: true, interval: true, long: true };
export function swapToEasy(store: Store, today: string, note: string) {
  const p = planFor(store.db, today);
  if (!p) return;
  (store.db.readyApplied ||= {})[today] = { from: { type: p.type, mi: p.mi, note: p.note, steps: copySteps(p.steps) }, ts: Date.now() };
  editPlan(store, today, { type: "easy", mi: Math.min(p.mi, 3), note });
}
export function undoSwap(store: Store, today: string) {
  const a = store.db.readyApplied?.[today];
  if (!a?.from) return;
  store.db.readyApplied![today] = { undone: true, from: a.from };
  editPlan(store, today, a.from);
}

/* ---------- shoes ---------- */
const DEFAULT_SHOES: Shoe[] = [
  { id: "evo", name: "Adidas Evo SL", limit: 450, startMi: 0, added: "2026-09-01" },
  { id: "sb3", name: "ASICS Superblast 3", limit: 500, startMi: 0, added: "2026-09-01", retired: false },
];
export const shoesOf = (db: Doc): Shoe[] => db.shoes || DEFAULT_SHOES;
export const defaultShoeId = (db: Doc) => db.settings.defaultShoe || "evo";
export function editShoes(store: Store, fn: (shoes: Shoe[], db: Doc) => void) {
  store.update((db) => {
    db.shoes ||= DEFAULT_SHOES.map((s) => ({ ...s }));
    fn(db.shoes, db);
  });
}
/* New York wall-clock "YYYY-MM-DDTHH:MM", comparable with a Strava start_date_local */
export const wallNow = (now: number | Date = new Date()) => dayKey(now) + "T" + clockTime(now);
/* Makes `id` the default pair from `at` on. Runs before that keep the pair that was the default then:
 * a new default never takes over his history. */
export function setDefaultShoe(db: Doc, id: string | null, at = wallNow()) {
  const prev = defaultShoeId(db);
  if (id === db.settings.defaultShoe || (id === prev && db.settings.defaultShoe === undefined)) return;
  const hist = (db.settings.shoeHistory ||= []);
  if (!hist.length) hist.push({ id: prev, from: "" }); // everything so far stays on the old default
  hist.push({ id, from: at });
  db.settings.defaultShoe = id;
}
/* the default pair when a run started */
function defaultAt(db: Doc, when: string): string | null {
  const hist = db.settings.shoeHistory;
  if (!hist?.length) return defaultShoeId(db);
  let id = hist[0].id;
  for (const h of hist) if (h.from <= when) id = h.id;
  return id;
}
export function shoeOf(db: Doc, a: { id: number; date: string; start?: string | null }): string | null {
  const s = db.runShoe?.[a.id];
  if (s === "none") return null;
  if (s) return s;
  const when = (a.start || a.date || "").slice(0, 16);
  const id = defaultAt(db, when);
  const def = id ? shoesOf(db).find((x) => x.id === id) : undefined;
  return def && a.date >= def.added ? def.id : null;
}
export function shoeMiles(db: Doc, strava: Strava) {
  const m: Record<string, number> = {};
  shoesOf(db).forEach((s) => (m[s.id] = +s.startMi || 0));
  strava.acts.filter(isRunAct).forEach((a) => { const s = shoeOf(db, a); if (s && m[s] != null) m[s] += a.mi; });
  return m;
}

/* ---------- Strava + Apple Health matching ---------- */
/* Strava's local start ends in a misleading "Z", and Safari can't parse Health Auto Export's
 * "2026-12-28 07:00:00 -0500", so compare wall-clock digits instead of instants. */
export function wallTime(s?: string) { const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)/.exec(s || ""); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : NaN; }
export function healthWallTime(s?: string) { if (!/Z$/.test(s || "")) return wallTime(s); const at = Date.parse(s!); return isNaN(at) ? NaN : wallTime(wallNow(at)); }
export function appleMatch(health: Health, date: string, startIso?: string) {
  const t0 = wallTime(startIso);
  let best: { w: NonNullable<Health[string]["workouts"]>[number]; dt: number } | null = null;
  for (const w of health[date]?.workouts || []) {
    const tp = (w.type || "").toLowerCase();
    if (!tp.includes("run") && !tp.includes("jog")) continue;
    const dt = Math.abs(healthWallTime(w.start) - t0);
    if (!isNaN(dt) && (!best || dt < best.dt)) best = { w, dt };
  }
  return best && best.dt < 45 * 60000 ? best.w : null;
}
