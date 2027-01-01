// Two devices and one exercise: its last set is deleted on one while the other logs a set of it. Also the weight the
// plan sets for next time, which fixing a typo in an old session must not cancel.
import { describe, expect, test } from "vitest";
import type { Store } from "../src/data/store";
import type { Doc } from "../src/data/types";
import { addExercise, deleteSet, editSet, logSet, prefill, priorityVolume, sessionFor, setsOn } from "../src/domain/training";
import { merge } from "./plan-helpers";
import { clone, localStore } from "./pr3-helpers";

const TUE = "2026-12-29", NEXT = "2027-01-05", BENCH = "Incline DB Press"; // the default Push day: 3 × 8
let tap = 9_000_000;
const log = (store: Store, sets: [number, number][], day = TUE) => sets.forEach(([wt, reps]) => logSet(store, day, BENCH, wt, reps, (tap += 60_000)));
const nth = (db: Doc, i: number) => setsOn(db, BENCH, TUE)[i];
const card = (db: Doc) => sessionFor(db, TUE).exercises.find((x) => x.name === BENCH);
/* this device's next edit is `ms` later than now */
const later = (store: Store, ms: number) => { store.db.meta.updated = Math.max(Date.now(), store.db.meta.updated) + ms; };
/* every way two copies can meet: with and without the copy both started from, and from either side */
const merges = (base: Doc, a: Doc, b: Doc) => [merge(base, a, b), merge(base, b, a), merge(null, a, b), merge(null, b, a)];

describe("the last set deleted on one device while another logs the exercise", () => {
  /* one logged set, synced to both */
  const pair = () => {
    const phone = localStore();
    log(phone, [[70, 8]]);
    const base = clone(phone.db);
    return { phone, laptop: localStore(clone(base)), base };
  };
  const expectSets = (docs: Doc[], sets: [number, number][]) => {
    for (const db of docs) {
      expect(setsOn(db, BENCH, TUE).map((x) => [x.wt, x.reps])).toEqual(sets);
      expect(db.log[TUE].exercises!.filter((x) => x.name === BENCH)).toHaveLength(1);
      expect(card(db)).toMatchObject({ done: sets.length });
      expect(priorityVolume(db, TUE).find((r) => r.key === "upperChest")!.sets).toBe(sets.length);
    }
  };
  test.each([["the delete came first", 0, 5000], ["the new set came first", 5000, 0]])("%s: the new set keeps its card", (_name, phoneMs, laptopMs) => {
    const { phone, laptop, base } = pair();
    later(phone, phoneMs);
    later(laptop, laptopMs);
    deleteSet(phone, nth(phone.db, 0));
    log(laptop, [[75, 8]]);
    expect(card(phone.db)).toBeUndefined(); // alone, the delete does take the exercise away
    expectSets(merges(base, phone.db, laptop.db), [[75, 8]]);
  });
  test("it stays on every later sync, and the devices agree", () => {
    const { phone, laptop, base } = pair();
    later(phone, 5000);
    deleteSet(phone, nth(phone.db, 0));
    log(laptop, [[75, 8]]);
    const cloud = merge(base, phone.db, laptop.db);
    const again = [merge(phone.db, phone.db, cloud), merge(laptop.db, laptop.db, cloud), merge(null, cloud, base), merge(null, phone.db, cloud)];
    expectSets(again, [[75, 8]]);
    for (const db of again) expect(db.log).toEqual(cloud.log);
  });
  test("no copy of the card left anywhere: it is made again from the sets", () => {
    const { phone, base } = pair();
    deleteSet(phone, nth(phone.db, 0));
    const cloud = clone(phone.db);
    cloud.lifts.push({ lift: BENCH, wt: 75, reps: 8, d: TUE, ts: phone.db.meta.updated + 10, id: "late" });
    cloud.meta.updated += 20;
    expectSets(merges(base, phone.db, cloud), [[75, 8]]);
  });
  test("nothing new logged: the exercise still goes on both", () => {
    const { phone, laptop, base } = pair();
    deleteSet(phone, nth(phone.db, 0));
    laptop.update((db) => { db.memory.push("note"); });
    for (const db of merges(base, phone.db, laptop.db)) {
      expect(setsOn(db, BENCH, TUE)).toEqual([]);
      expect(card(db)).toBeUndefined();
    }
  });
  test("deleted and logged again on one phone: an old copy can't take the card away", () => {
    const { phone, laptop, base } = pair();
    deleteSet(phone, nth(phone.db, 0));
    addExercise(phone, TUE, BENCH, "3 × 8", "push");
    log(phone, [[80, 6]]);
    expectSets(merges(base, phone.db, laptop.db), [[80, 6]]);
  });
});

describe("a weight the plan set after a session", () => {
  test("isn't cancelled by fixing a typo in that session, only by lifting again", () => {
    const store = localStore();
    log(store, [[70, 8], [70, 8], [70, 8]]);
    const item = store.db.programs.push.items.find((x) => x.name === BENCH)!;
    Object.assign(item, { wt: 80, wtAt: Math.max(...store.db.lifts.map((x) => x.ts!)) + 1000 });
    const coming = (k = NEXT) => prefill(store.db, sessionFor(store.db, k).exercises.find((x) => x.name === BENCH)!, k, 0);
    expect(coming()).toMatchObject({ wt: 80, source: "program" });
    later(store, 60_000);
    editSet(store, nth(store.db, 0), 72.5, 8);
    expect(nth(store.db, 0).rev).toBeGreaterThan(item.wtAt!);
    expect(coming()).toMatchObject({ wt: 80, source: "program" });
    later(store, 60_000);
    log(store, [[75, 8]], NEXT);
    expect(coming("2027-01-12")).toMatchObject({ wt: 75, source: "last" });
  });
});
