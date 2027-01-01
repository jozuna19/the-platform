// Shared by the adaptive-plan tests: a hand-written run plan (Wed workout, Fri easy, Sat long) with known numbers.
import type { Store } from "../src/data/store";
import { Sync } from "../src/data/sync";
import type { Activity, Doc, PlannedRun, RunProfile, Step } from "../src/data/types";
import { addDays } from "../src/domain/dates";
import { planFor } from "../src/domain/run";
import { localStore } from "./pr3-helpers";

export const MON = "2027-01-04", TUE = "2027-01-05", WED = "2027-01-06", THU = "2027-01-07", FRI = "2027-01-08", SAT = "2027-01-09", SUN = "2027-01-10";
export const WORKOUT: Step[] = [{ k: "wu", mi: 1, z: "E" }, { k: "rep", n: 3, min: 8, z: "T", rest: "1 min jog" }, { k: "cd", mi: 1, z: "E" }];
export const profile = (extra: Partial<RunProfile> = {}): RunProfile => ({
  goalRace: "Atlanta Marathon Weekend", goalSec: null, ref: { m: 5000, sec: 1800, label: "5K in 30:00", date: "2026-09-01" },
  days: [3, 5, 6], longDay: 6, qualityDay: 3, weeklyMi: 20, longMi: 10, push: false, created: "2026-12-20", ...extra,
});
/* ten weeks of: Wed Cruise intervals 5, Fri Easy 5, Sat Long 10, then the race. 20 miles a week. */
export function plan(first = "2026-12-14", weeks = 12): PlannedRun[] {
  const out: PlannedRun[] = [];
  for (let i = 0; i < weeks; i++) {
    const m = addDays(first, i * 7);
    out.push({ d: addDays(m, 2), type: "tempo", mi: 5, note: "Cruise intervals", steps: WORKOUT.map((s) => ({ ...s })), phase: "Build" });
    out.push({ d: addDays(m, 4), type: "easy", mi: 5, note: "", phase: "Build" }, { d: addDays(m, 5), type: "long", mi: 10, note: "", phase: "Build" });
  }
  return [...out, { d: "2027-03-07", type: "race", mi: 26.2, note: "Atlanta Marathon Weekend", phase: "Race week" }];
}
let ids = 1;
export const run = (date: string, mi: number, extra: Partial<Activity> = {}): Activity =>
  ({ id: ids++, name: "Morning Run", type: "Run", date, start: date + "T07:00:00", mi, min: mi * 12, paceSec: 720, elevFt: 0, ...extra });
/* the Cruise intervals run as written: 24 minutes at threshold, the rest easy */
export const ON_PACE = { paceSec: 680, min: 57 };
/* the Sunday before the week the tests are about */
export const PREV = "2027-01-03";
/* every planned run from the plan's start through `last`, done as written */
export const done = (last: string, skip: string[] = []): Activity[] =>
  plan().filter((p) => p.d <= last && !skip.includes(p.d)).map((p) => run(p.d, p.mi, p.type === "tempo" ? ON_PACE : {})).reverse();

export function planStore(acts: Activity[] | null, extra: Partial<Doc> | Record<string, unknown> = {}): Store {
  const store = localStore({ runProfile: profile(), genPlan: plan(), ...extra });
  store.setStrava({ acts: acts || [], fetchedAt: acts ? 1 : 0, connected: acts ? true : null, athlete: null });
  return store;
}
/* what a device holds after syncing its copy with the cloud's; `base` is the copy both started from */
export const merge = (base: Doc | null, mine: Doc, theirs: Doc) => Sync.reconcile(base, mine, theirs, null).doc;
export const types = (db: Doc, from: string, n = 7) => Array.from({ length: n }, (_, i) => planFor(db, addDays(from, i))?.type ?? "-");
const HARD = ["tempo", "interval", "long", "race"];
/* dates where a hard run follows a hard run the day before */
export const stackedDays = (db: Doc, from: string, n = 14) => types(db, from, n).flatMap((t, i, all) => (i && HARD.includes(t) && HARD.includes(all[i - 1]) ? [addDays(from, i)] : []));
export const miles = (db: Doc, monday: string) => Array.from({ length: 7 }, (_, i) => planFor(db, addDays(monday, i))?.mi || 0).reduce((a, b) => a + b, 0);
