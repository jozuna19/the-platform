// QA on release 63, the run plan: rebuilding goes on from where he is and keeps what is behind him, the plan follows the
// race calendar, the taper comes down from what he reached, and a second quality day keeps its runs.
import { describe, expect, test } from "vitest";
import type { Store } from "../src/data/store";
import type { Change, Doc, Strava } from "../src/data/types";
import { applyChanges, planChanges, undoChanges } from "../src/domain/changes";
import { coachKey, runAction } from "../src/domain/coach";
import { addDays, dowOf } from "../src/domain/dates";
import {
  allPlan, currentLoad, editPlan, editRace, genRunPlan, migrateRunPlanToSplit, planFor, racesAll, rebuildRunPlan, resultDate, runFitness, swapToEasy, undoSwap,
} from "../src/domain/run";
import { doc, localStore } from "./pr3-helpers";
import { FRI, merge, MON, planStore, profile, run, SAT, TUE, WED, WORKOUT } from "./plan-helpers";

const RACE = "Atlanta Marathon Weekend", RACE_DAY = "2027-03-07", BUILT = "2026-12-28", LATER = "2027-01-25";
const none = (): Strava => ({ acts: [], fetchedAt: 0, connected: null, athlete: null });
/* a marathon plan built on `day` from these numbers */
function built(day = BUILT, extra: Parameters<typeof profile>[0] = {}): Store {
  const store = localStore({ runProfile: profile({ created: day, ...extra }) });
  rebuildRunPlan(store, day);
  return store;
}
const apply = (s: Store, today: string, ...changes: Change[]) => {
  const r = applyChanges(s, today, changes, "Change");
  if (!r.ok) throw new Error(r.error);
  return r;
};
const longs = (db: Doc, from: string) => allPlan(db).filter((p) => p.d >= from && p.type === "long").map((p) => p.mi);
const races = (db: Doc) => allPlan(db).filter((p) => p.type === "race" && p.d >= BUILT).map((p) => [p.d, p.mi]);

describe("rebuilding starts from where he is now", () => {
  test("a new goal time in week five keeps the build: 16, 18, 20, then the taper", () => {
    const store = built();
    expect(longs(store.db, LATER)).toEqual([16, 18, 20, 16, 12]);
    apply(store, LATER, { op: "rebuild", input: { goalTime: "4:30:00" } });
    expect(longs(store.db, LATER)).toEqual([16, 18, 20, 16, 12]);
    expect(store.db.runProfile!.goalSec).toBe(16200);
  });
  test("Strava's miles win over the saved ones, and the first long run is no big jump from them", () => {
    const store = built(), acts = [1, 2, 3, 4].flatMap((w) => [run(addDays(LATER, -7 * w + 2), 6), run(addDays(LATER, -7 * w + 5), 9)]);
    store.setStrava({ acts, fetchedAt: 1, connected: true, athlete: null });
    expect(currentLoad(store.db, store.strava, LATER)).toEqual({ weeklyMi: 15, longMi: 9, from: "strava" });
    apply(store, LATER, { op: "rebuild", input: { goalTime: "4:30:00" } });
    expect(store.db.runProfile).toMatchObject({ weeklyMi: 15, longMi: 9 });
    expect(longs(store.db, LATER)[0]).toBe(11); // the plan said 16
  });
  test("Strava that answers with no recent runs isn't read as having done the plan", () => {
    const store = built();
    store.setStrava({ acts: [], fetchedAt: 1, connected: true, athlete: null });
    expect(currentLoad(store.db, store.strava, LATER)).toMatchObject({ weeklyMi: 20, longMi: 10, from: "profile" });
  });
  test("numbers he gives are used as they are", () => {
    const store = built();
    apply(store, LATER, { op: "rebuild", input: { longMi: 8, weeklyMi: 18 } });
    expect(store.db.runProfile).toMatchObject({ weeklyMi: 18, longMi: 8 });
    expect(longs(store.db, LATER)[0]).toBe(8);
  });
  test("a first build is what it was", () => {
    const store = localStore({ runProfile: profile() });
    rebuildRunPlan(store, BUILT, {});
    expect(store.db.genPlan).toEqual(genRunPlan(store.db, none(), BUILT, profile()));
  });
});

describe("rebuilding keeps what is behind him", () => {
  test("past planned runs stay, with their workouts; only coming ones are built again", () => {
    const store = built(), day = "2027-01-11", past = allPlan(store.db).filter((p) => p.d >= BUILT && p.d < day);
    expect(past).toHaveLength(6);
    apply(store, day, { op: "rebuild", input: { weeklyMi: 24 } });
    expect(allPlan(store.db).filter((p) => p.d >= BUILT && p.d < day)).toEqual(past);
    for (const p of past) expect(planFor(store.db, p.d)).toEqual(p);
    const dates = store.db.genPlan!.map((p) => p.d);
    expect(dates).toEqual([...new Set(dates)].sort());
    const again = JSON.stringify(store.db.genPlan);
    rebuildRunPlan(store, day, { weeklyMi: true });
    expect(JSON.stringify(store.db.genPlan)).toBe(again);
  });
  test("so does today's run once it is done, edited or not", () => {
    for (const edit of [false, true]) {
      const store = built();
      if (edit) editPlan(store, WED, { type: "easy", mi: 4, note: "mine" });
      const was = planFor(store.db, WED)!;
      store.setStrava({ acts: [run(WED, was.mi)], fetchedAt: 1, connected: true, athlete: null });
      rebuildRunPlan(store, WED);
      expect(planFor(store.db, WED)).toEqual(was);
      expect(store.db.genPlan!.filter((p) => p.d === WED)).toHaveLength(1);
    }
  });
  test("the count is of the runs that were built, and a plan with no race ahead is still refused", () => {
    const store = built(), n = rebuildRunPlan(store, LATER);
    expect(n).toBe(store.db.genPlan!.filter((p) => p.d >= LATER).length);
    expect(planChanges(store.db, none(), "2027-04-01", [{ op: "rebuild", input: {} }])).toMatchObject({ ok: false, error: expect.stringContaining("no race ahead") });
  });
  test("Undo brings the old plan back", () => {
    const store = built(), was = JSON.stringify(store.db.genPlan);
    const { undo } = apply(store, LATER, { op: "rebuild", input: { goalTime: "4:30:00" } });
    expect(undoChanges(store, undo)).toEqual({ ok: true });
    expect(JSON.stringify(store.db.genPlan)).toBe(was);
  });
});

describe("an old result stays an old result", () => {
  const ref = { m: 5000, sec: 1800, label: "5K in 30:00", dist: "5K", manual: true, date: "2026-09-10" };
  test("the same distance and time keep their day; anything else is today's", () => {
    const p = profile({ ref });
    expect(resultDate(p, "5K", 1800, "2027-01-01")).toBe("2026-09-10");
    expect(resultDate(p, "5K", 1750, "2027-01-01")).toBe("2027-01-01");
    expect(resultDate(p, "10K", 1800, "2027-01-01")).toBe("2027-01-01");
    expect(resultDate(profile({ ref: { ...ref, date: undefined } }), "5K", 1800, "2027-01-01")).toBe("2026-12-20"); // when the plan was made
    expect(resultDate(null, "5K", 1800, "2027-01-01")).toBe("2027-01-01");
  });
  test("a better race since then still sets the paces after the Coach sends the old result again", () => {
    const store = built("2026-12-28", { ref });
    store.setStrava({ acts: [run("2026-11-26", 13.1, { min: 120, paceSec: 550, workoutType: 1 })], fetchedAt: 1, connected: true, athlete: null });
    expect(runFitness(store.db, store.strava)!.fromRace).toBe(true);
    apply(store, "2027-01-01", { op: "rebuild", input: { resultDist: "5K", resultTime: "30:00" } });
    expect(store.db.runProfile!.ref!.date).toBe("2026-09-10");
    expect(runFitness(store.db, store.strava)!.fromRace).toBe(true);
  });
});

describe("the taper comes down from the longest run reached", () => {
  test.each([["2027-01-01", 5], ["2027-01-25", 5], ["2026-12-28", 10], ["2026-12-28", 4]])("built %s from a %s mile long run", (day, longMi) => {
    const all = genRunPlan(doc({ runProfile: profile({ longMi }) }), none(), day, profile({ longMi })).filter((p) => p.type === "long").map((p) => p.mi);
    const peak = Math.max(...all.slice(0, -2)), [two, one] = all.slice(-2);
    expect(two).toBe(Math.round(peak * 0.8));
    expect(one).toBe(Math.round(peak * 0.6));
  });
  test("a shorter goal race too", () => {
    const db = doc({ runProfile: profile({ goalRace: "City Half", longMi: 4 }), races: { "City Half": { d: "2027-01-24", dist: "13.1 mi" } } });
    const all = genRunPlan(db, none(), MON, db.runProfile!).filter((p) => p.type === "long").map((p) => p.mi);
    expect(Math.max(...all.slice(-1))).toBeLessThanOrEqual(Math.max(...all.slice(0, -1)));
  });
});

describe("the plan follows the race calendar", () => {
  const move = (d: string): Change => ({ op: "race", name: RACE, change: { d } });
  test("the goal race a week later: the plan's race is on the new day only, and the build goes on", () => {
    const store = built();
    const { undo } = apply(store, LATER, move("2027-03-14"));
    expect(races(store.db)).toEqual([["2027-03-14", 26.2]]);
    expect(planFor(store.db, RACE_DAY)?.type).not.toBe("race");
    expect(longs(store.db, LATER)).toEqual(expect.arrayContaining([16, 18, 20]));
    expect(longs(store.db, LATER).slice(-2)).toEqual([16, 12]);
    expect(allPlan(store.db).filter((p) => p.d >= BUILT && p.d < LATER).length).toBeGreaterThan(8);
    expect(undoChanges(store, undo)).toEqual({ ok: true });
    expect(races(store.db)).toEqual([[RACE_DAY, 26.2]]);
  });
  test("and earlier: nothing generated is left after it", () => {
    const store = built();
    apply(store, LATER, move("2027-02-28"));
    expect(races(store.db)).toEqual([["2027-02-28", 26.2]]);
    expect(store.db.genPlan!.at(-1)!.d).toBe("2027-02-28");
  });
  test("another distance: the race, the long runs and the goal time follow", () => {
    const store = built(BUILT, { goalSec: 16200 });
    apply(store, LATER, { op: "race", name: RACE, change: { dist: "13.1 mi" } });
    expect(races(store.db)).toEqual([[RACE_DAY, 13.1]]);
    expect(Math.max(...longs(store.db, LATER))).toBeLessThanOrEqual(12);
    expect(store.db.runProfile!.goalSec).toBeNull(); // 4:30 was for the marathon
  });
  test("removed with nothing else ahead: the race goes, his other runs stay", () => {
    const store = built(), runs = allPlan(store.db).filter((p) => p.type !== "race" && p.d >= LATER);
    apply(store, LATER, { op: "race", name: RACE, change: null });
    expect(races(store.db)).toEqual([]);
    expect(allPlan(store.db).filter((p) => p.d >= LATER)).toEqual(runs);
  });
  test("a tune-up race: added, moved, made longer and removed, and only the weeks around it change", () => {
    const store = built(), before = new Map(allPlan(store.db).map((p) => [p.d, p])), T = "Winter 10K", D1 = "2027-02-06", D2 = "2027-02-13";
    const race = (change: any): Change => ({ op: "race", name: T, change });
    apply(store, MON, race({ d: D1, dist: "10K" }));
    expect(races(store.db)).toEqual([[D1, 6.2], [RACE_DAY, 26.2]]);
    expect(planFor(store.db, "2027-02-05")).toMatchObject({ type: "shake" });
    for (const p of allPlan(store.db)) if (p.d < "2027-02-01" || p.d > "2027-02-07") expect(p).toEqual(before.get(p.d));
    apply(store, MON, race({ d: D2 }));
    expect(races(store.db)).toEqual([[D2, 6.2], [RACE_DAY, 26.2]]);
    expect(planFor(store.db, D1)?.type).toBe("long");
    apply(store, MON, race({ dist: "10 mi" }));
    expect(races(store.db)[0]).toEqual([D2, 10]);
    apply(store, MON, race(null));
    expect(races(store.db)).toEqual([[RACE_DAY, 26.2]]);
    expect(planFor(store.db, D2)?.type).toBe("long");
  });
  test("runs he edited stay, except on the new race day", () => {
    const store = built();
    editPlan(store, "2027-02-03", { type: "easy", mi: 7, note: "with a friend" });
    editPlan(store, "2027-03-14", { type: "easy", mi: 3 });
    apply(store, LATER, move("2027-03-14"));
    expect(planFor(store.db, "2027-02-03")).toMatchObject({ mi: 7, note: "with a friend" });
    expect(planFor(store.db, "2027-03-14")?.type).toBe("race");
  });
  test("marking it run, or changing only where it is, leaves the plan alone", () => {
    for (const change of [{ done: true, result: "4:28:00" }, { where: "Downtown" }]) {
      const store = built(), was = JSON.stringify(store.db.genPlan);
      apply(store, RACE_DAY, { op: "race", name: RACE, change });
      expect(JSON.stringify(store.db.genPlan)).toBe(was);
    }
  });
});

describe("the race calendar changes after the plan has run out", () => {
  const AFTER = "2027-03-08", NEW_DAY = "2027-03-14", move: Change = { op: "race", name: RACE, change: { d: NEW_DAY } };
  const before = (s: Store, d: string) => s.db.genPlan!.filter((p) => p.d < d);
  test("the marathon put off on March 8 is on March 14 in the plan, and no longer on March 7", () => {
    const store = built(BUILT, { goalSec: 16200 }), past = before(store, RACE_DAY);
    expect(store.db.genPlan!.at(-1)!.d).toBe(RACE_DAY);
    const { undo } = apply(store, AFTER, move);
    expect(planFor(store.db, NEW_DAY)).toMatchObject({ type: "race", mi: 26.2, note: RACE });
    expect(races(store.db)).toEqual([[NEW_DAY, 26.2]]);
    expect(before(store, AFTER)).toEqual(past); // the runs behind him
    expect(planFor(store.db, "2027-03-13")?.type).toBe("shake");
    expect(store.db.runProfile).toMatchObject({ goalSec: 16200 });
    expect(store.db.runProfile!.longMi).toBeLessThan(26); // the marathon he didn't run isn't his longest run
    expect(undoChanges(store, undo)).toEqual({ ok: true });
    expect(races(store.db)).toEqual([[RACE_DAY, 26.2]]);
  });
  test("put off by weeks, the time until then is planned", () => {
    const store = built();
    apply(store, AFTER, { op: "race", name: RACE, change: { d: "2027-04-11" } });
    expect(races(store.db)).toEqual([["2027-04-11", 26.2]]);
    expect(longs(store.db, AFTER).length).toBeGreaterThanOrEqual(3);
  });
  test("a race day he did run stays", () => {
    for (const log of ["strava", "manual"]) {
      const store = built();
      if (log === "strava") store.setStrava({ acts: [run(RACE_DAY, 26.3)], fetchedAt: 1, connected: true, athlete: null });
      else store.update((db) => { db.runs.push({ d: RACE_DAY, mi: 26.2, t: "4:28:00", ts: 1 }); });
      const past = before(store, AFTER);
      apply(store, AFTER, { op: "race", name: RACE, change: { d: "2027-05-02" } });
      expect(before(store, AFTER)).toEqual(past);
      expect(races(store.db)).toEqual([[RACE_DAY, 26.2], ["2027-05-02", 26.2]]);
    }
  });
  test("a new race builds a plan to it, and a marathon goal time doesn't carry over to a 10K", () => {
    const store = built(BUILT, { goalSec: 16200 }), past = before(store, AFTER);
    apply(store, AFTER, { op: "race", name: "Spring 10K", change: { d: "2027-04-10", dist: "10K" } });
    expect(races(store.db)).toEqual([[RACE_DAY, 26.2], ["2027-04-10", 6.2]]);
    expect(before(store, AFTER)).toEqual(past);
    expect(store.db.runProfile!.goalSec).toBeNull();
  });
  test("his own runs ahead stay, except on the new race day", () => {
    const store = built();
    editPlan(store, "2027-03-10", { type: "easy", mi: 2, note: "mine" });
    editPlan(store, NEW_DAY, { type: "easy", mi: 3 });
    apply(store, AFTER, move);
    expect(planFor(store.db, "2027-03-10")).toMatchObject({ mi: 2, note: "mine" });
    expect(planFor(store.db, NEW_DAY)?.type).toBe("race");
  });
  test("a result, a place or a removed race builds nothing", () => {
    for (const change of [{ done: true, result: "4:28:00" }, { where: "Downtown" }, null]) {
      const store = built(), was = JSON.stringify(store.db.genPlan);
      apply(store, AFTER, { op: "race", name: RACE, change });
      expect(JSON.stringify(store.db.genPlan)).toBe(was);
    }
  });
});

describe("a removed race can come back", () => {
  const T = "Winter 10K", add: Change = { op: "race", name: T, change: { d: "2027-02-06", dist: "10K" } }, gone: Change = { op: "race", name: T, change: null };
  const has = (db: Doc) => racesAll(db).some((r) => r.name === T);
  test("through the Coach, and it says so", () => {
    const store = built();
    apply(store, MON, add);
    apply(store, MON, gone);
    expect(has(store.db)).toBe(false);
    const r = runAction(store, MON, { tool: "edit_race", input: { name: T, date: "2027-02-06", dist: "10K", apply_now: true } });
    expect(r.status).toBe("applied");
    expect(r.note).toContain(T + ": Not on the calendar →");
    expect(has(store.db)).toBe(true);
    expect(planFor(store.db, "2027-02-06")?.type).toBe("race");
  });
  test("and the built-in marathon", () => {
    const store = built();
    editRace(store, RACE, null);
    editRace(store, RACE, { d: RACE_DAY });
    expect(racesAll(store.db).find((r) => r.name === RACE)).toMatchObject({ d: RACE_DAY, dist: "26.2 mi" });
  });
  test("it survives a sync with a device that still has it removed, and so does undoing the removal", () => {
    const store = built();
    store.update((db) => { db.weights.push({ d: MON, v: 238 }); }); // both devices have synced before
    apply(store, MON, add);
    const { undo } = apply(store, MON, gone), other = JSON.parse(JSON.stringify(store.db)) as Doc;
    expect(undoChanges(store, undo)).toEqual({ ok: true });
    for (const base of [other, null]) expect(has(merge(base, store.db, other))).toBe(true);
    apply(store, MON, gone);
    const removed = JSON.parse(JSON.stringify(store.db)) as Doc;
    apply(store, MON, add);
    for (const base of [removed, null]) expect(has(merge(base, store.db, removed))).toBe(true);
  });
  test("saying the same race again is still nothing to change", () => {
    const store = built();
    apply(store, MON, add);
    expect(planChanges(store.db, none(), MON, [add])).toMatchObject({ ok: false, error: expect.stringContaining("already looks like that") });
  });
});

describe("Easy Friday becomes a second quality day", () => {
  const TO_QUALITY: Change = { op: "split", dow: 5, run: "quality" };
  test("every ordinary Friday still has a run, and now it is a workout", () => {
    const store = built();
    apply(store, BUILT, TO_QUALITY);
    const fridays = Array.from({ length: 8 }, (_, i) => addDays("2027-01-01", 7 * i));
    for (const d of fridays) expect(["tempo", "interval"], d).toContain(planFor(store.db, d)?.type);
    const was = JSON.stringify(store.db.genPlan);
    migrateRunPlanToSplit(store.db, BUILT);
    expect(JSON.stringify(store.db.genPlan)).toBe(was);
  });
  test("no week gains a run, and nothing lands on another day", () => {
    const store = planStore(null), count = (db: Doc) => allPlan(db).filter((p) => p.d >= MON).length, n = count(store.db);
    apply(store, MON, TO_QUALITY);
    expect(count(store.db)).toBeLessThanOrEqual(n);
    expect(planFor(store.db, FRI)).toBeTruthy();
    for (const p of allPlan(store.db)) if (p.d >= MON && p.type !== "race") expect([3, 5, 6]).toContain(dowOf(p.d));
  });
});

describe("undoing a recovery swap", () => {
  test("gives back his own workout, steps and all", () => {
    const store = planStore(null), steps = [WORKOUT[0], { k: "rep" as const, n: 5, dist: 800, z: "I", rest: "2 min jog" }, WORKOUT[2]];
    editPlan(store, TUE, { type: "interval", mi: 6, note: "800s", steps });
    const was = planFor(store.db, TUE)!;
    swapToEasy(store, TUE, "swapped: recovery");
    expect(planFor(store.db, TUE)).toMatchObject({ type: "easy", mi: 3 });
    undoSwap(store, TUE);
    expect(planFor(store.db, TUE)).toEqual(was);
    expect(planFor(store.db, TUE)!.steps).toEqual(steps);
  });
  test("a generated workout comes back too, and a swap saved by an older build still undoes", () => {
    const store = planStore(null), was = planFor(store.db, WED)!;
    swapToEasy(store, WED, "swapped: recovery");
    undoSwap(store, WED);
    expect(planFor(store.db, WED)).toMatchObject({ type: was.type, mi: was.mi, steps: was.steps });
    store.update((db) => { db.readyApplied = { [SAT]: { from: { type: "long", mi: 10, note: "" }, ts: 1 } }; });
    undoSwap(store, SAT);
    expect(planFor(store.db, SAT)).toMatchObject({ type: "long", mi: 10 });
  });
});

describe("the Coach's card is written again when the plan changes", () => {
  const keyAfter = (fn: (s: Store) => void, day = TUE) => { const s = planStore(null), key = coachKey(s, day); fn(s); return [key, coachKey(s, day)]; };
  test.each<[string, (s: Store) => void]>([
    ["a lighter Bench in the program", (s) => void apply(s, TUE, { op: "program", id: "push", edits: [{ action: "set", exercise: "Bench", wt: 100 }] })],
    ["other sets and reps", (s) => void apply(s, TUE, { op: "program", id: "push", edits: [{ action: "set", exercise: "Bench", scheme: "3 × 8" }] })],
    ["another exercise", (s) => void apply(s, TUE, { op: "program", id: "push", edits: [{ action: "remove", exercise: "Lateral Raise" }] })],
    ["tomorrow's workout steps", (s) => editPlan(s, WED, { steps: [WORKOUT[0], WORKOUT[2]] })],
    ["the paces", (s) => void apply(s, TUE, { op: "pace", s: 15 })],
    ["a recovery swap", (s) => { editPlan(s, TUE, { type: "tempo", mi: 3 }); const k = coachKey(s, TUE); swapToEasy(s, TUE, "swapped: recovery"); expect(coachKey(s, TUE)).not.toBe(k); }],
    ["a race", (s) => void apply(s, TUE, { op: "race", name: "Winter 10K", change: { d: "2027-02-06", dist: "10K" } })],
    ["the split", (s) => void apply(s, TUE, { op: "split", dow: 0, run: "easy" })],
  ])("%s", (_, change) => { const [a, b] = keyAfter(change); expect(b).not.toBe(a); });
  test("the same plan keeps the card", () => {
    const [a, b] = keyAfter((s) => s.update((db) => { db.memory.push("x"); }));
    expect(b).toBe(a);
  });
});
