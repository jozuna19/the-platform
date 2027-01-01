// Deleting, restoring and editing one logged set: the document, the card, and every number worked out from it.
import { describe, expect, test } from "vitest";
import type { Store } from "../src/data/store";
import { Sync } from "../src/data/sync";
import type { Doc } from "../src/data/types";
import { muscleStatus } from "../src/domain/muscles";
import {
  addExercise, bestWeight, deleteSet, editSet, isDayDone, logSet, MAX_REPS, MAX_WT, prefill, priorityVolume, progressionCue, readSet, removeExercise,
  restoreSet, sessionFor, setsOn, setsSummary, toggleFinished, undoSet,
} from "../src/domain/training";
import { clone, localStore } from "./pr3-helpers";

const TUE = "2026-12-29", BENCH = "Incline DB Press"; // the default Push day: 3 × 8
let clock = 5_000_000;
function log(store: Store, sets: [number, number][], name = BENCH, day = TUE) {
  for (const [wt, reps] of sets) logSet(store, day, name, wt, reps, (clock += 60_000));
}
function device(sets: [number, number][], name = BENCH) { const s = localStore(); log(s, sets, name); return s; }
const card = (db: Doc, name = BENCH) => sessionFor(db, TUE).exercises.find((x) => x.name === name);
const values = (db: Doc, name = BENCH) => setsOn(db, name, TUE).map((x) => [x.wt, x.reps]);
const chest = (db: Doc) => priorityVolume(db, TUE).find((r) => r.key === "upperChest")!.sets;
const nth = (db: Doc, i: number, name = BENCH) => setsOn(db, name, TUE)[i];
const merged = (base: Doc | null, a: Doc, b: Doc) => [Sync.reconcile(base, a, b, null).doc, Sync.reconcile(base, b, a, null).doc];

describe("deleting one set", () => {
  test("removes just that set and leaves the others, in order", () => {
    const store = device([[70, 8], [75, 8], [80, 6]]);
    expect(deleteSet(store, nth(store.db, 1))).not.toBeNull();
    expect(values(store.db)).toEqual([[70, 8], [80, 6]]);
    expect(card(store.db)).toMatchObject({ done: 2, target: 3 });
  });
  test("of two sets with the same weight and reps, exactly the one tapped goes", () => {
    const store = device([[70, 8], [70, 8]]);
    const [first, second] = setsOn(store.db, BENCH, TUE);
    deleteSet(store, first);
    expect(setsOn(store.db, BENCH, TUE).map((x) => x.id)).toEqual([second.id]);
  });
  test("the last set takes the exercise with it, and the rest of the day stays", () => {
    const store = device([[70, 8]]);
    log(store, [[195, 6]], "Bench");
    deleteSet(store, nth(store.db, 0));
    expect(card(store.db)).toBeUndefined();
    expect(values(store.db, "Bench")).toEqual([[195, 6]]);
    expect(card(store.db, "Bench")).toMatchObject({ done: 1 });
  });
  test("the day's only set leaves an empty session, not a fresh draft", () => {
    const store = localStore();
    addExercise(store, "2026-12-30", "Bench", "3 × 6", "push"); // a run day: just this exercise
    log(store, [[195, 6]], "Bench", "2026-12-30");
    deleteSet(store, store.db.lifts[0]);
    expect(sessionFor(store.db, "2026-12-30")).toMatchObject({ exercises: [], draft: false });
  });
  test("the exercise stays while another set of it is in that day's log, or old checkmarks are on it", () => {
    const store = device([[70, 8]]);
    store.update((db) => { db.lifts.push({ lift: BENCH, wt: 50, reps: 12, d: TUE, ts: store.stamp() }); }); // the Strength log
    deleteSet(store, nth(store.db, 0));
    expect(card(store.db)).toMatchObject({ done: 0 });
    const old = localStore({ log: { [TUE]: { kind: "push", exercises: [{ name: BENCH, scheme: "3 × 8", target: 3, done: 2 }] } } });
    log(old, [[70, 8]]);
    deleteSet(old, old.db.lifts[0]);
    expect(card(old.db)).toMatchObject({ done: 2 });
  });
  test("a set logged past the program doesn't leave its extra slot behind", () => {
    const store = device([[70, 8], [70, 8], [70, 8], [70, 8]]);
    expect(card(store.db)).toMatchObject({ done: 4, target: 4 });
    deleteSet(store, nth(store.db, 3));
    expect(card(store.db)).toMatchObject({ done: 3, target: 3 });
    log(store, [[70, 8]]);
    undoSet(store, TUE, BENCH);
    expect(card(store.db)).toMatchObject({ done: 3, target: 3 });
  });
  test("finds the set after another device edited it, and says so when it is already gone", () => {
    const store = device([[70, 8], [75, 8]]);
    const drawn = clone(nth(store.db, 0));
    editSet(store, drawn, 72.5, 8);
    expect(deleteSet(store, drawn)).not.toBeNull();
    expect(values(store.db)).toEqual([[75, 8]]);
    expect(deleteSet(store, drawn)).toBeNull();
    expect(values(store.db)).toEqual([[75, 8]]);
  });
});

describe("Undo", () => {
  test("puts back the same set, in its place, with its tombstones cleared and the day as it was", () => {
    const store = device([[70, 8], [75, 8], [80, 6]]);
    toggleFinished(store, TUE);
    const before = clone(store.db);
    const gone = deleteSet(store, nth(store.db, 1))!;
    expect(Object.keys(store.db.meta.deleted).filter((k) => k.startsWith("lifts|"))).toHaveLength(2);
    expect(isDayDone(store.db, TUE)).toBe(false);
    expect(restoreSet(store, gone)).toBe(true);
    expect(store.db.meta.deleted).toEqual({});
    expect(store.db.lifts.map(({ rev: _, ...x }) => x)).toEqual(before.lifts);
    expect(store.db.log).toEqual(before.log);
  });
  test("brings the exercise back with its last set", () => {
    const store = device([[70, 8]]);
    const names = sessionFor(store.db, TUE).exercises.map((x) => x.name);
    restoreSet(store, deleteSet(store, nth(store.db, 0))!);
    expect(sessionFor(store.db, TUE).exercises.map((x) => x.name)).toEqual(names);
    expect(card(store.db)).toMatchObject({ done: 1, target: 3 });
    expect(store.db.meta.deleted).toEqual({});
  });
  test("keeps a set logged in between, and a second Undo adds nothing", () => {
    const store = device([[70, 8], [75, 8]]);
    const gone = deleteSet(store, nth(store.db, 0))!;
    log(store, [[80, 6]]);
    expect(restoreSet(store, gone)).toBe(true);
    expect(restoreSet(store, gone)).toBe(false);
    expect(values(store.db)).toEqual([[70, 8], [75, 8], [80, 6]]);
    expect(card(store.db)).toMatchObject({ done: 3 });
  });
  test("works for a Strength log set that has no id", () => {
    const store = localStore({ lifts: [{ lift: "Deadlift", wt: 405, reps: 3, d: TUE, ts: 5 }, { lift: "Row", wt: 155, reps: 8, d: TUE, ts: 6 }] });
    const gone = deleteSet(store, store.db.lifts[0])!;
    expect(store.db.lifts.map((x) => x.lift)).toEqual(["Row"]);
    restoreSet(store, gone);
    expect(store.db.lifts.map((x) => x.lift)).toEqual(["Deadlift", "Row"]);
    expect(store.db.meta.deleted).toEqual({});
  });
});

describe("across devices", () => {
  test("a stale device never brings a deleted set back", () => {
    const phone = device([[70, 8], [75, 8], [80, 6]]), stale = clone(phone.db);
    deleteSet(phone, nth(phone.db, 1));
    for (const base of [stale, null]) for (const doc of merged(base, phone.db, stale)) {
      expect(values(doc)).toEqual([[70, 8], [80, 6]]);
      expect(card(doc)).toMatchObject({ done: 2 });
      expect(chest(doc)).toBe(2);
    }
  });
  test("nor an exercise deleted by its last set, or removed whole with all its sets", () => {
    for (const remove of [(s: Store) => void deleteSet(s, nth(s.db, 0)), (s: Store) => void removeExercise(s, TUE, BENCH)]) {
      const phone = device([[70, 8]]), stale = clone(phone.db);
      remove(phone);
      for (const base of [stale, null]) for (const doc of merged(base, phone.db, stale)) {
        expect(values(doc)).toEqual([]);
        expect(card(doc)).toBeUndefined();
        expect(chest(doc)).toBe(0);
      }
    }
  });
  test("Undo after the delete already synced: the set and its exercise come back on every device and stay", () => {
    const phone = device([[70, 8]]), before = clone(phone.db);
    const gone = deleteSet(phone, nth(phone.db, 0))!;
    const cloud = Sync.reconcile(before, phone.db, before, null).doc;
    expect(values(cloud)).toEqual([]);
    restoreSet(phone, gone);
    const [after] = merged(cloud, phone.db, cloud);
    for (const doc of [after, ...merged(before, before, after), ...merged(null, cloud, after)]) {
      expect(values(doc)).toEqual([[70, 8]]);
      expect(card(doc)).toMatchObject({ done: 1 });
    }
  });
  test("an edit reaches a stale device as one set, never two", () => {
    const phone = device([[70, 8], [75, 8]]), stale = clone(phone.db);
    editSet(phone, nth(phone.db, 0), 72.5, 9);
    for (const base of [stale, null]) for (const doc of merged(base, phone.db, stale)) {
      expect(values(doc)).toEqual([[72.5, 9], [75, 8]]);
      expect(card(doc)).toMatchObject({ done: 2 });
    }
  });
});

describe("editing a set", () => {
  test("changes weight, reps or both, keeping its id, time and place", () => {
    const store = device([[70, 8], [75, 8]]);
    const { id, ts } = nth(store.db, 0);
    expect(editSet(store, nth(store.db, 0), 72.5, 8)).toBe(true);
    expect(editSet(store, nth(store.db, 0), 72.5, 10)).toBe(true);
    expect(values(store.db)).toEqual([[72.5, 10], [75, 8]]);
    expect(nth(store.db, 0)).toMatchObject({ id, ts });
    expect(card(store.db)).toMatchObject({ done: 2 });
  });
  test.each([
    ["70", "8", { wt: 70, reps: 8 }], ["72.5", "8", { wt: 72.5, reps: 8 }], ["0", "12", { wt: 0, reps: 12 }], ["70.126", "8", { wt: 70.13, reps: 8 }],
    [String(MAX_WT), String(MAX_REPS), { wt: MAX_WT, reps: MAX_REPS }],
    ["", "8", null], ["70", "", null], ["-5", "8", null], ["70", "0", null], ["70", "-3", null], ["70", "8.5", null],
    ["abc", "8", null], ["Infinity", "8", null], [String(MAX_WT + 1), "8", null], ["70", String(MAX_REPS + 1), null],
  ])("typed %s lb × %s reads as %o", (wt, reps, want) => {
    expect(readSet(wt, reps)).toEqual(want);
  });
  test("a value that can't be a set is refused and changes nothing", () => {
    const store = device([[70, 8]]), before = clone(store.db);
    for (const [wt, reps] of [[-1, 8], [70, 0], [70, 7.5], [NaN, 8], [MAX_WT + 1, 8], [70, Infinity]]) expect(editSet(store, nth(store.db, 0), wt, reps)).toBe(false);
    expect(store.db).toEqual(before);
  });
});

describe("everything is worked out again", () => {
  const top: [number, number][] = [[70, 8], [70, 8], [70, 8]];
  const cue = (db: Doc) => progressionCue(db, card(db)!, TUE)!;

  test("priority volume, the muscle counts and the day's totals follow a delete and its Undo", () => {
    const store = device(top);
    const counts = () => [chest(store.db), muscleStatus(store.db, "upperChest", TUE).sets, setsSummary(store.db, TUE).done, card(store.db)?.done];
    expect(counts()).toEqual([3, 3, 3, 3]);
    const gone = deleteSet(store, nth(store.db, 0))!;
    expect(counts()).toEqual([2, 2, 2, 2]);
    restoreSet(store, gone);
    expect(counts()).toEqual([3, 3, 3, 3]);
  });
  test("the best weight follows a delete, an Undo and an edit", () => {
    const store = device([[70, 8], [90, 5]]);
    expect(bestWeight(store.db, BENCH)).toBe(90);
    const gone = deleteSet(store, nth(store.db, 1))!;
    expect(bestWeight(store.db, BENCH)).toBe(70);
    restoreSet(store, gone);
    expect(bestWeight(store.db, BENCH)).toBe(90);
    editSet(store, nth(store.db, 1), 80, 5);
    expect(bestWeight(store.db, BENCH)).toBe(80);
    log(store, [[85, 5]]);
    deleteSet(store, nth(store.db, 2));
    expect(logSet(store, TUE, BENCH, 82.5, 5, (clock += 60_000)).pr).toBe(true); // 85 no longer counts
  });
  test("Ready to progress comes and goes with the sets", () => {
    const store = device(top);
    expect(cue(store.db).kind).toBe("progress");
    const gone = deleteSet(store, nth(store.db, 2))!;
    expect(cue(store.db)).toMatchObject({ kind: "build", text: "Keep going — 2 of 3 sets logged" });
    restoreSet(store, gone);
    expect(cue(store.db).kind).toBe("progress");
    editSet(store, nth(store.db, 0), 70, 6);
    expect(cue(store.db).kind).toBe("hold");
    editSet(store, nth(store.db, 0), 70, 8);
    expect(cue(store.db).kind).toBe("progress");
  });
  test("deleting a stray fourth set leaves a full session ready to progress", () => {
    const store = device([...top, [70, 3]]);
    expect(cue(store.db).kind).toBe("hold");
    deleteSet(store, nth(store.db, 3));
    expect(cue(store.db).kind).toBe("progress");
  });
  test("the next set pre-fills from what is left", () => {
    const store = device([[70, 8], [95, 8]]);
    deleteSet(store, nth(store.db, 1));
    expect(prefill(store.db, card(store.db)!, TUE, 1)).toMatchObject({ wt: 70, reps: 8, source: "today" });
  });
});
