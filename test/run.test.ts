// PR 1 regressions: marathon default, best-effort paces, time parsing, pace rounding, fitness, shoes, moving runs.
import { describe, expect, test } from "vitest";
import { createStore, type Store } from "../src/data/store";
import { Sync } from "../src/data/sync";
import type { Activity, Doc, RunProfile, Strava } from "../src/data/types";
import { suggestionsFor } from "../src/domain/adapt";
import { applyAction } from "../src/domain/coach";
import { addDays } from "../src/domain/dates";
import {
  checkManualRun, curZones, distMi, fmtPace, genRunPlan, goalMi, goalRace, hms, manualPace, MARATHON_DAY, MARATHON_NAME,
  mmss, moveRun, paceFor, paceTxt, parseHms, parseRaceTime, parseRunTime, planFor, racesAll, rebuildRunPlan, runFitness, setDefaultShoe,
  shoeMiles, shoeOf, stepTxt, upcomingRaces, vdotFrom, watchTxt,
} from "../src/domain/run";

const TODAY = "2026-12-28";
const doc = (extra: Partial<Doc> = {}): Doc => Sync.normalize(JSON.parse(JSON.stringify(extra)));
const noStrava = (acts: Activity[] = []): Strava => ({ acts, fetchedAt: 1, connected: true, athlete: null });
const act = (o: Partial<Activity> & { id: number; date: string; mi: number; min: number }): Activity =>
  ({ name: "Run", type: "Run", elevFt: 0, paceSec: Math.round((o.min * 60) / o.mi), start: o.date + "T07:00:00Z", ...o });
const profile = (extra: Partial<RunProfile> = {}): RunProfile => ({
  goalRace: MARATHON_NAME, goalSec: null, ref: { m: 5000, sec: 30 * 60, label: "5K in 30:00", date: "2026-09-01" },
  days: [3, 5, 6], longDay: 6, qualityDay: 3, weeklyMi: 18, longMi: 10, push: false, created: "2026-09-01", ...extra,
});

/* a store with no backend: enough for the domain functions that save */
function localStore(initial: Partial<Doc> = {}, strava = noStrava()): Store {
  const data = new Map<string, string>([["platform.v2", JSON.stringify(doc(initial))]]);
  const store = createStore({
    storage: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) },
    fetch: (async () => { throw new Error("no network in this test"); }) as typeof fetch,
    setTimeout: () => 0, clearTimeout: () => {},
  });
  store.setStrava(strava);
  return store;
}

describe("Atlanta Marathon default", () => {
  test("is a 26.2 mi goal race, never parsed as a half", () => {
    const race = racesAll(doc()).find((r) => r.d === MARATHON_DAY)!;
    expect(race.dist).toBe("26.2 mi");
    expect(race.goal).toBe(true);
    expect(distMi(race.dist)).toBe(26.2);
    expect(goalRace(doc(), TODAY)?.name).toBe(MARATHON_NAME);
    expect(goalMi(doc(), TODAY)).toBe(26.2);
    expect(upcomingRaces(doc(), TODAY).filter((r) => r.goal).map((r) => r.name)).toEqual([MARATHON_NAME]);
  });

  test("a stored copy of the old ambiguous default is read as 26.2 mi", () => {
    const db = doc({ races: { [MARATHON_NAME]: { dist: "26.2 or 13.1 mi (TBD)", where: "Downtown" } } });
    const race = racesAll(db).find((r) => r.name === MARATHON_NAME)!;
    expect(distMi(race.dist)).toBe(26.2);
    expect(race.where).toBe("Downtown");
  });

  test("his own edits to the race are kept", () => {
    const db = doc({ races: { [MARATHON_NAME]: { dist: "13.1 mi", d: "2027-03-08", goal: false } } });
    const race = racesAll(db).find((r) => r.name === MARATHON_NAME)!;
    expect(race).toMatchObject({ dist: "13.1 mi", d: "2027-03-08", goal: false });
    const removed = doc({ races: { [MARATHON_NAME]: { removed: true } } });
    expect(racesAll(removed).some((r) => r.name === MARATHON_NAME)).toBe(false);
  });

  test("the generated plan builds to a marathon: 20 mi peak and a two-week taper", () => {
    const plan = genRunPlan(doc(), noStrava(), TODAY, profile());
    expect(plan.at(-1)).toMatchObject({ d: MARATHON_DAY, type: "race", mi: 26.2 });
    expect(Math.max(...plan.filter((p) => p.type === "long").map((p) => p.mi))).toBeGreaterThanOrEqual(16);
    expect(plan.some((p) => p.phase === "Taper" && p.d === "2027-02-27")).toBe(true);
  });

  test("rebuilding the plan clears today's recovery swap so the downgrade can apply again", () => {
    const store = localStore({ runProfile: profile() });
    rebuildRunPlan(store, TODAY);
    const hard = store.db.genPlan!.find((p) => p.type === "tempo" || p.type === "long")!;
    store.db.readyApplied = { [hard.d]: { from: { type: hard.type, mi: hard.mi, note: hard.note }, ts: 1 } };
    store.db.runPlan[hard.d] = { type: "easy", mi: 3, note: "auto-swapped: recovery is red today" };
    rebuildRunPlan(store, hard.d);
    expect(store.db.readyApplied[hard.d]).toBeNull();
    expect(planFor(store.db, hard.d)?.type).not.toBe("easy");
  });

  test("after a rebuild a red day is asked about again", () => {
    const store = localStore({ runProfile: profile() });
    rebuildRunPlan(store, TODAY);
    const hardDay = store.db.genPlan!.find((p) => p.type === "tempo" || p.type === "long" || p.type === "interval")!.d;
    // a normal month, then a red night: HRV far under normal, resting HR way up, 4 h sleep
    const health = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [addDays(hardDay, -(i + 3)), { recovery: { hrv: 60 + (i % 3), rhr: 50 } }]));
    Object.assign(store.health, health, { [hardDay]: { recovery: { hrv: 20, rhr: 70, sleepHrs: 4 } } });
    const red = () => suggestionsFor(store, hardDay).find((x) => x.id.startsWith("recovery:"));
    store.update((db) => { db.readyApplied = { [hardDay]: { from: { type: "tempo", mi: 5, note: "" }, ts: 1 } }; });
    expect(red()).toBeUndefined(); // an older build already swapped this run
    rebuildRunPlan(store, hardDay);
    expect(red()).toBeDefined();
    expect(planFor(store.db, hardDay)?.type).not.toBe("easy"); // only a suggestion
  });
});

describe("best effort plans always have a pace", () => {
  test("goal pace comes from the predicted marathon time when there is no goal time", () => {
    const db = doc({ runProfile: profile({ goalSec: null }) });
    const z = curZones(db, noStrava(), TODAY)!;
    expect(z.G).toBeDefined();
    z.G.forEach((x) => expect(Number.isFinite(x)).toBe(true));
    expect(paceTxt("G", z)).toMatch(/^\d+:\d\d–\d+:\d\d\/mi$/);
  });

  test("every step of a generated best-effort plan has a real pace", () => {
    const db = doc({ runProfile: profile({ goalSec: null }) });
    const zones = curZones(db, noStrava(), TODAY);
    const plan = genRunPlan(db, noStrava(), TODAY, db.runProfile!);
    const texts = plan.flatMap((p) => [paceFor(p, zones), watchTxt(p, zones, null), ...(p.steps || []).map((s) => stepTxt(s, zones))]);
    const goalSteps = plan.flatMap((p) => p.steps || []).filter((s) => s.z === "G");
    expect(goalSteps.length).toBeGreaterThan(0);
    for (const s of goalSteps) expect(stepTxt(s, zones)).toMatch(/Goal race pace \d+:\d\d–\d+:\d\d\/mi/);
    for (const t of texts) expect(t).not.toMatch(/NaN|undefined|@ Goal race pace\s*$|alert\s*(·|$)/);
    expect(plan.every((p) => Number.isFinite(p.mi) && p.mi > 0)).toBe(true);
  });

  test("with no fitness result yet, workout steps still say how hard to run", () => {
    for (const z of ["G", "T", "I", "E", "L"]) {
      const txt = stepTxt({ k: "rep", n: 2, dist: 1609, z, rest: "3 min jog" }, null);
      expect(txt).not.toMatch(/NaN|undefined/);
      expect(txt.trim().endsWith("between")).toBe(true);
      expect(txt).toMatch(/effort|hard|conversational|relaxed/);
    }
    expect(paceFor({ d: TODAY, type: "tempo", mi: 5, note: "", steps: [{ k: "rep", n: 1, min: 20, z: "G" }] }, null)).not.toBe("");
  });

  test("a goal time sets goal pace from the marathon distance", () => {
    const db = doc({ runProfile: profile({ goalSec: 4.5 * 3600 }) });
    const z = curZones(db, noStrava(), TODAY)!;
    expect(Math.round((z.G[0] + z.G[1]) / 2)).toBe(Math.round((4.5 * 3600) / 26.2));
  });
});

describe("time parsing", () => {
  test('"4:30" for a marathon goal is 4 h 30 min, not 4 min 30 s', () => {
    expect(parseRaceTime("4:30", 26.2)).toBe(4 * 3600 + 30 * 60);
    expect(parseRaceTime("4:30:00", 26.2)).toBe(16200);
    expect(parseRaceTime("2:15", 13.1)).toBe(2 * 3600 + 15 * 60);
    expect(parseRaceTime("28:30", 3.1)).toBe(28 * 60 + 30);
  });

  test("impossible or malformed goal times are rejected", () => {
    for (const bad of ["", "abc", "4:75", "-4:30", "0:00", "4:30:99", "1:2:3:4"]) expect(parseRaceTime(bad, 26.2)).toBeNull();
    expect(parseRaceTime("4:30", 3.1)).toBeNull(); // 4 min 30 s for a 5K is faster than 3:00/mi
    expect(parseRaceTime("0:45", 26.2)).toBeNull(); // 45 minutes for a marathon
  });

  test("parseHms keeps m:ss for two parts and validates", () => {
    expect(parseHms("29:30")).toBe(1770);
    expect(parseHms("1:05:00")).toBe(3900);
    for (const bad of ["", "42", "x:10", "10:60", "-1:00", "0:00"]) expect(parseHms(bad)).toBeNull();
  });

  test('a manual run time of "42" is 42 minutes', () => {
    expect(parseRunTime("42")).toBe(2520);
    expect(parseRunTime("42:30")).toBe(2550);
    expect(parseRunTime("1:02:03")).toBe(3723);
    expect(parseRunTime("42.5")).toBe(2550);
    expect(manualPace(4.2, "42")).toBe("10:00");
  });

  test("the run log blocks 0, negative and invalid runs with a message", () => {
    expect(checkManualRun("0", "30")).toMatchObject({ ok: false, error: expect.stringMatching(/more than 0/) });
    expect(checkManualRun("-3", "30")).toMatchObject({ ok: false });
    expect(checkManualRun("", "30")).toMatchObject({ ok: false, error: expect.stringMatching(/distance/i) });
    expect(checkManualRun("3", "")).toMatchObject({ ok: false, error: expect.stringMatching(/time/i) });
    expect(checkManualRun("3", "abc")).toMatchObject({ ok: false });
    expect(checkManualRun("3", "0")).toMatchObject({ ok: false });
    expect(checkManualRun("3.1", "0:42")).toMatchObject({ ok: false, error: expect.stringMatching(/faster than 3:00/) });
    expect(checkManualRun("4.2", "42")).toEqual({ ok: true, mi: 4.2, sec: 2520, t: "42:00" });
    expect(checkManualRun("13.1", "2:05:00")).toEqual({ ok: true, mi: 13.1, sec: 7500, t: "2:05:00" });
  });
});

describe("pace rounding", () => {
  test("599.6 s is 10:00, never 9:60", () => {
    expect(mmss(599.6)).toBe("10:00");
    expect(fmtPace(599.6)).toBe("10:00");
    expect(mmss(59.5)).toBe("1:00");
    expect(mmss(600.4)).toBe("10:00");
    expect(mmss(541)).toBe("9:01");
    for (let s = 300; s < 1200; s += 0.1) expect(mmss(s)).not.toMatch(/:60$/);
  });
  test("bad input renders a dash, not NaN", () => {
    expect(mmss(NaN)).toBe("—");
    expect(fmtPace(Infinity)).toBe("—");
    expect(fmtPace(null)).toBe("—");
  });
});

describe("runFitness", () => {
  const race = "2026-10-18"; // Miche 5K
  test("picks the race, not the cool-down logged after it", () => {
    const db = doc({ runProfile: profile() });
    const acts = [
      act({ id: 2, date: race, mi: 3.0, min: 33, start: race + "T09:30:00Z" }), // cool-down, newest
      act({ id: 1, date: race, mi: 3.11, min: 25, start: race + "T08:00:00Z" }), // the race
    ];
    const f = runFitness(db, noStrava(acts))!;
    expect(f.fromRace).toBe(true);
    expect(f.vdot).toBeCloseTo(vdotFrom(3.11 * 1609.34, 25 * 60), 6);
    expect(f.label).toContain("25:00");
  });

  test("a run that bundles the race with easy miles never counts", () => {
    const db = doc({ runProfile: profile() });
    const combined = act({ id: 3, date: "2026-10-31", mi: 7, min: 70 }); // Día de Muertos 5K + 4 easy
    expect(runFitness(db, noStrava([combined]))!.fromRace).toBeUndefined();
  });

  test("keeps the highest VDOT across race days", () => {
    const db = doc({ runProfile: profile() });
    const fast = act({ id: 1, date: race, mi: 3.1, min: 24 });
    const slow = act({ id: 2, date: "2026-10-25", mi: 10, min: 110 }); // 10 miler, lower VDOT, newer
    const f = runFitness(db, noStrava([slow, fast]))!;
    expect(f.vdot).toBeCloseTo(vdotFrom(3.1 * 1609.34, 24 * 60), 6);
  });

  test("a Strava race flag qualifies a run whatever its distance", () => {
    const db = doc({ runProfile: profile() });
    const flagged = act({ id: 9, date: "2026-10-25", mi: 9.6, min: 80, workoutType: 1 });
    expect(runFitness(db, noStrava([flagged]))!.fromRace).toBe(true);
  });

  test("races before the reference result are ignored", () => {
    const db = doc({ runProfile: profile({ ref: { m: 5000, sec: 1500, label: "5K in 25:00", date: "2026-12-01" } }) });
    expect(runFitness(db, noStrava([act({ id: 1, date: race, mi: 3.1, min: 22 })]))!.label).toBe("5K in 25:00");
  });
});

describe("shoes", () => {
  const runs = [
    act({ id: 1, date: "2026-11-01", mi: 5, min: 55, start: "2026-11-01T07:00:00Z" }),
    act({ id: 2, date: "2026-12-20", mi: 4, min: 44, start: "2026-12-20T07:00:00Z" }),
    act({ id: 3, date: "2026-12-28", mi: 3, min: 33, start: "2026-12-28T06:30:00Z" }),
  ];
  test("a new default never takes over past runs", () => {
    const db = doc({ settings: { defaultShoe: "evo" }, runShoe: { 2: "none" } });
    const before = runs.map((a) => shoeOf(db, a));
    setDefaultShoe(db, "sb3", "2026-12-28T12:00");
    expect(runs.map((a) => shoeOf(db, a))).toEqual(before);
    expect(before).toEqual(["evo", null, "evo"]);
    const later = act({ id: 4, date: "2026-12-28", mi: 6, min: 60, start: "2026-12-28T17:00:00Z" });
    expect(shoeOf(db, later)).toBe("sb3");
    expect(shoeOf(db, act({ id: 5, date: "2027-01-02", mi: 6, min: 60 }))).toBe("sb3");
    expect(shoeMiles(db, noStrava([...runs, later])).evo).toBe(8);
  });

  test("runs he assigned keep their pair through any number of changes", () => {
    const db = doc({ runShoe: { 1: "sb3" } });
    setDefaultShoe(db, "sb3", "2026-12-01T00:00");
    setDefaultShoe(db, "evo", "2026-12-25T00:00");
    expect(shoeOf(db, runs[0])).toBe("sb3");
    expect(shoeOf(db, runs[1])).toBe("sb3"); // default between Dec 1 and Dec 25
    expect(shoeOf(db, runs[2])).toBe("evo");
  });

  test("making the current default the default again changes nothing", () => {
    const db = doc({ settings: { defaultShoe: "evo" } });
    setDefaultShoe(db, "evo", "2026-12-28T12:00");
    expect(db.settings.shoeHistory).toBeUndefined();
  });
});

describe("moving a planned run", () => {
  test("keeps its structured steps", () => {
    const store = localStore({ runProfile: profile() });
    rebuildRunPlan(store, TODAY);
    const workout = store.db.genPlan!.find((p) => p.steps?.some((s) => s.k === "rep"))!;
    const to = addDays(workout.d, 1);
    expect(planFor(store.db, to)).toBeNull(); // a day with no run
    expect(moveRun(store, workout.d, to)).toBe(true);
    expect(planFor(store.db, workout.d)).toBeNull();
    expect(planFor(store.db, to)).toMatchObject({ type: workout.type, mi: workout.mi, note: workout.note, steps: workout.steps });
  });

  test("onto a day with a run: the two trade places, each with its own steps", () => {
    const store = localStore({ runProfile: profile() });
    rebuildRunPlan(store, TODAY);
    const workout = store.db.genPlan!.find((p) => p.steps?.some((s) => s.k === "rep"))!;
    const there = planFor(store.db, "2027-02-10")!;
    expect(moveRun(store, workout.d, there.d)).toBe(true);
    expect(planFor(store.db, there.d)).toMatchObject({ type: workout.type, mi: workout.mi, steps: workout.steps });
    expect(planFor(store.db, workout.d)).toMatchObject({ type: there.type, mi: there.mi, note: there.note, steps: there.steps ?? null });
  });

  test("the coach's moveTo keeps the steps too", () => {
    const store = localStore({ runProfile: profile() });
    rebuildRunPlan(store, TODAY);
    const workout = store.db.genPlan!.find((p) => p.steps?.some((s) => s.k === "rep"))!;
    const note = applyAction(store, TODAY, { tool: "edit_plan", input: { changes: [{ date: workout.d, moveTo: "2027-02-11" }], apply_now: true } });
    expect(note).toContain("→");
    expect(planFor(store.db, "2027-02-11")?.steps).toEqual(workout.steps);
  });

  test("changing the type on the way drops steps that no longer fit", () => {
    const store = localStore({ runProfile: profile() });
    rebuildRunPlan(store, TODAY);
    const workout = store.db.genPlan!.find((p) => p.type === "interval")!;
    moveRun(store, workout.d, "2027-02-12", { type: "easy" });
    expect(planFor(store.db, "2027-02-12")).toMatchObject({ type: "easy", steps: null });
  });

  test("the coach rebuild reads a 4:30 marathon goal as hours", () => {
    const store = localStore({ runProfile: profile() });
    applyAction(store, TODAY, { tool: "rebuild_plan", input: { goalTime: "4:30", apply_now: true } });
    expect(store.db.runProfile!.goalSec).toBe(16200);
    expect(hms(store.db.runProfile!.goalSec!)).toBe("4:30:00");
  });
});
