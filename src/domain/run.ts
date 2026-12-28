/* Run coach: fitness (VDOT from a real result), the generated plan, race list, Strava mirror,
 * readiness and shoes. Ported from the classic app. */
import type { Activity, Doc, Health, PlanEdit, PlannedRun, Race, RunProfile, RunType, Shoe, Step, Strava } from "../data/types";
import type { Store } from "../data/store";
import { addDays, dowOf, gapDays, mondayOf } from "./dates";
import { chosenKind, SPLIT } from "./training";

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
export const goalLabel = (mi: number) => (mi >= 26 ? "Marathon" : mi >= 13 ? "Half" : mi >= 9.9 && mi <= 10.1 ? "10 mi" : mi >= 6 ? "10K" : "5K");
export function hms(sec: number) {
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s).padStart(2, "0");
}
export function parseHms(s: string): number | null {
  const p = String(s || "").trim().split(":").map(Number);
  if (p.some(isNaN) || !p.length) return null;
  return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p.length === 2 ? p[0] * 60 + p[1] : null;
}
export const mmss = (sec: number) => Math.floor(sec / 60) + ":" + String(Math.round(sec % 60)).padStart(2, "0");
export const fmtPace = (sec?: number | null) => (!sec ? "—" : mmss(sec));
export const fmtMin = (min: number) => { const m = Math.round(min); return m >= 60 ? Math.floor(m / 60) + "h " + (m % 60) + "m" : m + " min"; };
export function fmtSec(s: number) {
  s = Math.round(s || 0);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0");
}
export function manualPace(mi: number, t: string) {
  const p = String(t).split(":").map(Number);
  if (p.some(isNaN) || !mi) return "—";
  const sec = p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p.length === 2 ? p[0] * 60 + p[1] : p[0];
  return mmss(sec / mi);
}

/* ---------- races ---------- */
export const RACES: Race[] = [
  { d: "2026-07-04", name: "Peachtree Road Race 10K", where: "Atlanta", done: true, result: "1:11" },
  { d: "2026-10-18", name: "Miche 5K", where: "Piedmont Park", dist: "5K" },
  { d: "2026-10-25", name: "PNC Atlanta 10 Miler", where: "Atlantic Station · Buckhead loop", dist: "10 mi" },
  { d: "2026-10-31", name: "Día de Muertos 5K", where: "Plaza Fiesta · Chamblee", dist: "5K" },
  { d: "2026-11-26", name: "Thanksgiving Half Marathon", where: "Center Parc Stadium", dist: "13.1 mi", goal: true },
  { d: "2027-03-07", name: "Atlanta Marathon Weekend", where: "The Home Depot Backyard", dist: "26.2 or 13.1 mi (TBD)" },
];
export const MARATHON_DAY = "2027-03-07";
export function racesAll(db: Doc): Race[] {
  const out: Record<string, Race> = {};
  RACES.forEach((r) => (out[r.name] = r));
  Object.entries(db.races || {}).forEach(([name, o]) => {
    if (!o) return;
    if (o.removed) { delete out[name]; return; }
    out[name] = { ...(out[name] || {}), ...o, name } as Race;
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
    db.races[name] = change === null ? { removed: true } : { ...(db.races[name] || {}), ...change };
  });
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

/* base plan: the generated one once he has onboarded, else the original hand-built weeks (history stays either way) */
export function basePlan(db: Doc): PlannedRun[] {
  if (!db.genPlan?.length) return RUN_PLAN;
  const start = mondayOf(db.genPlan[0].d);
  const history: PlannedRun[] = RUN_PLAN.filter((p) => p.d < start).map((p) => ({ phase: "Base", ...p }));
  return history.concat(db.genPlan);
}
export function planFor(db: Doc, k: string): PlannedRun | null {
  const base = basePlan(db).find((p) => p.d === k);
  const o = db.runPlan?.[k];
  if (!o) return base || null;
  if (o.removed) return null;
  return {
    d: k, type: o.type || base?.type || "easy", mi: o.mi != null ? +o.mi : base?.mi || 3,
    note: o.note != null ? o.note : base?.note || "", steps: o.type && o.type !== base?.type ? null : base?.steps, edited: true,
  };
}
/* Once the plan has run out, the weekly split still says which days are for running.
 * Returns that run type only when nothing else claims the day. */
export function splitRun(db: Doc, k: string): RunType | null {
  if (chosenKind(db, k) || planFor(db, k) || db.runPlan?.[k]) return null;
  const last = basePlan(db).at(-1)?.d;
  return !last || k > last ? SPLIT[dowOf(k)].run ?? null : null;
}
export function allPlan(db: Doc): PlannedRun[] {
  const dates = new Set([...basePlan(db).map((p) => p.d), ...Object.keys(db.runPlan || {}).filter((d) => db.runPlan[d])]);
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
export function editPlan(store: Store, d: string, change: PlanEdit) {
  store.update((db) => {
    db.runPlan ||= {};
    if (change === null || change.removed) { db.runPlan[d] = { removed: true }; return; }
    const cur = planFor(db, d);
    db.runPlan[d] = {
      type: change.type || cur?.type || "easy",
      mi: change.mi != null ? +change.mi : cur?.mi || 3,
      note: change.note != null ? String(change.note) : cur?.note || "",
    };
  });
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
export function runFitness(db: Doc, strava: Strava) {
  const prof = db.runProfile;
  if (!prof?.ref) return null;
  let best: { vdot: number; label: string; date: string; fromRace?: boolean } =
    { vdot: vdotFrom(prof.ref.m, prof.ref.sec), label: prof.ref.label, date: prof.ref.date || prof.created };
  const raceDays: Record<string, Race> = {};
  racesAll(db).forEach((r) => (raceDays[r.d] = r));
  strava.acts.filter(isRunAct).forEach((a) => {
    const r = raceDays[a.date];
    if (!r || a.date <= (best.date || "") || a.mi < 2.9) return;
    best = { vdot: vdotFrom(a.mi * 1609.34, a.min * 60), label: (r.name || "Race") + " · " + a.mi.toFixed(2) + " mi in " + hms(a.min * 60), date: a.date, fromRace: true };
  });
  return best;
}
export type Zones = Record<string, [number, number]>;
export function paceZones(vdot: number | null): Zones | null {
  if (!vdot) return null;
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
export function curZones(db: Doc, strava: Strava, today: string): Zones | null {
  const f = runFitness(db, strava);
  const z = f ? paceZones(f.vdot) : null;
  if (z && db.runProfile?.goalSec) {
    const g = db.runProfile.goalSec / distMi(goalRace(db, today)?.dist || "13.1 mi");
    z.G = [g - 4, g + 4];
  }
  return z;
}
export const zoneTxt = (code: string, z: Zones | null) => (z?.[code] ? mmss(z[code][0]) + "–" + mmss(z[code][1]) + "/mi" : "");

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
  if (s.k === "wu") return "Warm up " + s.mi + " mi easy (" + zoneTxt("E", z) + ")";
  if (s.k === "cd") return "Cool down " + s.mi + " mi easy";
  if (s.k === "easy") return (s.mi ? s.mi + " mi " : "") + "easy (" + zoneTxt("E", z) + ")";
  if (s.k === "strides") return s.n + " × 20s strides, quick and relaxed, walk back";
  const len = s.dist ? (s.dist % 1609 === 0 ? (s.dist / 1609.34).toFixed(0) + " mi" : s.dist === 2414 ? "1.5 mi" : s.dist === 4828 ? "3 mi" : s.dist + "m") : s.min + " min";
  return (s.n! > 1 ? s.n + " × " : "") + len + " @ " + ZONE_NAME[s.z!] + " " + zoneTxt(s.z!, z) + (s.rest && s.n! > 1 ? " · " + s.rest + " between" : "");
}
/* how to punch it into the Ultra */
export function watchTxt(p: PlannedRun, z: Zones | null, goalSec?: number | null) {
  if (!p.steps?.length) {
    if (p.type === "race") return "Outdoor Run → set a Pacer for " + p.mi + " mi" + (goalSec && p.mi >= 13 ? " at " + hms(goalSec) : "") + ". Turn on Track Detection only at a track.";
    if (p.type === "easy" || p.type === "long" || p.type === "shake") return "Outdoor Run → Custom → Work " + p.mi + " mi, Pace alert " + zoneTxt(p.type === "long" ? "L" : "E", z).replace("/mi", "") + " (range). Also add a Heart Rate Zone 2 alert if you'd rather run by feel.";
    return "";
  }
  const out = p.steps.map((s) => {
    if (s.k === "wu") return "Warmup: " + s.mi + " mi";
    if (s.k === "cd") return "Cooldown: " + s.mi + " mi";
    if (s.k === "rep") return "Work: " + (s.dist ? (s.dist / 1609.34 >= 1 ? (s.dist / 1609.34).toFixed(1) + " mi" : s.dist + " m") : s.min + " min") + ", pace alert " + zoneTxt(s.z!, z).replace("/mi", "") + (s.n! > 1 ? " · Recovery: " + (s.rest || "2 min") + " · Repeat ×" + s.n : "");
    if (s.k === "strides") return "Work: 20 s fast + Recovery 60 s · Repeat ×" + s.n;
    return "Work: " + (s.mi || "most of the run") + " mi easy";
  });
  return "Outdoor Run → ··· → Create Workout → Custom. " + out.join(" → ");
}
export function paceFor(p: PlannedRun | null, z: Zones | null) {
  if (!p) return "";
  if (!z) return RUN_TYPE[p.type]?.pace || "";
  if (p.type === "race") return "race it hard";
  if (p.type === "long") return "easy " + zoneTxt("L", z);
  if (p.type === "easy" || p.type === "shake") return "easy " + zoneTxt("E", z);
  const rep = p.steps?.find((s) => s.k === "rep");
  return rep ? ZONE_NAME[rep.z!] + " " + zoneTxt(rep.z!, z) : RUN_TYPE[p.type]?.pace || "";
}

/* ---------- generator ---------- */
const r05 = (x: number) => Math.max(2, Math.round(x * 2) / 2);
export function genRunPlan(db: Doc, strava: Strava, today: string, prof: RunProfile): PlannedRun[] {
  const goal = goalRace(db, today, prof.goalRace);
  if (!goal) return [];
  const races: Record<string, Race> = {};
  racesAll(db).forEach((r) => { if (!r.done && r.d >= today && r.d <= goal.d) races[r.d] = r; });
  const raceMi = (r: Race) => distMi(r.dist);
  const gMi = raceMi(goal), isM = gMi >= 20;
  const days = (prof.days || [3, 5, 6]).slice();
  const longDow = prof.longDay != null ? prof.longDay : 6;
  let qDow = prof.qualityDay != null ? prof.qualityDay : 3;
  if (qDow === longDow) qDow = days.find((d) => d !== longDow) ?? -1;
  const ramp = prof.push ? 1.12 : 1.08, peakLong = prof.peakLong || (isM ? 20 : gMi >= 13 ? 12 : Math.max(6, Math.round(gMi * 1.2)));
  const ws = mondayOf(today), nWeeks = Math.ceil((gapDays(today, goal.d) + ((dowOf(today) + 6) % 7) + 1) / 7);
  let vol = Math.max(8, prof.weeklyMi || 12), longMi = Math.max(4, prof.longMi || 5);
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
      ? toGoal === 1 ? Math.round(peakLong * 0.6) : toGoal === 2 ? Math.round(peakLong * 0.8) : cut ? Math.max(6, Math.round(longMi * 0.7)) : longMi
      : toGoal === 1 ? Math.min(7, longMi) : cut ? Math.max(4, longMi - 2) : longMi;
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
      if (!days.includes(dw)) continue;
      slots.push({ d: k, dow: dw, phase });
    }
    // role assignment around races
    for (const s of slots) {
      if (s.type) continue;
      const rks = Object.keys(races);
      const before = rks.some((rk) => gapDays(s.d, rk) === 1);
      const after = rks.some((rk) => gapDays(rk, s.d) === 1);
      const near = rks.some((rk) => { const g = gapDays(s.d, rk); return g >= 2 && g <= 3; });
      if (before) { s.type = "shake"; s.mi = 2; s.note = "shakeout, race tomorrow"; s.steps = [{ k: "easy", mi: 1.7, z: "E" }, { k: "strides", n: 4 }]; }
      else if (after) { s.type = "easy"; s.mi = bigRace ? 2.5 : 3; s.note = "recovery jog, very easy"; }
      else if (s.dow === longDow && !bigRace && lng) {
        s.type = "long"; s.mi = lng;
        const gpm = toGoal <= tapW + 2 && toGoal >= 2 && lng >= 9 ? (isM ? Math.min(8, Math.round(lng * 0.4)) : 2) : 0;
        if (isM && lng >= 18 && !gpm) s.note = "easy, practice race-day fueling (gel every 45 min)";
        else s.note = gpm ? "last " + gpm + " mi at goal " + goalLabel(gMi).toLowerCase() + " pace" : isM && lng >= 12 ? "easy, fuel every 45 min" : "";
        if (gpm) s.steps = [{ k: "easy", mi: lng - gpm, z: "L" }, { k: "rep", n: 1, dist: Math.round(gpm * 1609.34), z: "G" }];
      } else if (s.dow === qDow && !near && toGoal > 0) {
        const wk = wkSteps(toGoal === 1 ? "sharpen" : qCycle[qi++ % qCycle.length], lvl);
        s.type = wk.type; s.note = wk.name; s.steps = wk.steps;
      } else if (s.dow === qDow && near) { s.type = "easy"; s.note = "easy + strides, race this week"; s.steps = wkSteps("strides", 0).steps; }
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
    wkRaces.forEach((k) => { const m = raceMi(races[k]); if (m >= 9) longMi = Math.max(longMi, m - 1); });
    if (!cut && toGoal > tapW) { vol *= ramp; longMi = Math.min(peakLong, longMi + (isM ? 2 : prof.push ? 1.5 : 1)); }
  }
  return plan;
}
/* regenerate from the profile; edits to past days are kept */
export function rebuildRunPlan(store: Store, today: string) {
  const db = store.db;
  if (!db.runProfile) return 0;
  db.genPlan = genRunPlan(db, store.strava, today, db.runProfile);
  Object.keys(db.runPlan || {}).forEach((d) => { if (d >= today) db.runPlan[d] = null; });
  db.runProfile.builtAt = Date.now();
  store.save();
  return db.genPlan.length;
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
  (store.db.readyApplied ||= {})[today] = { from: { type: p.type, mi: p.mi, note: p.note }, ts: Date.now() };
  editPlan(store, today, { type: "easy", mi: Math.min(p.mi, 3), note });
}
export function undoSwap(store: Store, today: string) {
  const a = store.db.readyApplied?.[today];
  if (!a?.from) return;
  store.db.readyApplied![today] = { undone: true, from: a.from };
  editPlan(store, today, a.from);
}
/* a hard day on red recovery becomes easy, once; never rewrites a plan that may be stale */
export function autoDowngrade(store: Store, today: string) {
  if (!store.strava.fetchedAt || (store.connected() && !store.synced)) return false;
  const p = planFor(store.db, today);
  if (!p || !HARD[p.type] || planDone(store.strava, p) || store.db.readyApplied?.[today]) return false;
  if (readiness(store.health, store.strava, today).level !== "red") return false;
  swapToEasy(store, today, "auto-swapped: recovery is red today");
  return true;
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
export function shoeOf(db: Doc, a: { id: number; date: string }): string | null {
  const s = db.runShoe?.[a.id];
  if (s === "none") return null;
  if (s) return s;
  const def = shoesOf(db).find((x) => x.id === defaultShoeId(db));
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
function healthWallTime(s?: string) { if (!/Z$/.test(s || "")) return wallTime(s); const d = new Date(s!); return d.getTime() - d.getTimezoneOffset() * 60000; }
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
