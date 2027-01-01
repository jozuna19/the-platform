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
/* a day from before sets had ids, with n of its 3 sets logged and counted */
const old = (n: number) => localStore(doc({
  lifts: Array.from({ length: n }, (_, i) => ({ lift: NAME, wt: 70, reps: 8, d: TUE, ts: 1000 + i })),
  log: { [TUE]: { kind: "push", exercises: [{ name: NAME, scheme: "3 × 8", target: 3, done: n, ts: 1 }] } },
}));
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
  test("undo set takes back a warm-up without an id too, and says what it did", () => {
    const s = fresh();
    logLoose(s, TUE, NAME, 40, 10, { warm: true });
    expect([undoSet(s, TUE, NAME), marks(s.db)]).toEqual(["removed", []]);
    expect(undoSet(s, TUE, NAME)).toBeNull();
    // a day still on the program, nothing written for it yet: its card shows the warm-up, so undo works there
    const plain = localStore();
    logLoose(plain, TUE, NAME, 40, 10, { warm: true });
    expect([plain.db.log[TUE], undoSet(plain, TUE, NAME), plain.db.lifts]).toEqual([undefined, "removed", []]);
  });
  test("undo set on older checkmarks: only the count drops, no set is claimed, and an earlier warm-up waits its turn", () => {
    const s = old(1);
    later(); logLoose(s, TUE, NAME, 40, 10, { warm: true });
    s.db.lifts[1].ts = 1; // warmed up first
    expect([undoSet(s, TUE, NAME), card(s.db).done, s.db.lifts.length]).toEqual(["unchecked", 0, 2]);
    expect([undoSet(s, TUE, NAME), marks(s.db)]).toEqual(["removed", [[70, 8, false, null]]]);
  });
  test("a set without an id gets its place in the count back when the mark comes off, through edits and a sync", () => {
    const s = old(2);
    const set = () => s.db.lifts[0];
    const before = clone(s.db);
    later(); editSet(s, set(), 70, 8, { warm: true });
    expect([card(s.db).done, workingSetsOn(s.db, NAME, TUE).length]).toEqual([1, 1]);
    later(); editSet(s, set(), 65, 8, { rpe: 5 }); // still a warm-up
    const other = localStore(clone(merge(before, before, s.db)));
    expect(card(other.db).done).toBe(1);
    later(); editSet(other, warmupsOn(other.db, NAME, TUE)[0], 65, 8, { warm: false });
    expect([card(other.db).done, card(other.db).target]).toEqual([2, 3]);
    expect(other.db.lifts.some((x) => "counted" in x || "warm" in x)).toBe(false);
  });
  test("a Strength log set the card never counted doesn't join the count by being marked and unmarked", () => {
    const s = fresh();
    for (const warm of [true, false]) {
      logLoose(s, TUE, NAME, 40, 10, { warm });
      const set = () => s.db.lifts[s.db.lifts.length - 1];
      later(); editSet(s, set(), 40, 10, { warm: true });
      later(); editSet(s, set(), 40, 10, { warm: false });
      expect(card(s.db).done).toBe(0);
    }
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

describe("restoring a backup", () => {
  const restore = (s: Store, file: Doc) => { later(); expect(s.importBackup(JSON.stringify(file))).toBe(true); return s.db; };
  test("the file's marks win on a set without an id, and keep winning on the next sync", () => {
    const s = fresh();
    logLoose(s, TUE, NAME, 70, 8, { rpe: 6 });
    const file = clone(s.db);
    later(); editSet(s, s.db.lifts[0], 70, 8, { rpe: 9 });
    const cloud = clone(s.db);
    expect(marks(restore(s, file))).toEqual([[70, 8, false, 6]]);
    expect(marks(merge(cloud, s.db, cloud))).toEqual([[70, 8, false, 6]]);
    expect(marks(merge(null, cloud, s.db))).toEqual([[70, 8, false, 6]]);
  });
  test("a mark the file doesn't have comes off", () => {
    const s = fresh();
    logLoose(s, TUE, NAME, 70, 8);
    const file = clone(s.db);
    later(); editSet(s, s.db.lifts[0], 70, 8, { rpe: 9 });
    expect(marks(restore(s, file))).toEqual([[70, 8, false, null]]);
  });
  test("the card's count follows a warm-up mark the file changes, both ways", () => {
    for (const n of [1, 2]) {
      const s = old(n), plain = clone(s.db);
      later(); editSet(s, s.db.lifts[0], 70, 8, { warm: true });
      const warm = clone(s.db);
      expect([card(restore(s, plain)).done, warmupsOn(s.db, NAME, TUE).length]).toEqual([n, 0]);
      expect([card(restore(s, warm)).done, warmupsOn(s.db, NAME, TUE).length]).toEqual([n - 1, 1]);
    }
  });
  test("a set the file agrees on isn't touched", () => {
    const s = old(1);
    expect(restore(s, clone(s.db)).lifts[0]).not.toHaveProperty("rev");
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
  describe("warm-up marks made on two devices at once: the count is the working sets left, in both merge orders", () => {
    const warm = (s: Store, ts: number, on = true, wt = 70) => { later(); expect(editSet(s, s.db.lifts.find((x) => x.ts === ts)!, wt, 8, { warm: on })).toBe(true); };
    const gone = (s: Store, ts: number) => { later(); expect(deleteSet(s, s.db.lifts.find((x) => x.ts === ts)!)).toBeTruthy(); };
    /* [warm-ups, working sets, done] after every merge: both orders, with the copy they started from and without it,
     * and again once the merged copy meets each device */
    const expectAll = (base: Doc, a: Store, b: Store, want: number[]) => {
      for (const from of [base, null]) for (const [x, y] of [[a.db, b.db], [b.db, a.db]]) {
        const out = merge(from, x, y);
        for (const db of [out, merge(x, x, out), merge(y, out, y), merge(out, out, out)])
          expect([warmupsOn(db, NAME, TUE).length, workingSetsOn(db, NAME, TUE).length, card(db).done]).toEqual(want);
      }
    };
    const start = (base = old(3).db) => ({ base: clone(base), a: localStore(clone(base)), b: localStore(clone(base)) });

    test("a different set without an id on each", () => {
      const { base, a, b } = start();
      warm(a, 1000); warm(b, 1001);
      expect([card(a.db).done, card(b.db).done]).toEqual([2, 2]);
      expectAll(base, a, b, [2, 1, 1]);
    });
    test("the same set on both, or a mark on one device only", () => {
      const { base, a, b } = start();
      warm(a, 1000);
      expectAll(base, a, b, [1, 2, 2]);
      warm(b, 1000);
      expectAll(base, a, b, [1, 2, 2]);
    });
    test("one takes a mark off while the other makes one", () => {
      const s = old(3);
      warm(s, 1000);
      const { base, a, b } = start(s.db);
      warm(a, 1000, false); warm(b, 1001);
      expectAll(base, a, b, [1, 2, 2]);
    });
    test("the weight changes with the mark", () => {
      const { base, a, b } = start();
      warm(a, 1000, true, 40); warm(b, 1001, true, 45);
      expectAll(base, a, b, [2, 1, 1]);
    });
    test("one marks a set the other deletes, whichever came last, or a different one", () => {
      const first = start(), last = start(), other = start();
      gone(first.a, 1000); warm(first.b, 1000); // marked after the delete: it stays, as a warm-up
      expectAll(first.base, first.a, first.b, [1, 2, 2]);
      warm(last.b, 1000); gone(last.a, 1000);
      expectAll(last.base, last.a, last.b, [0, 2, 2]);
      gone(other.a, 1000); warm(other.b, 1001);
      expectAll(other.base, other.a, other.b, [1, 1, 1]);
    });
    test("sets with and without an id on one card", () => {
      const s = old(2);
      log(s, 70, 8);
      const { base, a, b } = start(s.db);
      warm(a, 1000); warm(b, s.db.lifts[2].ts!);
      expectAll(base, a, b, [2, 1, 1]);
    });
    test("sets logged under another name for the exercise", () => {
      const s = localStore(doc({
        lifts: [0, 1, 2].map((i) => ({ lift: "Squat", wt: 275, reps: 6, d: TUE, ts: 1000 + i })),
        log: { [TUE]: { kind: "legs", exercises: [{ name: "Back Squat", scheme: "3 × 6", target: 3, done: 3, ts: 1 }] } },
      }));
      const { base, a, b } = start(s.db);
      warm(a, 1000, true, 275); warm(b, 1001, true, 275);
      for (const out of [merge(base, a.db, b.db), merge(base, b.db, a.db)]) expect([workingSetsOn(out, "Back Squat", TUE).length, card(out, "Back Squat").done]).toEqual([1, 1]);
    });
    test("checkmarks with no set behind them stay, and a Strength log set doesn't add to them", () => {
      const ticks = old(3);
      ticks.db.lifts.length = 0;
      const { base, a, b } = start(ticks.db);
      later(); logLoose(a, TUE, NAME, 70, 8);
      later(); logLoose(b, TUE, NAME, 75, 8);
      for (const out of [merge(base, a.db, b.db), merge(base, b.db, a.db)]) expect(card(out).done).toBe(3);
    });
    /* the card starts with 3 checked off and `behind` sets behind them; each device logs a Strength log set and edits it
     * before they sync. The count is what one device doing both would show. */
    const edits = [
      ["RPE", 0, { rpe: 8 }, 0, [3, 3]], ["weight", 5, {}, 0, [3, 3]],
      ["warm-up mark", 0, { warm: true }, 2, [1, 2]], ["warm-up mark and weight", -20, { warm: true }, 2, [1, 2]],
    ] as const;
    for (const [what, by, mark, warms, want] of edits) for (const [i, behind] of [0, 2].entries()) {
      test(`a Strength log set added on each and its ${what} edited, with ${behind} sets behind 3 checkmarks`, () => {
        const ticks = old(3);
        ticks.db.lifts.length = behind;
        const { base, a, b } = start(ticks.db), one = localStore(clone(base));
        const add = (s: Store, wt: number) => {
          later(); logLoose(s, TUE, NAME, wt, 8);
          later(); expect(editSet(s, s.db.lifts[s.db.lifts.length - 1], wt + by, 8, mark)).toBe(true);
        };
        add(a, 75); add(b, 80); add(one, 75); add(one, 80);
        expect(card(one.db).done).toBe(want[i]);
        expectAll(base, a, b, [warms, behind + 2 - warms, want[i]]);
      });
    }
    /* the same, but each device takes its set away again: the sets stay gone, and so does every checkmark that went with one */
    const last = (s: Store) => s.db.lifts[s.db.lifts.length - 1];
    const ticked = (behind: number) => { const s = old(3); s.db.lifts.length = behind; return start(s.db); };
    const change = (s: Store, wt: number, marks = {}) => { later(); expect(editSet(s, last(s), wt, 8, marks)).toBe(true); };
    const drop = (s: Store) => { later(); expect(deleteSet(s, last(s))).toBeTruthy(); };
    const ways: [string, (s: Store) => void][] = [
      ["deleted", drop],
      ["edited and deleted", (s) => { change(s, 60); drop(s); }],
      ["marked as a warm-up and deleted", (s) => { change(s, 40, { warm: true }); drop(s); }],
      ["marked as a warm-up and taken back with undo set", (s) => { change(s, 40, { warm: true }); later(); expect(undoSet(s, TUE, NAME)).toBe("removed"); }],
    ];
    for (const [what, away] of ways) for (const [behind, want] of [[0, 1], [2, 2]]) {
      test(`a Strength log set added on each and ${what}, with ${behind} sets behind 3 checkmarks`, () => {
        const { base, a, b } = ticked(behind), one = localStore(clone(base));
        const add = (s: Store, wt: number) => { later(); logLoose(s, TUE, NAME, wt, 8); away(s); };
        add(a, 75); add(b, 80); add(one, 75); add(one, 80);
        expect([card(a.db).done, card(b.db).done, card(one.db).done]).toEqual([2, 2, want]);
        expectAll(base, a, b, [0, behind, want]);
      });
    }
    test("a Strength log warm-up added and deleted on each takes nothing off", () => {
      const { base, a, b } = ticked(0);
      for (const s of [a, b]) { later(); logLoose(s, TUE, NAME, 40, 10, { warm: true }); drop(s); }
      expectAll(base, a, b, [0, 0, 3]);
    });
    test("a Strength log set deleted on one and kept on the other: one checkmark off", () => {
      const { base, a, b } = ticked(0);
      later(); logLoose(a, TUE, NAME, 75, 8); drop(a);
      later(); logLoose(b, TUE, NAME, 80, 8);
      expectAll(base, a, b, [0, 1, 2]);
    });
    test("a delete that was undone takes nothing off, even when the cloud saw the delete", () => {
      const { base, a, b } = ticked(0);
      later(); logLoose(a, TUE, NAME, 75, 8);
      later(); const undo = deleteSet(a, last(a))!, cloud = clone(a.db);
      later(); expect(restoreSet(a, undo)).toBe(true);
      const synced = localStore(clone(merge(cloud, a.db, cloud)));
      later(); logLoose(b, TUE, NAME, 80, 8); drop(b);
      expect(card(synced.db).done).toBe(3);
      expectAll(base, synced, b, [0, 1, 2]);
    });
    test("restoring a backup from before the set was added and deleted brings its count back", () => {
      const { base, a } = ticked(0);
      later(); logLoose(a, TUE, NAME, 75, 8); drop(a);
      later(); expect(a.importBackup(JSON.stringify(base))).toBe(true);
      expect([card(a.db).done, a.db.lifts]).toEqual([3, []]);
    });
    /* "undo set" on a set without an id clears a checkmark and leaves the set, so the count is below its sets */
    const undo = (s: Store) => { later(); expect(undoSet(s, TUE, NAME)).toBe("unchecked"); };
    const undoThenLog = (s: Store) => { undo(s); log(s, 75, 6); };
    const others: [string, (s: Store) => void, number][] = [["deletes", (s) => gone(s, 1000), 0], ["marks as a warm-up", (s) => warm(s, 1000), 1]];
    for (const [what, other, warms] of others) for (const undoFirst of [true, false]) {
      test(`a checkmark taken back and a new set logged on one, while the other ${what} the old set ${undoFirst ? "after" : "before"} that: the new set counts`, () => {
        const { base, a, b } = start(old(1).db);
        if (undoFirst) { undoThenLog(a); other(b); } else { other(b); undoThenLog(a); }
        expectAll(base, a, b, [warms, 1, 1]);
        for (const [x, y] of [[a.db, b.db], [b.db, a.db]]) expect(workingSetsOn(merge(base, x, y), NAME, TUE).map((z) => z.wt)).toEqual([75]);
      });
    }
    for (const [behind, undos] of [[1, 1], [2, 2]]) {
      test(`a checkmark taken back after a Strength log set was added and deleted stays off on an idle device, with ${behind} sets behind ${behind + 1} checkmarks`, () => {
        const s = old(behind + 1);
        s.db.lifts.length = behind;
        const { base, a, b } = start(s.db);
        let cloud = clone(base);
        const sync = () => { const next = clone(merge(cloud, a.db, cloud)); expect(card(next).done).toBe(card(a.db).done); cloud = next; };
        later(); logLoose(a, TUE, NAME, 75, 8); sync();
        drop(a); sync();
        for (let i = 0; i < undos; i++) { undo(a); sync(); }
        expect(card(cloud).done).toBe(0);
        expectAll(base, a, b, [0, behind, 0]);
        expectAll(base, localStore(clone(cloud)), b, [0, behind, 0]);
      });
    }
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
