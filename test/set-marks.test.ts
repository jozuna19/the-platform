// Warm-up sets and RPE: what they count toward, logging, editing and deleting them, and how they sync.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Store } from "../src/data/store";
import type { Doc, Lift } from "../src/data/types";
import { chatContext } from "../src/domain/coach";
import { muscleStatus } from "../src/domain/muscles";
import {
  bestWeight, deleteSet, editSet, isDayDone, lastSets, logLoose, logSet, prefill, priorityVolume, progressionCue, removeExercise, restoreSet, RPES,
  sessionFor, setKind, setsOn, setsSummary, undoSet, warmupsOn, workingSetsOn,
} from "../src/domain/training";
import { merge } from "./plan-helpers";
import { clone, doc, localStore } from "./pr3-helpers";

const TUE = "2027-01-05", NEXT = "2027-01-12", NAME = "Incline DB Press";
let clock = Date.parse(TUE + "T18:00:00-05:00");
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime((clock += 3_600_000)); });
afterEach(() => { vi.useRealTimers(); });
const later = (ms = 60_000) => vi.advanceTimersByTime(ms);

const fresh = () => { const s = localStore(); setKind(s, TUE, "push"); return s; };
const log = (s: Store, wt: number, reps: number, marks = {}, name = NAME, d = TUE) => { later(); return logSet(s, d, name, wt, reps, Date.now(), marks); };
const card = (db: Doc, name = NAME, d = TUE) => sessionFor(db, d).exercises.find((x) => x.name === name)!;
const marks = (db: Doc) => setsOn(db, NAME, TUE).map((x) => [x.wt, x.reps, x.warm ?? false, x.rpe ?? null]);

describe("logging", () => {
  test("a warm-up is stored but isn't one of the card's sets", () => {
    const s = fresh(), target = card(s.db).target;
    log(s, 40, 10, { warm: true });
    expect(marks(s.db)).toEqual([[40, 10, true, null]]);
    expect([card(s.db).done, card(s.db).target]).toEqual([0, target]);
    log(s, 70, 8, { rpe: 8.5 });
    expect(marks(s.db)).toEqual([[40, 10, true, null], [70, 8, false, 8.5]]);
    expect(card(s.db).done).toBe(1);
  });
  test("a set without marks is stored as before, with no new fields", () => {
    const s = fresh();
    log(s, 70, 8);
    expect(Object.keys(s.db.lifts[0]).sort()).toEqual(["d", "id", "lift", "reps", "ts", "wt"]);
  });
  test("RPE is 1 to 10 in halves; anything else isn't recorded", () => {
    expect([RPES[0], RPES[1], RPES[RPES.length - 1], RPES.length]).toEqual([10, 9.5, 1, 19]);
    for (const rpe of [0, 0.5, 10.5, 7.3, NaN]) {
      const s = fresh();
      log(s, 70, 8, { rpe });
      expect(s.db.lifts[0]).not.toHaveProperty("rpe");
    }
  });
  test("a heavy warm-up is no PR, and doesn't hide the next real one", () => {
    const s = fresh();
    log(s, 70, 8);
    expect(log(s, 100, 1, { warm: true }).pr).toBe(false);
    expect(log(s, 75, 8).pr).toBe(true);
    expect(bestWeight(s.db, NAME)).toBe(75);
  });
  test("the Strength log form takes both marks", () => {
    const s = fresh();
    expect(logLoose(s, TUE, "Deadlift", 405, 3, { rpe: 9 }).pr).toBe(false);
    later();
    expect(logLoose(s, TUE, "Deadlift", 455, 1, { warm: true }).pr).toBe(false);
    expect(s.db.lifts.map((x) => [x.wt, x.warm ?? false, x.rpe ?? null, x.id ?? null])).toEqual([[405, false, 9, null], [455, true, null, null]]);
  });
});

describe("warm-ups count toward nothing", () => {
  test("volume, muscle sets, last session, prefill and the day being done", () => {
    const s = fresh(), before = priorityVolume(s.db, TUE), muscle = muscleStatus(s.db, "upperChest", TUE).sets;
    for (let i = 0; i < 6; i++) log(s, 100, 12, { warm: true });
    expect(priorityVolume(s.db, TUE).map((r) => r.sets)).toEqual(before.map((r) => r.sets));
    expect(muscleStatus(s.db, "upperChest", TUE).sets).toBe(muscle);
    expect(lastSets(s.db, NAME, NEXT)).toBeNull();
    expect(prefill(s.db, card(s.db), TUE, 0).source).not.toBe("today");
    expect([isDayDone(s.db, TUE), setsSummary(s.db, TUE).done]).toEqual([false, 0]);
  });
  test("Ready to progress looks at working sets only, both ways", () => {
    const s = fresh(), ex = { name: NAME, scheme: "3 × 8", target: 3 };
    for (let i = 0; i < 3; i++) log(s, 40, 12, { warm: true });
    expect(progressionCue(s.db, ex, TUE)!.kind).toBe("none");
    log(s, 70, 8); log(s, 70, 8);
    expect(progressionCue(s.db, ex, TUE)!.kind).toBe("build"); // 2 of 3, whatever was warmed up
    log(s, 70, 8);
    log(s, 30, 3, { warm: true }); // light and short: no reason to hold
    expect(progressionCue(s.db, ex, TUE)!.kind).toBe("progress");
    expect(progressionCue(s.db, ex, NEXT)!.kind).toBe("progress");
  });
  test("the coach is told which sets were warm-ups, and the RPE", () => {
    const s = fresh();
    log(s, 40, 10, { warm: true });
    log(s, 70, 8, { rpe: 8 });
    expect(chatContext(s, TUE).recentLifts).toEqual([NAME + " 40x10 (warm-up)", NAME + " 70x8 RPE 8"]);
  });
});

describe("editing and deleting", () => {
  test("marks change in place; what is left out stays", () => {
    const s = fresh();
    log(s, 70, 8, { rpe: 8 });
    const id = s.db.lifts[0].id;
    editSet(s, s.db.lifts[0], 72.5, 8);
    expect(marks(s.db)).toEqual([[72.5, 8, false, 8]]);
    editSet(s, s.db.lifts[0], 72.5, 8, { rpe: null });
    expect(s.db.lifts[0]).not.toHaveProperty("rpe");
    expect(s.db.lifts[0].id).toBe(id);
  });
  test("marking a set as a warm-up takes it off the card's count; unmarking puts it back", () => {
    const s = fresh(), target = card(s.db).target;
    log(s, 40, 10); log(s, 70, 8);
    editSet(s, s.db.lifts[0], 40, 10, { warm: true });
    expect([card(s.db).done, workingSetsOn(s.db, NAME, TUE).length, warmupsOn(s.db, NAME, TUE).length]).toEqual([1, 1, 1]);
    editSet(s, setsOn(s.db, NAME, TUE)[0], 40, 10, { warm: false });
    expect([card(s.db).done, card(s.db).target]).toEqual([2, target]);
  });
  test("deleting a warm-up leaves the count alone; Undo puts it back as a warm-up", () => {
    const s = fresh();
    log(s, 40, 10, { warm: true }); log(s, 70, 8);
    const gone = deleteSet(s, warmupsOn(s.db, NAME, TUE)[0])!;
    expect([marks(s.db), card(s.db).done]).toEqual([[[70, 8, false, null]], 1]);
    restoreSet(s, gone);
    expect([marks(s.db), card(s.db).done]).toEqual([[[40, 10, true, null], [70, 8, false, null]], 1]);
  });
  test("deleting the only working set keeps the card while a warm-up is on it", () => {
    const s = fresh();
    log(s, 40, 10, { warm: true }); log(s, 70, 8);
    deleteSet(s, workingSetsOn(s.db, NAME, TUE)[0]);
    expect([card(s.db).done, marks(s.db)]).toEqual([0, [[40, 10, true, null]]]);
  });
  test("undo set takes the last one logged, whichever kind", () => {
    const s = fresh();
    log(s, 70, 8); log(s, 40, 10, { warm: true });
    undoSet(s, TUE, NAME);
    expect([marks(s.db), card(s.db).done]).toEqual([[[70, 8, false, null]], 1]);
    undoSet(s, TUE, NAME);
    expect([marks(s.db), card(s.db).done]).toEqual([[], 0]);
  });
  test("removing the exercise removes its warm-ups too; changing the day type keeps an exercise with one", () => {
    const s = fresh();
    log(s, 40, 10, { warm: true });
    setKind(s, TUE, "pull");
    expect(card(s.db)).toBeTruthy();
    expect(removeExercise(s, TUE, NAME)).toBe(1);
    expect(s.db.lifts).toEqual([]);
  });
});

/* two devices that start from the same synced copy */
function devices(base: Doc) {
  const a = localStore(clone(base)), b = localStore(clone(base));
  const sync = () => { const out = [merge(base, a.db, b.db), merge(base, b.db, a.db)]; expect(marks(out[0])).toEqual(marks(out[1])); return out[0]; };
  return { a, b, sync };
}

describe("sync", () => {
  test("marks reach the other device, and both devices' sets count", () => {
    const { a, b, sync } = devices(fresh().db);
    log(a, 40, 10, { warm: true });
    log(b, 70, 8, { rpe: 9 });
    const out = sync();
    expect(marks(out)).toEqual([[40, 10, true, null], [70, 8, false, 9]]);
    expect(card(out).done).toBe(1);
  });
  test("a mark taken off stays off, with an id and without", () => {
    for (const loose of [false, true]) {
      const s = fresh();
      if (loose) logLoose(s, TUE, NAME, 40, 10, { warm: true, rpe: 6 }); else log(s, 40, 10, { warm: true, rpe: 6 });
      const { a, sync } = devices(clone(s.db));
      later();
      editSet(a, a.db.lifts[0], 40, 10, { warm: false, rpe: null });
      expect(marks(sync())).toEqual([[40, 10, false, null]]);
      // and a device with no base copy, which can't tell who changed what, agrees
      expect(marks(merge(null, s.db, a.db))).toEqual([[40, 10, false, null]]);
    }
  });
  test("the later edit of the marks wins", () => {
    const s = fresh();
    log(s, 70, 8);
    const { a, b, sync } = devices(clone(s.db));
    later(); editSet(a, a.db.lifts[0], 70, 8, { rpe: 7 });
    later(); editSet(b, b.db.lifts[0], 70, 8, { rpe: 9 });
    expect(marks(sync())).toEqual([[70, 8, false, 9]]);
  });
  test("a deleted set doesn't come back because an old copy still has it, marked or not", () => {
    const s = fresh();
    log(s, 40, 10, { warm: true, rpe: 5 }); log(s, 70, 8, { rpe: 8 });
    const { a, b, sync } = devices(clone(s.db));
    later(); log(b, 75, 6);
    deleteSet(a, warmupsOn(a.db, NAME, TUE)[0]);
    deleteSet(a, workingSetsOn(a.db, NAME, TUE)[0]);
    const out = sync();
    expect(marks(out)).toEqual([[75, 6, false, null]]);
    expect(card(out).done).toBe(1);
    expect(marks(merge(null, s.db, out))).toEqual([[75, 6, false, null]]); // a phone that was offline the whole time
  });
  test("a set marked as a warm-up before it was deleted stays deleted too", () => {
    const s = fresh();
    log(s, 40, 10); log(s, 70, 8);
    const old = clone(s.db);
    editSet(s, s.db.lifts[0], 40, 10, { warm: true });
    deleteSet(s, warmupsOn(s.db, NAME, TUE)[0]);
    expect(marks(merge(null, old, s.db))).toEqual([[70, 8, false, null]]);
  });
});

describe("documents from before", () => {
  const old: Lift[] = [{ lift: NAME, wt: 70, reps: 8, d: TUE, ts: 1_700_000_000_000 }, { lift: NAME, wt: 75, reps: 6, d: TUE, ts: 1_700_000_060_000, id: "s1" }];
  test("old sets load unchanged and count as working sets", () => {
    const db = doc({ lifts: old });
    expect(db.lifts).toEqual(old);
    expect(workingSetsOn(db, NAME, TUE)).toHaveLength(2);
    expect(bestWeight(db, NAME)).toBe(75);
  });
  test("unreadable marks are dropped and the set is kept", () => {
    const bad = [["warm", "yes"], ["warm", false], ["warm", 1], ["rpe", "8"], ["rpe", 11], ["rpe", 7.25], ["rpe", null]];
    for (const [k, v] of bad) expect(doc({ lifts: [{ ...old[1], [k as string]: v }] }).lifts).toEqual([old[1]]);
    expect(doc({ lifts: [{ ...old[1], warm: true, rpe: 7.5 }] }).lifts).toEqual([{ ...old[1], warm: true, rpe: 7.5 }]);
  });
});
