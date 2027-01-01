// The generated run plan follows the weekly split: Mon Lower, Tue Push, Wed Tempo, Thu Pull, Fri Easy, Sat Long, Sun Rest.
import { afterEach, describe, expect, test, vi } from "vitest";
import { createStore } from "../src/data/store";
import { Sync } from "../src/data/sync";
import type { Doc, PlannedRun, RunProfile, Strava } from "../src/data/types";
import { applyAction, chatContext } from "../src/domain/coach";
import { addDays, dowOf } from "../src/domain/dates";
import { buildWeekText } from "../src/domain/marathon";
import { allPlan, genRunPlan, migrateRunPlanToSplit, planFor, rebuildRunPlan } from "../src/domain/run";
import { splitRunSchedule } from "../src/domain/training";

const TODAY = "2026-12-29"; // Tuesday, Push day
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const doc = (extra: Record<string, unknown> = {}): Doc => Sync.normalize(clone(extra));
const noStrava = (): Strava => ({ acts: [], fetchedAt: 1, connected: true, athlete: null });
/* his stored profile picked Tuesday as a run day */
const profile = (extra: Partial<RunProfile> = {}): RunProfile => ({
  goalRace: "Atlanta Marathon Weekend", goalSec: null, ref: { m: 5000, sec: 1800, label: "5K in 30:00", date: "2026-09-01" },
  days: [2, 3, 6], longDay: 6, qualityDay: 2, weeklyMi: 18, longMi: 10, push: false, created: "2026-12-20", ...extra,
});
function memStore(initial: Record<string, unknown>) {
  const data = new Map<string, string>([["platform.v2", JSON.stringify(doc(initial))]]);
  const store = createStore({
    storage: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) },
    fetch: (async () => { throw new Error("offline"); }) as typeof fetch,
    setTimeout: () => 0, clearTimeout: () => {},
  });
  return { store, saved: () => JSON.parse(data.get("platform.v2")!) as Doc };
}
/* what the old generator wrote for days [2, 3, 6]: the Friday easy runs sat on Tuesday */
function oldPlan(start: string): PlannedRun[] {
  const fresh = genRunPlan(doc({ runProfile: profile() }), noStrava(), start, profile());
  return fresh.map((p) => (dowOf(p.d) === 5 ? { ...p, d: addDays(p.d, -3) } : p));
}
const week = (db: Doc, monday: string) => Array.from({ length: 7 }, (_, i) => addDays(monday, i)).map((k) => planFor(db, k)?.type ?? "-");

afterEach(() => { vi.useRealTimers(); });

describe("generated run days come from the split", () => {
  test("the split's run schedule is Wed tempo, Fri easy, Sat long", () => {
    expect(splitRunSchedule(doc())).toEqual({ days: [3, 5, 6], longDay: 6, qualityDay: 3 });
  });

  test("a profile that picked Tuesday still gets runs only on Wed, Fri and Sat (races keep their date)", () => {
    const plan = genRunPlan(doc({ runProfile: profile() }), noStrava(), "2026-12-28", profile());
    expect(plan.length).toBeGreaterThan(20);
    const offSplit = plan.filter((p) => p.type !== "race" && ![3, 5, 6].includes(dowOf(p.d)));
    expect(offSplit).toEqual([]);
    expect(plan.find((p) => p.d === TODAY)).toBeUndefined();
    expect(plan.find((p) => p.d === "2026-12-30")?.type).toBe("tempo");
    expect(plan.find((p) => p.d === "2027-01-02")?.type).toBe("long");
    expect(plan.at(-1)).toMatchObject({ d: "2027-03-07", type: "race" }); // Sunday race day stays
  });

  test("rebuilding stores the split's run days on the profile", () => {
    const { store } = memStore({ runProfile: profile() });
    rebuildRunPlan(store, TODAY);
    expect(store.db.runProfile).toMatchObject({ days: [3, 5, 6], longDay: 6, qualityDay: 3 });
    expect(store.db.genPlan!.some((p) => p.d === TODAY)).toBe(false);
  });

  test("the coach can't move run days off the split, and says so", () => {
    const { store } = memStore({ runProfile: profile({ days: [3, 5, 6], qualityDay: 3 }) });
    const note = applyAction(store, TODAY, { tool: "rebuild_plan", input: { runDays: ["Tue", "Thu", "Sat"], longDay: "Sat", apply_now: true } });
    expect(note).toContain("run days stay on the weekly split");
    expect(store.db.runProfile).toMatchObject({ days: [3, 5, 6], longDay: 6, qualityDay: 3 });
    expect(store.db.genPlan!.filter((p) => p.type !== "race").every((p) => [3, 5, 6].includes(dowOf(p.d)))).toBe(true);
  });

  test("coach context describes the split's run days, not the stored picks", () => {
    const { store } = memStore({ runProfile: profile() });
    const ctx = chatContext(store, TODAY) as any;
    expect(ctx.running.planShape).toBe("Wed quality, Fri easy, Sat long");
    expect(ctx.running.coachProfile).toMatchObject({ runDays: ["Wed", "Fri", "Sat"], longDay: "Sat", workoutDay: "Wed" });
  });
});

describe("loading an existing document", () => {
  test("a stored plan with runs on Tuesday is refitted from today on; Tuesday is Push only, Wednesday is the workout", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 29, 12));
    const gen = oldPlan("2026-12-21");
    expect(gen.some((p) => p.d === TODAY)).toBe(true); // the bug: a generated run on Tuesday
    const { store, saved } = memStore({ runProfile: profile(), genPlan: gen, meta: { updated: 1000, deleted: {} } });
    expect(store.db.runProfile).toMatchObject({ days: [3, 5, 6], longDay: 6, qualityDay: 3 });
    // this is week 2 of that plan, so its workout is the 800s: the build doesn't start over at week 1
    expect(planFor(store.db, "2026-12-30")).toEqual(gen.find((p) => p.d === "2026-12-30"));
    expect(week(store.db, "2026-12-28")).toEqual(["-", "-", "interval", "-", "easy", "long", "-"]);
    expect(store.db.genPlan!.filter((p) => p.d >= TODAY && p.type !== "race").every((p) => [3, 5, 6].includes(dowOf(p.d)))).toBe(true);
    expect(store.db.meta.updated).toBeGreaterThan(1000); // syncs out as a newer copy
    expect(saved().runProfile!.days).toEqual([3, 5, 6]);
  });

  test("past generated runs stay stored as history but a past Tuesday run is not shown", () => {
    const db = doc({ runProfile: profile(), genPlan: oldPlan("2026-12-21") });
    migrateRunPlanToSplit(db, TODAY);
    expect(db.genPlan!.some((p) => p.d === "2026-12-22")).toBe(true);
    expect(planFor(db, "2026-12-22")).toBeNull();
    expect(planFor(db, "2026-12-23")?.type).toBe("tempo");
  });

  test("his own edits are kept: a run he added on a Tuesday, and a Wednesday run he removed", () => {
    const db = doc({
      runProfile: profile(), genPlan: oldPlan("2026-12-21"),
      runPlan: { "2027-01-05": { type: "easy", mi: 3, note: "my tuesday run" }, "2027-01-06": { removed: true } },
    });
    expect(migrateRunPlanToSplit(db, TODAY)).toBe(true);
    expect(planFor(db, "2027-01-05")).toMatchObject({ type: "easy", mi: 3, note: "my tuesday run", edited: true });
    expect(planFor(db, "2027-01-06")).toBeNull();
    expect(db.runPlan["2027-01-05"]).toMatchObject({ note: "my tuesday run" });
    expect(db.runPlan["2027-01-06"]).toEqual({ removed: true });
  });

  test("a plan already on the split is left exactly as it was", () => {
    const gen = genRunPlan(doc({ runProfile: profile() }), noStrava(), "2026-12-28", profile());
    const db = doc({ runProfile: profile({ days: [3, 5, 6], qualityDay: 3 }), genPlan: gen });
    const before = clone(db.genPlan);
    expect(migrateRunPlanToSplit(db, TODAY)).toBe(false);
    expect(db.genPlan).toEqual(before);
  });

  test("running the migration twice changes nothing the second time", () => {
    const db = doc({ runProfile: profile(), genPlan: oldPlan("2026-12-21") });
    expect(migrateRunPlanToSplit(db, TODAY)).toBe(true);
    const once = clone(db);
    expect(migrateRunPlanToSplit(db, TODAY)).toBe(false);
    expect(db).toEqual(once);
  });

  test("even before migration, a stored Tuesday generated run is hidden, and the full plan agrees", () => {
    const db = doc({ runProfile: profile(), genPlan: oldPlan("2026-12-28") });
    expect(db.genPlan!.some((p) => p.d === TODAY)).toBe(true);
    expect(planFor(db, TODAY)).toBeNull();
    expect(allPlan(db).some((p) => p.d === TODAY)).toBe(false);
  });

  test("the hand-built September to November history is not touched", () => {
    const db = doc({});
    expect(planFor(db, "2026-09-21")?.type).toBe("easy"); // a Monday in the old hand-built plan
    expect(DOW[dowOf("2026-09-21")]).toBe("Mon");
  });
});

describe("build-week numbering", () => {
  test("inside the Atlanta build, the week is named the way the marathon card names it", () => {
    expect(buildWeekText("2026-12-28")).toBe("Build week 1 of 10");
    expect(buildWeekText("2026-12-29")).toBe("Build week 1 of 10");
    expect(buildWeekText("2027-01-13")).toBe("Build week 3 of 10");
    expect(buildWeekText("2027-03-07")).toBe("Build week 10 of 10");
  });
  test("outside the build it is null, so the plan keeps its own count", () => {
    expect(buildWeekText("2026-12-27")).toBeNull();
    expect(buildWeekText("2027-03-08")).toBeNull();
  });
});
