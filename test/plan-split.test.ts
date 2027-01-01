// The weekly split and the lift programs live in the synced document: migration, editing, days he makes himself,
// the run plan following the split, undo, and merging across devices.
import { describe, expect, test } from "vitest";
import { Sync } from "../src/data/sync";
import type { Change, Doc } from "../src/data/types";
import { applyChanges, cleanScheme, joinUndos, planChanges, undoChanges, type Undo } from "../src/domain/changes";
import { addDays, dowOf } from "../src/domain/dates";
import { dayType } from "../src/domain/food";
import { genRunPlan, migrateRunPlanToSplit, planFor, splitRun } from "../src/domain/run";
import {
  chosenKind, isLiftKind, kindInfo, kindOrder, liftDays, newDayId, plannedKind, prefill, priorityVolume, sessionFor, setKind, splitDay, splitRunSchedule, splitText,
} from "../src/domain/training";
import { clone, doc, localStore } from "./pr3-helpers";
import { FRI, merge, MON, plan, planStore, profile, SAT, stackedDays, THU, TUE, types, WED } from "./plan-helpers";

const DEFAULT_TEXT = "Mon Lower, Tue Push, Wed Tempo run, Thu Pull, Fri Easy run, Sat Long run, Sun Rest";
const QUALITY_TO_THU: Change[] = [{ op: "split", dow: 3, run: "none" }, { op: "split", dow: 4, run: "quality" }];
const apply = (store: ReturnType<typeof localStore>, changes: Change[], today = TUE) => {
  const r = applyChanges(store, today, changes, "test");
  if (!r.ok) throw new Error(r.error);
  return r;
};

describe("migration", () => {
  test("a document saved before this build gets today's split and programs, and keeps everything else", () => {
    const old = { meta: { updated: 5, deleted: {} }, lifts: [{ lift: "Bench", wt: 200, reps: 5, d: MON, ts: 1 }], log: { [MON]: { kind: "legs" } } };
    const db = doc(old);
    expect(splitText(db)).toBe(DEFAULT_TEXT);
    expect(liftDays(db)).toEqual(["legs", "push", "pull", "arms", "full"]);
    expect(db.programs.legs.items[0]).toMatchObject({ name: "Back Squat", scheme: "3 × 6", wt: 275 });
    expect(db.lifts).toHaveLength(1);
    expect(db.log[MON].kind).toBe("legs");
    expect(Object.values(db.split).some((e) => e.ts)).toBe(false); // a default is not an edit
  });
  test("normalizing twice changes nothing, and never touches the shared defaults", () => {
    const db = doc();
    db.programs.legs.items.pop();
    db.split[1].run = "easy";
    const again = Sync.normalize(clone(db));
    expect(again).toEqual(db);
    expect(Sync.DEFAULT_PROGRAMS.legs.items).toHaveLength(5);
    expect(splitText(doc())).toBe(DEFAULT_TEXT);
  });
  test("unreadable entries fall back instead of breaking a screen", () => {
    const db = doc({ split: { 1: "x", 2: { lift: 7, run: "sprint" } }, programs: { "bad id!": { name: "x" }, mine: { name: "Mine", items: [null, { name: "Row" }] }, push: 3 } });
    expect(splitDay(db, 1).text).toBe("Lower");
    expect(splitDay(db, 2).text).toBe("Rest");
    expect(db.programs.mine.items).toEqual([{ name: "Row", scheme: "3 × 10", wt: 0 }]);
    expect(db.programs.push.items).toHaveLength(5);
    expect(db.programs["bad id!"]).toBeUndefined();
  });
});

describe("the run plan follows the stored split", () => {
  test("moving the quality run from Wed to Thu puts it on Pull day every week (the reported bug)", () => {
    const store = planStore(null), { lines } = apply(store, QUALITY_TO_THU);
    expect(splitDay(store.db, 4)).toMatchObject({ lift: "pull", role: "quality", run: "tempo", text: "Pull + Tempo run" });
    for (const w of [0, 7, 14]) expect(types(store.db, addDays(MON, w))).toEqual(["-", "-", "-", "tempo", "easy", "long", "-"]);
    expect(planFor(store.db, THU)).toMatchObject({ mi: 5, note: "Cruise intervals", steps: plan()[0].steps });
    expect(plannedKind(store.db, THU)).toBe("pull"); // the lift is still there
    expect(lines.map((x) => x.label)).toEqual(expect.arrayContaining(["Every Wed", "Every Thu", "Wed, Jan 6", "Thu, Jan 7"]));
    expect(store.db.runProfile).toMatchObject({ days: [4, 5, 6], qualityDay: 4, longDay: 6 });
  });
  test("a newly generated plan uses the stored split too", () => {
    const db = doc({ runProfile: profile() });
    db.split[3] = { lift: null, run: "none" };
    db.split[4] = { lift: "pull", run: "quality" };
    db.split[0] = { lift: null, run: "easy" };
    const gen = genRunPlan(db, { acts: [], fetchedAt: 1, connected: true, athlete: null }, MON, profile()).filter((p) => p.type !== "race");
    expect([...new Set(gen.map((p) => dowOf(p.d)))].sort()).toEqual([0, 4, 5, 6]);
    expect(splitRunSchedule(db)).toEqual({ days: [4, 5, 6, 0], longDay: 6, qualityDay: 4 });
  });
  test("guard kept: a generated run on a day without a run is hidden, and moved off it on load", () => {
    const db = doc({ runProfile: profile(), genPlan: plan() });
    db.genPlan!.push({ d: TUE, type: "easy", mi: 3, note: "" });
    expect(planFor(db, TUE)).toBeNull();
    migrateRunPlanToSplit(db, TUE);
    expect(db.genPlan!.filter((p) => p.d >= TUE && p.type !== "race").every((p) => [3, 5, 6].includes(dowOf(p.d)))).toBe(true);
  });
  test("the guard follows an edit: a run day switched off loses its runs, and a race keeps its date", () => {
    const store = planStore(null);
    apply(store, [{ op: "split", dow: 5, run: "none" }]);
    expect(types(store.db, MON)).toEqual(["-", "-", "tempo", "-", "-", "long", "-"]);
    expect(splitDay(store.db, 5).text).toBe("Rest");
    expect(planFor(store.db, "2027-03-07")?.type).toBe("race");
  });
  test("past runs stay where they were, his own edits stay, and mileage doesn't start over", () => {
    const store = planStore(null, { runPlan: { [addDays(FRI, 7)]: { type: "easy", mi: 7, note: "mine" } } });
    apply(store, QUALITY_TO_THU);
    expect(planFor(store.db, addDays(WED, -7))?.type).toBe("tempo");
    expect(planFor(store.db, addDays(FRI, 7))).toMatchObject({ mi: 7, note: "mine" });
    expect(planFor(store.db, SAT)?.mi).toBe(10);
    expect(stackedDays(store.db, MON, 7)).toEqual([]);
  });
  test("a shared day's run isn't cancelled by doing that day's lift, only by picking another day type", () => {
    const store = localStore();
    apply(store, QUALITY_TO_THU);
    expect(splitRun(store.db, THU)).toBe("tempo"); // no generated plan: the split names the run
    setKind(store, THU, "pull");
    expect(splitRun(store.db, THU)).toBe("tempo");
    setKind(store, THU, "push");
    expect(splitRun(store.db, THU)).toBeNull();
  });
  test("two long runs in one week are refused, and nothing changes", () => {
    const store = planStore(null), before = clone(store.db);
    const r = applyChanges(store, TUE, [{ op: "split", dow: 0, run: "long" }], "x");
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining("one long run") });
    expect(store.db).toEqual(before);
  });
  test("two devices that each set a long run: one runs easy, and the split can still be edited", () => {
    const store = localStore({ split: { ...doc().split, 0: { lift: null, run: "long", ts: 9 } } });
    expect(splitDay(store.db, 6).role).toBe("long");
    expect(splitDay(store.db, 0).role).toBe("easy");
    apply(store, [{ op: "split", dow: 2, lift: "pull" }]);
    expect(store.db.split[0].run).toBe("easy");
  });
});

describe("lift days he makes himself", () => {
  const NEW: Change = {
    op: "addDay", id: "chest_pump", name: "Chest Pump", dow: 5,
    items: [{ name: "Cable Press", scheme: "4 × 12", wt: 60, muscles: ["upperChest"] }, { name: "Biceps Curl" }],
  };
  test("any name works, with no list of kinds to extend", () => {
    const store = planStore(null);
    expect(newDayId(store.db, "Chest Pump")).toBe("chest_pump");
    apply(store, [NEW]);
    expect(kindOrder(store.db)).toEqual(["legs", "push", "pull", "arms", "full", "chest_pump", "rest"]);
    expect(splitDay(store.db, 5)).toMatchObject({ lift: "chest_pump", role: "easy", text: "Chest Pump + Easy run" }); // the run stays
    expect(sessionFor(store.db, FRI)).toMatchObject({ kind: "chest_pump", draft: true });
    expect(sessionFor(store.db, FRI).exercises.map((x) => [x.name, x.target])).toEqual([["Cable Press", 4], ["Biceps Curl", 3]]);
    expect(prefill(store.db, sessionFor(store.db, FRI).exercises[0], FRI, 0)).toMatchObject({ wt: 60, reps: 12 });
    expect(store.db.programs.chest_pump.items[1]).toMatchObject({ scheme: "3 × 12", wt: 30 }); // known from his other days
    expect(dayType(store.db, FRI, null)).toBe("train");
    expect(planFor(store.db, FRI)?.mi).toBe(5);
  });
  test("its muscle tags count toward the weekly priority volume, planned and logged", () => {
    const store = planStore(null), row = () => priorityVolume(store.db, FRI).find((r) => r.key === "upperChest")!;
    const before = row();
    apply(store, [NEW]);
    expect(row().planned).toBe(before.planned + 4);
    store.update((db) => { db.lifts.push({ lift: "Cable Press", wt: 60, reps: 12, d: FRI, ts: 1 }); });
    expect(row().sets).toBe(before.sets + 1);
  });
  test("rename keeps the exercises, the weekday and the log; remove frees the weekday and keeps the history readable", () => {
    const store = planStore(null);
    apply(store, [NEW]);
    setKind(store, addDays(FRI, -7), "chest_pump");
    apply(store, [{ op: "renameDay", id: "chest_pump", name: "Upper Chest" }]);
    expect(splitDay(store.db, 5).text).toBe("Upper Chest + Easy run");
    expect(kindInfo(store.db, chosenKind(store.db, addDays(FRI, -7))!).name).toBe("Upper Chest");
    apply(store, [{ op: "removeDay", id: "chest_pump" }]);
    expect(splitDay(store.db, 5).text).toBe("Easy run");
    expect(liftDays(store.db)).not.toContain("chest_pump");
    expect(isLiftKind(store.db, chosenKind(store.db, addDays(FRI, -7)))).toBe(true);
    expect(kindInfo(store.db, "chest_pump").name).toBe("Upper Chest");
    expect(Sync.normalize(clone(store.db)).programs.chest_pump.removed).toBe(true); // stays removed after a reload
  });
  test("built-in days can be renamed and removed too, and removal survives the default fill-in", () => {
    const store = planStore(null);
    apply(store, [{ op: "renameDay", id: "push", name: "Chest Day" }, { op: "removeDay", id: "pull" }]);
    const db = Sync.normalize(clone(store.db));
    expect(splitText(db)).toBe("Mon Lower, Tue Chest Day, Wed Tempo run, Thu Rest, Fri Easy run, Sat Long run, Sun Rest");
    expect(kindOrder(db)).not.toContain("pull");
  });
  test("names that clash, and days that don't exist, are refused in plain words", () => {
    const { db, strava } = planStore(null);
    const why = (c: Change) => { const r = planChanges(db, strava, TUE, [c]); return r.ok ? "" : r.error; };
    expect(why({ op: "renameDay", id: "push", name: "pull" })).toMatch(/already a lift day called Pull/);
    expect(why({ op: "removeDay", id: "nope" })).toMatch(/no lift day called "nope".*Lower \(legs\)/);
    expect(why({ op: "addDay", id: "empty", name: "Empty", items: [] })).toMatch(/at least one exercise/);
    expect(why({ op: "split", dow: 2, lift: "nope" })).toMatch(/no lift day/);
  });
});

describe("editing a program", () => {
  test("swap, add, remove and set, each shown before and after", () => {
    const store = planStore(null);
    const { lines } = apply(store, [{ op: "program", id: "push", edits: [
      { action: "swap", exercise: "bench press", with: "Dip", scheme: "4 × 8", wt: 25 }, { action: "remove", exercise: "Triceps Pushdown" },
      { action: "add", exercise: "Cable Fly", scheme: "3x12-15", wt: 30 }, { action: "set", exercise: "Overhead Press", wt: 120 },
    ] }]);
    expect(store.db.programs.push.items.map((x) => x.name)).toEqual(["Dip", "Incline DB Press", "Overhead Press", "Lateral Raise", "Cable Fly"]);
    expect(lines).toEqual(expect.arrayContaining([
      { area: "lift", label: "Push", from: "Bench 4 × 6 @ 195 lb", to: "Dip 4 × 8 @ 25 lb" },
      { area: "lift", label: "Push · Overhead Press", from: "3 × 8 @ 115 lb", to: "3 × 8 @ 120 lb" },
      { area: "lift", label: "Push", from: "Triceps Pushdown 3 × 12 @ 60 lb", to: "Cable Fly 3 × 12–15 @ 30 lb" },
    ]));
    expect(sessionFor(store.db, TUE).exercises[0]).toMatchObject({ name: "Dip", target: 4 });
  });
  test("a weight set in the plan beats the last session's, until he lifts again", () => {
    const store = planStore(null, { lifts: [{ lift: "Bench", wt: 185, reps: 6, d: "2026-12-29", ts: 1 }] });
    const bench = () => prefill(store.db, sessionFor(store.db, TUE).exercises[0], TUE, 0).wt;
    expect(bench()).toBe(185);
    apply(store, [{ op: "program", id: "push", edits: [{ action: "set", exercise: "Bench", wt: 205 }] }]);
    expect(bench()).toBe(205);
  });
  test("bad input changes nothing and says why", () => {
    const { db, strava } = planStore(null);
    const why = (edit: any) => { const r = planChanges(db, strava, TUE, [{ op: "program", id: "push", edits: [edit] }]); return r.ok ? "" : r.error; };
    expect(why({ action: "remove", exercise: "Leg Press" })).toMatch(/isn't in Push. It has Bench/);
    expect(why({ action: "add", exercise: "Bench" })).toMatch(/already in Push/);
    expect(why({ action: "set", exercise: "Bench", scheme: "lots" })).toMatch(/isn't sets × reps/);
    expect(why({ action: "set", exercise: "Bench", wt: -5 })).toMatch(/between 0 and 1500/);
    expect(cleanScheme("3 x 45-60s")).toBe("3 × 45–60s");
    expect(cleanScheme("0x5")).toBeNull();
  });
});

describe("undo", () => {
  test.each<[string, Change[]]>([
    ["a split change", QUALITY_TO_THU],
    ["a new day", [{ op: "addDay", id: "x1", name: "X", items: [{ name: "Dip" }], dow: 2 }]],
    ["a removed day", [{ op: "removeDay", id: "push" }]],
    ["targets", [{ op: "targets", train: { cal: 2200, p: 210 }, steps: 12000 }]],
    ["a moved run", [{ op: "run", date: WED, moveTo: THU }]],
    ["a pace change", [{ op: "pace", s: 10 }]],
    ["a race", [{ op: "race", name: "Tune-up", change: { d: "2027-02-13", dist: "10K" } }]],
  ])("%s goes back to what every screen showed before", (_name, changes) => {
    const store = planStore(null), view = (db: Doc) => [splitText(db), kindOrder(db), types(db, MON, 21), db.settings.targets ?? null, db.settings.stepTarget ?? null, db.runProfile?.paceAdj ?? null, planChanges(db, store.strava, TUE, changes).ok];
    const before = view(store.db), { undo } = apply(store, changes);
    expect(view(store.db)).not.toEqual(before);
    expect(undoChanges(store, undo)).toEqual({ ok: true });
    expect(view(store.db)).toEqual(before);
  });
  test("an undone change stays undone after syncing with a device that already had it", () => {
    const a = planStore(null);
    const { undo } = apply(a, [{ op: "addDay", id: "x1", name: "X", items: [{ name: "Dip" }], dow: 2 }]);
    const cloud = clone(a.db);
    undoChanges(a, undo);
    const merged = merge(cloud, a.db, cloud);
    expect(splitText(merged)).toBe(DEFAULT_TEXT);
    expect(liftDays(merged)).not.toContain("x1");
  });
  test("refuses when what it changed was changed again since", () => {
    const store = planStore(null), { undo } = apply(store, [{ op: "split", dow: 2, lift: "pull" }]);
    apply(store, [{ op: "split", dow: 2, lift: "arms" }]);
    expect(undoChanges(store, undo)).toMatchObject({ ok: false });
    expect(splitDay(store.db, 2).lift).toBe("arms");
  });
  test("several changes from one reply undo together, even on the same day", () => {
    const store = planStore(null), undos: Undo[] = [];
    for (const lift of ["pull", "arms"]) undos.push(apply(store, [{ op: "split", dow: 2, lift }]).undo);
    expect(undoChanges(store, joinUndos(undos))).toEqual({ ok: true });
    expect(splitText(store.db)).toBe(DEFAULT_TEXT);
  });
});

describe("two devices", () => {
  const pair = () => { const base = clone(planStore(null).db); base.meta.updated = 1000; return { base, a: clone(base), b: clone(base) }; };
  const edit = (db: Doc, changes: Change[], ts: number) => {
    const r = planChanges(db, { acts: [], fetchedAt: 0, connected: null, athlete: null }, TUE, changes);
    if (!r.ok) throw new Error(r.error);
    const next = clone(r.next);
    for (const f of ["split", "programs"] as const) for (const e of Object.values(next[f])) if (e.ts) e.ts = ts;
    next.meta.updated = ts;
    return next;
  };
  test("edits to different days and programs both survive", () => {
    const { base, a, b } = pair();
    const mine = edit(a, [{ op: "split", dow: 2, lift: "arms" }], 2000);
    const theirs = edit(b, [{ op: "addDay", id: "x1", name: "X", items: [{ name: "Dip" }], dow: 0 }], 3000);
    const merged = merge(base, mine, theirs);
    expect(splitDay(merged, 2).lift).toBe("arms");
    expect(splitDay(merged, 0).lift).toBe("x1");
  });
  test("the same day edited on both: the later edit wins, whichever device merges", () => {
    const { base, a, b } = pair();
    const mine = edit(a, [{ op: "split", dow: 2, lift: "arms" }], 2000), theirs = edit(b, [{ op: "split", dow: 2, lift: "pull" }], 3000);
    for (const merged of [merge(base, mine, theirs), merge(base, theirs, mine)]) expect(splitDay(merged, 2).lift).toBe("pull");
  });
  test("a new phone's untouched defaults never beat an edited split", () => {
    const { a } = pair(), cloud = edit(a, QUALITY_TO_THU, 2000), fresh = doc();
    fresh.meta.updated = 9000;
    expect(splitDay(merge(null, fresh, cloud), 4).text).toBe("Pull + Tempo run");
  });
  test("a day removed on one device isn't brought back by a copy that still has it", () => {
    const { base, a, b } = pair();
    const merged = merge(base, b, edit(a, [{ op: "removeDay", id: "pull" }], 2000));
    expect(splitDay(merged, 4).text).toBe("Rest");
    expect(liftDays(merged)).not.toContain("pull");
  });
  test("a backup restores his split and his own lift day", () => {
    const { a } = pair(), file = edit(a, [{ op: "addDay", id: "x1", name: "X", items: [{ name: "Dip" }], dow: 2 }], 2000);
    const store = localStore();
    expect(store.importBackup(JSON.stringify(file))).toBe(true);
    expect(splitDay(store.db, 2).text).toBe("X");
  });
});
