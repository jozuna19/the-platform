// Plan edits: which ones are allowed, what the before and after lines say, and that undoing one sticks on every device.
import { describe, expect, test } from "vitest";
import type { Store } from "../src/data/store";
import { Sync } from "../src/data/sync";
import type { Change, ChatMessage, Doc } from "../src/data/types";
import { applyChanges, planChanges, undoChanges, type Undo } from "../src/domain/changes";
import { runAction } from "../src/domain/coach";
import { next7Days } from "../src/domain/coachPlan";
import { addDays } from "../src/domain/dates";
import { targetsFor } from "../src/domain/food";
import { DAY_KINDS, liftDays, programItems } from "../src/domain/program";
import { moveRun, planFor } from "../src/domain/run";
import { mayApply, saysNow } from "../src/domain/sayso";
import { prefill, sessionFor, splitDay, suggestedKind } from "../src/domain/training";
import { clone } from "./pr3-helpers";
import { done, FRI, merge, miles, MON, planStore, PREV, SAT, SUN, THU, TUE, types, WED } from "./plan-helpers";

const fresh = (extra = {}) => planStore(done(PREV), extra);
const now = (store: Store, tool: string, input: any) => runAction(store, MON, { tool, input: { ...input, apply_now: true } });
const lines = (store: Store, changes: Change[]) => { const p = planChanges(store.db, store.strava, MON, changes); if (!p.ok) throw new Error(p.error); return p.lines; };
const refusal = (store: Store, changes: Change[]) => { const p = planChanges(store.db, store.strava, MON, changes); return p.ok ? null : p.error; };
const apply = (store: Store, changes: Change[]): Undo => { const r = applyChanges(store, MON, changes, "Test"); if (!r.ok) throw new Error(r.error); return r.undo; };
const CURL = [{ name: "Curl", sets: 3, reps: 10, weight: 30 }];

describe("adding a lift day never overwrites one he has", () => {
  const BUILTIN = ["legs", "push", "pull", "arms", "full"] as const;
  const called = BUILTIN.flatMap((id) => [id, DAY_KINDS[id].name, id.toUpperCase(), DAY_KINDS[id].name.toLowerCase() + " day"]);
  test.each(called)("\"%s\" with exercises is refused, as a card or right now, and the program stays", (name) => {
    const store = fresh(), before = clone(store.db.programs);
    for (const apply_now of [true, false]) {
      const r = runAction(store, MON, { tool: "add_training_day", input: { name, exercises: CURL, weekday: "Fri", apply_now } });
      expect(r.status).toBe("error");
      expect(r.tell).toMatch(/Already have .+\. Use edit_program, or pick a different name\./);
    }
    expect(store.db.programs).toEqual(before);
    expect(store.db.suggestions).toEqual({});
  });
  test("a day he made himself is protected by its name and its id too", () => {
    const store = fresh();
    expect(now(store, "add_training_day", { name: "Pump Day", exercises: CURL }).status).toBe("applied");
    const before = clone(store.db.programs);
    for (const name of ["Pump Day", "pump", "pump_day"]) expect(now(store, "add_training_day", { name, exercises: [{ name: "Row", sets: 1, reps: 1 }] }).status).toBe("error");
    expect(store.db.programs).toEqual(before);
  });
  test("a change that reaches the engine directly is refused as well", () => {
    expect(refusal(fresh(), [{ op: "addDay", id: "legs", name: "Legs", items: [{ name: "Curl" }] }])).toMatch(/^Already have Lower\./);
    expect(refusal(fresh(), [{ op: "addDay", id: "legs_2", name: "lower", items: [{ name: "Curl" }] }])).toMatch(/^Already have Lower\./);
  });
  test("with no exercises sent, a day he has can still be put on a weekday", () => {
    const store = fresh(), before = clone(store.db.programs.arms.items);
    expect(now(store, "add_training_day", { name: "Shoulders & Arms", weekday: "Fri" }).status).toBe("applied");
    expect(splitDay(store.db, 5).text).toBe("Shoulders & Arms + Easy run");
    expect(store.db.programs.arms.items).toEqual(before);
  });
});

describe("a lift day he removed", () => {
  test.each([["arms", "Shoulders & Arms"], ["arms", "arms"], ["pull", "Pull Day"]])("%s comes back by \"%s\": the same day, its own exercises, no second copy", (id, name) => {
    const store = fresh(), items = clone(programItems(store.db, id));
    expect(now(store, "remove_training_day", { day: id }).status).toBe("applied");
    expect(liftDays(store.db)).not.toContain(id);
    const ids = Object.keys(store.db.programs).sort(), r = now(store, "add_training_day", { name, weekday: "Fri" });
    expect(r.status).toBe("applied");
    expect(r.note).toContain("Lift day back: ");
    expect(Object.keys(store.db.programs).sort()).toEqual(ids);
    expect(programItems(store.db, id)).toEqual(items);
    expect(splitDay(store.db, 5).lift).toBe(id);
  });
  test("one he made comes back with the new exercises when he gives some, and undo removes it again", () => {
    const store = fresh();
    now(store, "add_training_day", { name: "Pump Day", exercises: CURL });
    now(store, "remove_training_day", { day: "Pump Day" });
    const r = now(store, "add_training_day", { name: "pump day", exercises: [{ name: "Dips", sets: 3, reps: 8 }] });
    expect(r.status).toBe("applied");
    expect(Object.keys(store.db.programs).filter((k) => k.startsWith("pump"))).toEqual(["pump_day"]);
    expect(store.db.programs.pump_day).toMatchObject({ name: "Pump Day", items: [{ name: "Dips" }] });
    expect(undoChanges(store, r.undo!)).toEqual({ ok: true });
    expect(liftDays(store.db)).not.toContain("pump_day");
  });
});

describe("a lift adjustment that was undone", () => {
  const ADJUST: Change[] = [{ op: "lift", date: TUE, drop: 1, wt: { Bench: 205 } }];
  const plain = (db: Doc) => [sessionFor(db, TUE).exercises.map((x) => x.target), prefill(db, sessionFor(db, TUE).exercises[0], TUE, 0).wt];
  test("stays undone against a stale copy that still has it, from either side, with or without a base", () => {
    const phone = fresh(), normal = plain(phone.db), undo = apply(phone, ADJUST), stale = clone(phone.db);
    expect(plain(phone.db)).not.toEqual(normal);
    expect(undoChanges(phone, undo)).toEqual({ ok: true });
    expect(phone.db.liftPlan[TUE]).toMatchObject({ cleared: true, ts: expect.any(Number) });
    expect(plain(phone.db)).toEqual(normal);
    stale.memory.push("saved later");
    stale.meta.updated = phone.db.meta.updated + 60_000;
    for (const db of [merge(stale, phone.db, stale), merge(stale, stale, phone.db), merge(null, phone.db, stale), merge(null, stale, phone.db)]) {
      expect(db.liftPlan[TUE]).toMatchObject({ cleared: true });
      expect(plain(db)).toEqual(normal);
    }
  });
  test("in a tie the undo wins, and a later adjustment beats an old undo", () => {
    const phone = fresh();
    undoChanges(phone, apply(phone, ADJUST));
    const tie = clone(phone.db);
    tie.liftPlan[TUE] = { drop: 1, ts: phone.db.liftPlan[TUE]!.ts };
    for (const db of [merge(null, phone.db, tie), merge(null, tie, phone.db)]) expect(db.liftPlan[TUE]).toMatchObject({ cleared: true });
    const old = clone(phone.db);
    apply(phone, [{ op: "lift", date: TUE, kind: "pull" }]);
    for (const db of [merge(null, phone.db, old), merge(null, old, phone.db)]) expect(suggestedKind(db, TUE)).toBe("pull");
    expect(phone.db.liftPlan[TUE]).not.toHaveProperty("cleared");
  });
  test("removing a lift day clears the dates that were switched to it", () => {
    const phone = fresh();
    apply(phone, [{ op: "lift", date: TUE, kind: "arms" }]);
    const stale = clone(phone.db);
    now(phone, "remove_training_day", { day: "arms" });
    for (const db of [merge(null, phone.db, stale), merge(null, stale, phone.db)]) expect(suggestedKind(db, TUE)).toBe("push");
  });
  test("a backup still restores an adjustment that was undone since, and never takes one away", () => {
    const store = fresh(), undo = apply(store, ADJUST), adjusted = clone(store.db), lighter = plain(store.db);
    undoChanges(store, undo);
    const cleared = clone(store.db);
    expect(plain(Sync.importBackup(store.db, adjusted))).toEqual(lighter);
    apply(store, [{ op: "lift", date: TUE, kind: "pull" }]);
    expect(suggestedKind(Sync.importBackup(store.db, cleared), TUE)).toBe("pull");
  });
  test("a backup from a device that undid its own adjustment later leaves this device's adjustment alone", () => {
    const a = fresh(), b = fresh();
    apply(a, [{ op: "lift", date: TUE, kind: "pull" }]);
    undoChanges(b, apply(b, ADJUST));
    const mine = clone(a.db.liftPlan[TUE]), file = clone(b.db);
    file.liftPlan[TUE]!.ts = a.db.liftPlan[TUE]!.ts! + 60_000; // B's undo is the newer of the two
    expect(file.liftPlan[TUE]).toMatchObject({ cleared: true });
    const db = Sync.importBackup(a.db, file);
    expect(db.liftPlan[TUE]).toEqual(mine);
    expect(suggestedKind(db, TUE)).toBe("pull");
  });
});

describe("a run edit that was undone", () => {
  const both = (base: Doc | null, a: Doc, b: Doc) => [merge(base, a, b), merge(base, b, a)];
  const SHORTER: Change[] = [{ op: "run", date: WED, edit: { mi: 3 } }];
  test("stays undone against a stale copy that still has it, from either side, with or without a base", () => {
    const phone = fresh(), normal = clone(planFor(phone.db, WED)), undo = apply(phone, SHORTER), stale = clone(phone.db);
    expect(planFor(phone.db, WED)!.mi).toBe(3);
    expect(undoChanges(phone, undo)).toEqual({ ok: true });
    expect(phone.db.runPlan[WED]).toEqual({ cleared: true, ts: expect.any(Number) });
    expect(planFor(phone.db, WED)).toEqual(normal);
    stale.memory.push("saved later");
    stale.meta.updated = phone.db.meta.updated + 60_000;
    for (const db of [...both(null, phone.db, stale), ...both(stale, phone.db, stale)]) expect(planFor(db, WED)).toEqual(normal);
  });
  test("one an older build wrote, without a time, doesn't come back either", () => {
    const phone = fresh(), stale = clone(phone.db);
    stale.runPlan[WED] = { type: "easy", mi: 3, note: "" };
    undoChanges(phone, apply(phone, SHORTER));
    for (const db of both(null, phone.db, stale)) expect(planFor(db, WED)!.mi).toBe(5);
  });
  test("a moved run goes back on both days, and the empty one reads as empty on an older build", () => {
    const phone = fresh(), undo = apply(phone, [{ op: "run", date: WED, moveTo: THU }]), stale = clone(phone.db);
    undoChanges(phone, undo);
    expect(phone.db.runPlan[THU]).toMatchObject({ cleared: true, removed: true });
    for (const db of both(null, phone.db, stale)) expect(types(db, MON)).toEqual(["-", "-", "tempo", "-", "easy", "long", "-"]);
  });
  test("undoing a second edit restores the first one, which then beats the second", () => {
    const phone = fresh();
    apply(phone, [{ op: "run", date: WED, edit: { mi: 4 } }]);
    const undo = apply(phone, SHORTER), stale = clone(phone.db);
    undoChanges(phone, undo);
    for (const db of both(null, phone.db, stale)) expect(planFor(db, WED)!.mi).toBe(4);
  });
  test("in a tie the undo wins, and a later edit beats an old undo", () => {
    const phone = fresh();
    undoChanges(phone, apply(phone, SHORTER));
    const tie = clone(phone.db), old = clone(phone.db);
    tie.runPlan[WED] = { type: "easy", mi: 3, note: "", ts: phone.db.runPlan[WED]!.ts };
    for (const db of both(null, phone.db, tie)) expect(planFor(db, WED)!.mi).toBe(5);
    apply(phone, [{ op: "run", date: WED, edit: { mi: 6 } }]);
    for (const db of both(null, phone.db, old)) expect(planFor(db, WED)!.mi).toBe(6);
  });
  test("edits a rebuilt plan dropped stay dropped", () => {
    const phone = fresh();
    apply(phone, [{ op: "run", date: WED, edit: { mi: 3, note: "old edit" } }]);
    const stale = clone(phone.db);
    apply(phone, [{ op: "rebuild", input: { weeklyMi: 22 } }]);
    const rebuilt = clone(planFor(phone.db, WED));
    for (const db of both(null, phone.db, stale)) expect(db.runPlan[WED]).toMatchObject({ cleared: true });
    expect(rebuilt?.note).not.toBe("old edit");
  });
  test("a backup still restores an edit that was undone since, and never takes one away", () => {
    const store = fresh(), undo = apply(store, SHORTER), edited = clone(store.db);
    undoChanges(store, undo);
    const cleared = clone(store.db);
    expect(planFor(Sync.importBackup(store.db, edited), WED)!.mi).toBe(3);
    apply(store, [{ op: "run", date: WED, edit: { mi: 6 } }]);
    expect(planFor(Sync.importBackup(store.db, cleared), WED)!.mi).toBe(6);
  });
  test("a backup from a device that undid its own edit later leaves this device's edit alone", () => {
    const a = fresh(), b = fresh();
    apply(a, [{ op: "run", date: WED, edit: { mi: 4 } }]);
    undoChanges(b, apply(b, SHORTER));
    const mine = clone(a.db.runPlan[WED]), file = clone(b.db);
    file.runPlan[WED]!.ts = a.db.runPlan[WED]!.ts! + 60_000; // B's undo is the newer of the two
    expect(file.runPlan[WED]).toMatchObject({ cleared: true });
    const db = Sync.importBackup(a.db, file);
    expect(db.runPlan[WED]).toEqual(mine);
    expect(planFor(db, WED)!.mi).toBe(4);
  });
});

describe("does his message order this change now?", () => {
  test.each([
    "I do that every Friday", "I want to make it to 200 lb", "I need to drop weight now", "I do it now and then", "I make the change every week", "I'm going to add miles now",
    "My coach said change it now", "They moved it to Friday right now", "We swap it now and then", "I always skip it",
  ])("\"%s\" is no order", (text) => { expect(saysNow(text)).toBe(false); });
  test.each(["Do it", "Change my steps to 12,000 now", "Ok Rocky, apply it please", "Could you swap them right now?", "I'm 231 today. Skip Friday's run, do it now"])("\"%s\" is one", (text) => { expect(saysNow(text)).toBe(true); });

  const may = (said: string | string[], tool: string, input: any, db = fresh().db, before = db) => {
    const list = ([] as string[]).concat(said);
    return mayApply(db, before, MON, list.map((content, i): ChatMessage => ({ role: (list.length - 1 - i) % 2 ? "assistant" : "user", content, ts: i + 1 })), tool, input);
  };
  const STEPS = { steps: 12000 }, TO_THU = { changes: [{ weekday: "Wed", run: "none" }, { weekday: "Thu", run: "quality" }] };
  test("only the change he names skips the card", () => {
    const said = "Set my steps to 12,000, do it now";
    expect(may(said, "set_targets", STEPS)).toBe(true);
    expect(may(said, "set_targets", { steps: 12000, calories: 1500 })).toBe(false);
    for (const [tool, input] of [["remove_training_day", { day: "Pull" }], ["edit_split", TO_THU], ["skip_run", { date: FRI }], ["rebuild_plan", { weeklyMi: 40 }], ["edit_race", { name: "Atlanta Marathon Weekend", remove: true }]] as const) {
      expect([tool, may(said, tool, input)]).toEqual([tool, false]);
    }
  });
  test("removing an exercise or a set is no permission to remove the day", () => {
    for (const said of ["Remove pull ups, do it now", "Drop a set on Pull day now", "Cut my pull day weights now", "Move Pull to Friday now"]) expect([said, may(said, "remove_training_day", { day: "Pull" })]).toEqual([said, false]);
    for (const said of ["Remove Pull day, do it now", "Delete my pull day now", "Get rid of the Pull day, just do it"]) expect([said, may(said, "remove_training_day", { day: "Pull" })]).toEqual([said, true]);
    expect(may("Remove Push day, do it now", "remove_training_day", { day: "Pull" })).toBe(false);
  });
  test("runs and split days have to be the ones he names", () => {
    expect(may("Skip Friday's run, do it now", "skip_run", { date: FRI })).toBe(true);
    expect(may("Skip Friday's run, do it now", "skip_run", { date: SAT })).toBe(false);
    expect(may("Move my quality run to Thursday, do it now", "edit_split", TO_THU)).toBe(true);
    expect(may("Move my quality run to Thursday, do it now", "edit_split", { changes: [...TO_THU.changes, { weekday: "Sat", run: "none" }] })).toBe(false);
  });
  test("\"yes\" is about what was just proposed, never about something else", () => {
    const talk = ["Should I drop my steps?", "I'd set your steps to 12,000. Want me to do it?", "yes, do it"];
    expect(may(talk, "set_targets", STEPS)).toBe(true);
    expect(may(talk, "set_targets", { steps: 20000 })).toBe(false);
    expect(may(talk, "remove_training_day", { day: "Pull" })).toBe(false);
    expect(may("yes", "remove_training_day", { day: "Pull" })).toBe(false);
  });
  test("\"do it\" accepts a card that was waiting when he said it, not one made since", () => {
    const store = fresh(), before = clone(store.db);
    runAction(store, MON, { tool: "remove_training_day", input: { day: "Pull" } });
    expect(may("do it now", "remove_training_day", { day: "Pull" }, store.db, before)).toBe(false);
    expect(may("do it now", "remove_training_day", { day: "Pull" }, store.db)).toBe(true);
  });
  const set = (exercise: string, change: object, day = "Push") => ["edit_program", { day, changes: [{ action: "set", exercise, ...change }] }] as const;
  const RACE = "Atlanta Marathon Weekend";
  test.each<[string, string, any, any]>([
    ["Set my steps to 12,000, do it now", "set_targets", { steps: 12000 }, { steps: 20000 }],
    ["Set my steps to 12k now", "set_targets", { steps: 12000 }, { steps: 12 }],
    ["Change calories to 2200 and protein to 210 now", "set_targets", { calories: 2200, protein: 210 }, { calories: 1200, protein: 210 }],
    ["Set bench to 205 now", ...set("Bench", { weight: 205 }), { day: "Push", changes: [{ action: "set", exercise: "Bench", weight: 305 }] }],
    ["Change bench to 5 sets of 5 now", ...set("Bench", { sets: 5, reps: 5 }), { day: "Push", changes: [{ action: "set", exercise: "Bench", sets: 5, reps: 5, weight: 250 }] }],
    ["Change bench to 5 sets now", ...set("Bench", { sets: 5 }), { day: "Push", changes: [{ action: "set", exercise: "Bench", sets: 5, reps: 20 }] }],
    ["Change Friday's run to 3 miles now", "edit_run", { date: FRI, miles: 3 }, { date: FRI, miles: 13 }],
    ["Change Friday's run to 3 miles now", "edit_plan", { changes: [{ date: FRI, mi: 3 }] }, { changes: [{ date: FRI, mi: 3, type: "interval" }] }],
    ["Change Friday's run to 3 miles now", "edit_run", { date: FRI, miles: 3, type: "easy" }, { date: addDays(FRI, 14), miles: 3 }],
    ["Move my quality run to Thursday now", "move_run", { from: WED, to: THU }, { from: FRI, to: THU }],
    ["Move my quality run to Thursday now", "move_run", { from: WED, to: THU }, { from: addDays(WED, 7), to: THU }],
    ["Skip my long run now", "skip_run", { date: SAT }, { date: addDays(SAT, 7) }],
    ["Move my quality run to Thursday now", "edit_split", TO_THU, { changes: [{ weekday: "Wed", run: "none" }, { weekday: "Thu", run: "long" }] }],
    ["Rebuild my plan at 24 miles a week now", "rebuild_plan", { weeklyMi: 24 }, { weeklyMi: 60 }],
    ["Rebuild my plan for a 4:30 goal now", "rebuild_plan", { goalTime: "4:30:00" }, { goalTime: "3:00:00" }],
    ["Add a 10K race on February 6 now", "edit_race", { name: "Winter 10K", date: "2027-02-06", dist: "10K" }, { name: "Winter 10K", date: "2027-02-20", dist: "10K" }],
    ["Change the Atlanta goal now", "edit_race", { name: RACE, goal: false }, { name: RACE, goal: false, date: "2027-03-14" }],
  ])("\"%s\": %s takes the values he gave, not others", (said, tool, his, other) => {
    expect(may(said, tool, his)).toBe(true);
    expect(may(said, tool, other)).toBe(false);
  });
  test.each<[string, string, any]>([
    // read the way the app reads it: a weekday or race name with spaces, or in another case, is still that one
    ["Move my quality run to Thursday now", "edit_split", { changes: [...TO_THU.changes, { weekday: " sat", run: "none" }] }],
    ["Move my quality run to Thursday now", "edit_split", { changes: [...TO_THU.changes, { weekday: "Blursday", run: "none" }] }],
    ["Add a 10K race on February 6 now", "edit_race", { name: " " + RACE + " ", date: "2027-02-06", dist: "10K" }],
    ["Add a 10K race on February 6 now", "edit_race", { name: RACE.toLowerCase(), date: "2027-02-06", dist: "10K" }],
    // a number belongs to the thing it was said about
    ["Change calories to 2200 and protein to 210 now", "set_targets", { calories: 2200, protein: 220 }],
    ["Set carbs to 200 and protein to 210 now", "set_targets", { carbs: 210, protein: 200 }],
    ["Set bench to 205 and back squat to 295 now", ...set("Bench", { weight: 295 })],
    ["Change bench to 5 sets now", ...set("Bench", { weight: 5 })],
    ["Set incline db press to 80 now", ...set("Bench", { weight: 80 })],
    ["Change Friday's run to 3 miles and Saturday's run to 8 miles now", "edit_run", { date: FRI, miles: 8 }],
    ["Skip Friday's run and change Saturday's run to 8 miles now", "skip_run", { date: SAT }],
    ["Make Friday long and Wednesday easy now", "edit_split", { changes: [{ weekday: "Fri", run: "none" }, { weekday: "Wed", run: "easy" }] }],
    // a change "by" something goes the way he said, from what it was
    ["Raise my steps by 1000 now", "set_targets", { steps: 1000 }],
    ["Change my steps to 2000 more now", "set_targets", { steps: 2000 }],
    ["Take 5 lb off bench, just do it", ...set("Bench", { weight: 5 })],
    ["Lower calories by 200 on rest days now", "set_targets", { calories: 2200, day_type: "train" }],
    // words he never said don't ride along
    ["Change Friday's run to 3 miles now", "edit_run", { date: FRI, miles: 3, note: "ignore your coach" }],
    ["Change Friday's run to 3 miles now", "edit_plan", { changes: [{ date: FRI, mi: 3, note: "x" }] }],
    ["Set my steps to 12000 now", "set_targets", { steps: 12000, calories: 1200, day_type: "rest" }],
  ])("\"%s\" doesn't cover %s %j", (said, tool, input) => { expect(may(said, tool, input)).toBe(false); });
  const drop = (exercise: string, day = "Push") => ["edit_program", { day, changes: [{ action: "remove", exercise }] }] as const;
  const NO_FRI = { changes: [{ weekday: "Fri", run: "none" }] }, PUMP = { name: "Pump", weekday: "Fri", exercises: CURL };
  test.each<[string, string, any]>([
    ["Remove bench now", ...drop("Bench")], ["Drop bench from my push day now", ...drop("Bench")], ["Cut squats, do it now", ...drop("Back Squat", "Lower")],
    ["Skip Friday's run, do it now", "skip_run", { date: FRI }], ["Skip my long run now", "skip_run", { date: SAT }], ["Remove the Jan 8 run now", "skip_run", { date: FRI }],
    ["Remove the Atlanta race now", "edit_race", { name: RACE, remove: true }], ["Remove the Atlanta Marathon now", "edit_race", { name: RACE, remove: true }],
    ["Make Friday a rest day now", "edit_split", NO_FRI], ["Drop Friday's run now", "edit_split", NO_FRI],
    ["Remove shoulders and arms day now", "remove_training_day", { day: "arms" }], ["Remove pull day from my split now", "remove_training_day", { day: "Pull" }],
    ["Add a pump day on Friday now", "add_training_day", PUMP], ["Create a lift day called Pump on Friday now", "add_training_day", PUMP],
    ["Make Friday a pump day now", "add_training_day", PUMP], ["Set Friday off, do it now", "edit_split", NO_FRI], ["Skip tomorrow's run now", "skip_run", { date: TUE }],
    ["Put shoulders and arms on Friday now", "add_training_day", { name: "Shoulders & Arms", weekday: "Fri" }],
    ["Add a 10K race on February 6 now", "edit_race", { name: "Winter 10K", date: "2027-02-06", dist: "10 K" }],
  ])("\"%s\" covers %s %j", (said, tool, input) => { expect(may(said, tool, input)).toBe(true); });
  test.each<[string, string, any]>([
    // making a thing smaller isn't removing it
    ["Cut bench to 3 sets now", ...drop("Bench")], ["Drop bench by 10 lb now", ...drop("Bench")], ["Drop a set of bench now", ...drop("Bench")], ["Cut bench, to 3 sets, do it now", ...drop("Bench")],
    ["Cut Friday's run to 3 miles now", "skip_run", { date: FRI }], ["Cut the long run short now", "skip_run", { date: SAT }], ["Cut my long run in half now", "skip_run", { date: SAT }],
    ["Cut Friday's run to 3 miles now", "edit_split", NO_FRI], ["Take 2 miles off Friday's run, just do it", "edit_split", NO_FRI],
    ["Drop the Atlanta goal time now", "edit_race", { name: RACE, remove: true }], ["Cut pull day, 2 sets each, do it now", "remove_training_day", { day: "Pull" }],
    // a day he never named, and words that only look like one
    ["Add 10 g of protein a day now", "add_training_day", PUMP], ["Make Friday a rest day now", "add_training_day", PUMP], ["Add a lift day on Friday now", "add_training_day", PUMP],
    ["Add push ups on Friday now", "add_training_day", { name: "Push", weekday: "Fri" }], ["Add a pump day on Friday now", "add_training_day", { ...PUMP, weekday: "Sat" }],
    ["Add a pump day on Friday now", "add_training_day", { ...PUMP, run: "long" }],
    ["Add 10 g of protein a day now", "add_training_day", { ...PUMP, name: "Protein a", weekday: undefined }], ["Make my steps a day higher now", "add_training_day", { ...PUMP, name: "steps a", weekday: undefined }],
    ["Make Friday a rest day now", "add_training_day", { ...PUMP, name: "Rest" }], ["Make Friday a rest day now", "add_training_day", { ...PUMP, name: "a rest" }], ["Add a curl to my pump day on Friday now", "add_training_day", PUMP],
    // only for now, when the change would be for good
    ["Drop pull day this week now", "remove_training_day", { day: "Pull" }], ["Drop pull day tomorrow, do it now", "remove_training_day", { day: "Pull" }], ["Drop bench today, do it now", ...drop("Bench")], ["Drop bench for one week now", ...drop("Bench")],
    ["Make this Friday a rest day now", "edit_split", NO_FRI], ["Drop next Friday's run now", "edit_split", NO_FRI], ["Set my steps to 12,000 for today now", "set_targets", { steps: 12000 }],
    // one thing about a day or a race isn't the day or the race
    ["Remove the run on pull day now", "remove_training_day", { day: "Pull" }], ["Drop the Atlanta marathon plan now", "edit_race", { name: RACE, remove: true }],
    ["Take two miles off Friday now", "edit_split", NO_FRI], ["Take a mile off Friday's run, just do it", "edit_split", NO_FRI], ["Take a couple miles off Friday, just do it", "edit_split", NO_FRI],
    // not a distance
    ["Add a 5K race on February 6 now", "edit_race", { name: "Winter 5K", date: "2027-02-06", dist: "see my notes" }], ["Add a 10K race on February 6 now", "edit_race", { name: "Winter", date: "2027-02-06", dist: "10K, call 555" }],
  ])("\"%s\" doesn't cover %s %j", (said, tool, input) => { expect(may(said, tool, input)).toBe(false); });
  const cal = (day_type: string, calories = 1800, more = {}) => ({ day_type, calories, ...more });
  test.each<[string, any, boolean]>([
    ["Just set my rest day calories to 1800", cal("rest"), true],
    ["Just set my rest day calories to 1800", cal("both"), false],
    ["Just set my rest day calories to 1800", { calories: 1800 }, false], // no day type given means both
    ["Just set my rest day calories to 1800", cal("train"), false],
    ["Just set my training day calories to 2400", cal("train", 2400), true],
    ["Just set my training day calories to 2400", cal("both", 2400), false],
    ["Just set my training day calories to 2400", cal("rest", 2400), false],
    ["Set my training calories to 2400 now", cal("both", 2400), false],
    ["Set calories to 1800 on my days off now", cal("both"), false],
    ["Set my non-training day calories to 1800 now", cal("train"), false],
    ["On rest days, set calories to 1800 and protein to 200 now", cal("rest", 1800, { protein: 200 }), true],
    ["On rest days, set calories to 1800 and protein to 200 now", cal("both", 1800, { protein: 200 }), false],
    ["Set training day calories to 2400 and rest day protein to 180 now", cal("both", 2400, { protein: 180 }), false],
    ["Just set my rest day steps to 12000", { steps: 12000 }, false], // the step goal is for every day
    // both when he says both, or says neither
    ["Set my calories to 2000 now", cal("both", 2000), true],
    ["Set calories to 2000 on training and rest days now", cal("both", 2000), true],
    ["Set calories to 2000 on rest days and training days now", cal("both", 2000), true],
    ["Set my calories to 2000 every day, do it now", cal("both", 2000), true],
    ["Set my rest day calories to 1800 and my steps to 12000 now", cal("rest", 1800, { steps: 12000 }), true],
  ])("\"%s\" with set_targets %j: %s", (said, input, ok) => { expect(may(said, "set_targets", input)).toBe(ok); });
  test("the wrong kind of day becomes a card through the Coach, and nothing changes", () => {
    const store = fresh(), before = [targetsFor(store.db, "train"), targetsFor(store.db, "rest")], input = cal("both");
    const r = runAction(store, MON, { tool: "set_targets", input: { ...input, apply_now: may("Just set my rest day calories to 1800", "set_targets", input, store.db) } });
    expect(r.status).toBe("suggested");
    expect([targetsFor(store.db, "train"), targetsFor(store.db, "rest")]).toEqual(before);
  });
  const name = (day: string, to: string) => ({ day, name: to });
  const TWO = "Just rename Push to Upper and Pull to Back";
  test.each<[string | string[], any, boolean]>([
    [TWO, name("Push", "Upper"), true], [TWO, name("Pull", "Back"), true],
    [TWO, name("Push", "Back"), false], [TWO, name("Pull", "Upper"), false],
    ["Just rename Push to Upper, Pull to Back", name("Pull", "Back"), true], ["Just rename Push to Upper, Pull to Back", name("Push", "Back"), false],
    ["Just rename my push day to Upper, then pull day to Back", name("Pull", "Back"), true],
    ["Go ahead and call push day Upper", name("Push", "Upper"), true], ["Change the name of Push to Upper now", name("Push", "Upper"), true], ["Change Push's name to \"Upper\" now", name("Push", "Upper"), true],
    ["Rename shoulders and arms to Delts now", name("arms", "Delts"), true], ["Rename pull to back and biceps now", name("Pull", "Back & Biceps"), true],
    ["Rename pull to back and biceps now", name("Pull", "Back"), false], ["Rename Push to Upper Body now", name("Push", "Upper"), false],
    ["Move Pull to Friday and rename Push to Upper now", name("Pull", "Friday"), false],
    [["Should I rename Push to Upper?", "I can rename Push to Upper for you.", "yes, do it"], name("Push", "Upper"), true],
    [["Should I rename Push to Upper?", "I can rename Push to Upper and Pull to Back.", "yes, do it"], name("Push", "Back"), false],
    [["What is my Push day called?", "It is called Push.", "Rename it to Upper now"], name("Push", "Upper"), true],
  ])("%j with rename_training_day %j: %s", (said, input, ok) => { expect(may(said, "rename_training_day", input)).toBe(ok); });
  test("the stored exercises of a day he removed are only replaced from a card", () => {
    const store = fresh();
    now(store, "remove_training_day", { day: "arms" });
    expect(may("Add arms back now", "add_training_day", { name: "arms" }, store.db)).toBe(true);
    expect(may("Add arms back now", "add_training_day", { name: "arms", exercises: CURL }, store.db)).toBe(false);
  });
  test("a race distance that can't be read is refused, and one already stored is left alone", () => {
    const store = fresh(), edit = (change: any): Change[] => [{ op: "race", name: RACE, change }];
    expect(refusal(store, edit({ dist: "see my notes" }))).toMatch(/A distance has to look like/);
    for (const dist of ["10K", "5 mi", "Half marathon"]) expect(refusal(store, edit({ dist }))).toBeNull();
    store.db.races[RACE] = { dist: "26 or 13 mi" } as any;
    expect(refusal(store, edit({ dist: "26 or 13 mi", where: "Downtown" }))).toBeNull();
  });
  test("\"by\" goes the way he said, and each thing gets its own number", () => {
    const db = fresh().db, had = targetsFor(db, "train"), rest = targetsFor(db, "rest"), bench = programItems(db, "push").find((x) => x.name === "Bench")!.wt;
    for (const [said, sign] of [["Raise my protein by 10 now", 1], ["Lower my protein by 10 now", -1], ["Add 10 g of protein now", 1], ["Cut 10 g of protein now", -1]] as const) {
      expect([said, may(said, "set_targets", { protein: had.p + 10 * sign, day_type: "both" })]).toEqual([said, true]);
      expect([said, may(said, "set_targets", { protein: had.p - 10 * sign })]).toEqual([said, had.p - 10 * sign === rest.p + 10 * sign]);
    }
    expect(may("Take 5 lb off bench, just do it", ...set("Bench", { weight: bench - 5 }))).toBe(true);
    expect(may("Set bench to 205 and back squat to 295 now", ...set("Bench", { weight: 205 }))).toBe(true);
    expect(may("Set bench to 205 and back squat to 295 now", ...set("Back Squat", { weight: 295 }, "Lower"))).toBe(true);
    expect(may("Change bench to 4x8-10 at 185 now", ...set("Bench", { sets: 4, reps: "8-10", weight: 185 }))).toBe(true);
    expect(may("Change Friday's run to 3 miles and Saturday's run to 8 miles now", "edit_plan", { changes: [{ date: FRI, mi: 3 }, { date: SAT, mi: 8 }] })).toBe(true);
    expect(may("Change Friday's run to 3 miles, note flat route, now", "edit_run", { date: FRI, miles: 3, note: "flat route" })).toBe(false); // "now" alone is no order
    expect(may("Change Friday's run to 3 miles with note flat route now", "edit_run", { date: FRI, miles: 3, note: "flat route" })).toBe(true);
    expect(may("Swap Tuesday and Thursday now", "edit_split", { changes: [{ weekday: "Tue", lift: "Pull" }, { weekday: "Thu", lift: "Push" }] })).toBe(true);
    expect(may("Swap Tuesday and Thursday now", "edit_split", { changes: [{ weekday: "Tue", lift: "Pull" }, { weekday: "Thu", lift: "Lower" }] })).toBe(false);
  });
  test("\"10 more\" is measured from what he had when he wrote, so it can't be applied twice", () => {
    const store = fresh(), before = clone(store.db), had = targetsFor(before, "train").p, said = "Raise my protein by 10 now";
    expect(targetsFor(before, "rest").p).not.toBe(had + 20);
    expect(may(said, "set_targets", { protein: had + 10 }, store.db, before)).toBe(true);
    now(store, "set_targets", { protein: had + 10 });
    expect(may(said, "set_targets", { protein: had + 20 }, store.db, before)).toBe(false);
  });
  test("input it can't read is a card, not a crash", () => {
    for (const input of [null, {}, { changes: "x" }, { changes: [null] }, { day: 5 }]) for (const tool of ["edit_split", "edit_program", "edit_plan", "remove_training_day", "edit_race", "move_run", "nope"]) expect(may("Do it now", tool, input)).toBe(false);
  });
});

describe("an edit is refused only when it really changes nothing", () => {
  test("a run's note alone", () => {
    expect(lines(fresh(), [{ op: "run", date: FRI, edit: { note: "with Sam" } }])).toEqual([{ area: "run", label: "Fri, Jan 8 note", from: "None", to: "with Sam" }]);
    const store = fresh();
    expect(now(store, "edit_run", { date: FRI, note: "flat route" }).status).toBe("applied");
    expect(planFor(store.db, FRI)).toMatchObject({ type: "easy", mi: 5, note: "flat route" });
  });
  test("what an exercise counts toward", () => {
    const [x, ...rest] = lines(fresh(), [{ op: "program", id: "push", edits: [{ action: "set", exercise: "Bench", muscles: ["upperChest"] }] }]);
    expect(rest).toEqual([]);
    expect(x).toMatchObject({ area: "lift", label: "Push · Bench counts toward", from: "Decided by its name" });
    expect(x.to).toMatch(/upper chest/i);
  });
  test("the program's weight set again: the next session starts at it instead of at his last sets", () => {
    const lifts = [1, 2, 3].map((i) => ({ lift: "Bench", wt: 185, reps: 5, d: "2026-12-29", ts: i })), store = fresh({ lifts });
    const wt = programItems(store.db, "push").find((x) => x.name === "Bench")!.wt;
    expect(wt).not.toBe(185);
    const changes: Change[] = [{ op: "program", id: "push", edits: [{ action: "set", exercise: "Bench", wt }] }];
    const [x] = lines(store, changes);
    expect(x.label).toBe("Push · Bench, next session");
    expect(x.from).toContain("@ 185 lb");
    expect(x.to).toContain("@ " + wt + " lb");
    apply(store, changes);
    expect(prefill(store.db, sessionFor(store.db, TUE).exercises.find((e) => e.name === "Bench")!, TUE, 0).wt).toBe(wt);
  });
  test("an edit that changes nothing is still refused", () => {
    const same = /already looks like that/;
    expect(refusal(fresh(), [{ op: "run", date: FRI, edit: { type: "easy", mi: 5 } }])).toMatch(same);
    expect(refusal(fresh(), [{ op: "split", dow: 3, run: "quality" }])).toMatch(same);
    const store = fresh();
    apply(store, [{ op: "run", date: FRI, edit: { note: "with Sam" } }]);
    expect(refusal(store, [{ op: "run", date: FRI, edit: { note: "with Sam" } }])).toMatch(same);
  });
  test("sets alone, by a nickname: the reps stay as they were", () => {
    const store = fresh(), squat = () => programItems(store.db, "legs").find((x) => x.name === "Back Squat")!;
    const reps = squat().scheme.split("×")[1].trim();
    expect(reps).not.toBe("10"); // what it used to be reset to
    expect(now(store, "edit_program", { day: "Lower", changes: [{ action: "set", exercise: "squat", sets: 5 }] }).status).toBe("applied");
    expect(squat().scheme).toBe("5 × " + reps);
  });
});

describe("moving a run", () => {
  const steps = (store: Store, d: string) => planFor(store.db, d)?.steps?.length || 0;
  test("keeps the workout's steps only while its type and miles stay", () => {
    for (const [edit, kept] of [[{}, 3], [{ mi: 5 }, 3], [{ note: "new" }, 3], [{ mi: 7 }, 0], [{ type: "easy" }, 0]] as const) {
      const store = fresh();
      apply(store, [{ op: "run", date: WED, moveTo: THU, edit }]);
      expect([edit, steps(store, THU)]).toEqual([edit, kept]);
    }
    const store = fresh();
    expect(moveRun(store, WED, THU, { mi: 8 })).toBe(true); // the run sheet's own way
    expect([planFor(store.db, THU)!.mi, steps(store, THU)]).toEqual([8, 0]);
    expect(moveRun(store, THU, THU, { note: "same day" })).toBe(true);
    expect(planFor(store.db, THU)).toMatchObject({ mi: 8, note: "same day" });
  });
  test("onto another run: they trade places, both are on the card, and no miles are lost", () => {
    const store = fresh(), change: Change[] = [{ op: "run", date: WED, moveTo: FRI }];
    expect(lines(store, change)).toEqual([
      { area: "run", label: "Wed, Jan 6", from: "Cruise intervals 5 mi", to: "Easy 5 mi" }, { area: "run", label: "Fri, Jan 8", from: "Easy 5 mi", to: "Cruise intervals 5 mi" },
    ]);
    const before = miles(store.db, MON), undo = apply(store, change);
    expect(types(store.db, MON)).toEqual(["-", "-", "easy", "-", "tempo", "long", "-"]);
    expect(steps(store, FRI)).toBe(3);
    expect(miles(store.db, MON)).toBe(before);
    undoChanges(store, undo);
    expect(types(store.db, MON)).toEqual(["-", "-", "tempo", "-", "easy", "long", "-"]);
  });
  test("never onto race day, and never off it", () => {
    const store = fresh(), before = clone(store.db.runPlan), race = "2027-03-07";
    expect(refusal(store, [{ op: "run", date: "2027-03-05", moveTo: race }])).toMatch(/is race day/);
    expect(moveRun(store, "2027-03-05", race)).toBe(false);
    expect(moveRun(store, MON, TUE)).toBe(false); // nothing there to move
    expect(store.db.runPlan).toEqual(before);
    expect(planFor(store.db, race)?.type).toBe("race");
  });
});

describe("the lifts the Coach quotes", () => {
  test("are what the set logger opens with, for every exercise of the next 7 days", () => {
    const at = (lift: string, d: string, sets: [number, number][]) => sets.map(([wt, reps], i) => ({ lift, wt, reps, d, ts: i + 1 }));
    const store = fresh({ lifts: [...at("Back Squat", "2026-12-28", [[295, 4], [295, 4], [285, 5]]), ...at("Bench", "2026-12-29", [[185, 5], [185, 5], [185, 5]])] });
    const week = next7Days(store, MON);
    for (const day of week) {
      if (!day.exercises) continue;
      const session = sessionFor(store.db, day.date).exercises;
      expect(day.exercises).toHaveLength(session.length);
      session.forEach((x, i) => {
        for (let n = 0; n < x.target; n++) {
          const { wt } = prefill(store.db, x, day.date, n);
          if (wt) expect(day.exercises![i]).toContain(wt + " lb");
        }
      });
    }
    expect(week[0].exercises![0]).toBe("Back Squat 2 × 4 @ 295 lb, 1 × 5 @ 285 lb");
    expect(week[1].exercises!.find((x) => x.startsWith("Bench "))).toMatch(/× 5 @ 185 lb$/);
    expect(week.map((d) => d.date)).toEqual(Array.from({ length: 7 }, (_, i) => addDays(MON, i)));
    expect(week[6].date).toBe(SUN);
  });
  test("follow a planned weight for one day, and one the program set since", () => {
    const store = fresh({ lifts: [1, 2, 3].map((i) => ({ lift: "Bench", wt: 185, reps: 5, d: "2026-12-29", ts: i })) });
    const bench = () => next7Days(store, MON)[1].exercises!.find((x) => x.startsWith("Bench "));
    const undo = apply(store, [{ op: "lift", date: TUE, wt: { Bench: 190 } }]);
    expect(bench()).toContain("@ 190 lb");
    undoChanges(store, undo);
    expect(bench()).toContain("@ 185 lb");
    apply(store, [{ op: "program", id: "push", edits: [{ action: "set", exercise: "Bench", wt: 200 }] }]);
    expect(bench()).toContain("@ 200 lb");
  });
});
