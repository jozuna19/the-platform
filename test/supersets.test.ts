// Supersets: grouping the exercises of one workout, how they are drawn, and how the grouping syncs.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { Store } from "../src/data/store";
import type { Doc } from "../src/data/types";
import { clearSuperset, supersetOf, toggleSuperset, trainBlocks } from "../src/domain/supersets";
import { addExercise, logSet, removeExercise, sessionFor } from "../src/domain/training";
import { merge } from "./plan-helpers";
import { clone, doc, localStore } from "./pr3-helpers";

const DAY = "2027-01-05", A = "Bench", B = "Lat Pulldown", C = "Biceps Curl", D = "Dip";
let clock = Date.parse(DAY + "T18:00:00-05:00");
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime((clock += 3_600_000)); });
afterEach(() => { vi.useRealTimers(); });

const ex = (name: string) => ({ name, scheme: "3 × 10", target: 3, done: 0, ts: 1_700_000_000_000 });
const fresh = () => localStore({ log: { [DAY]: { kind: "push", exercises: [A, B, C, D].map(ex), finished: false } } });
const pair = (s: Store, x: string, y: string) => { vi.advanceTimersByTime(1000); toggleSuperset(s, DAY, x, y); };
const drawn = (db: Doc) => trainBlocks(sessionFor(db, DAY).exercises).map((b) => (b.label ? b.label + ":" : "") + b.exercises.map((x) => x.name).join("+"));

describe("grouping", () => {
  test("pair, add a third, take one out", () => {
    const s = fresh();
    expect(drawn(s.db)).toEqual([A, B, C, D]);
    pair(s, A, C);
    expect(drawn(s.db)).toEqual(["A:" + A + "+" + C, B, D]); // drawn together, where the first one is
    expect(supersetOf(s.db, DAY, C)).toEqual([A, C]);
    pair(s, A, D);
    expect(drawn(s.db)).toEqual(["A:" + [A, C, D].join("+"), B]);
    pair(s, A, C);
    expect(drawn(s.db)).toEqual(["A:" + A + "+" + D, B, C]);
  });
  test("two groups, and moving an exercise between them: one left alone is no group", () => {
    const s = fresh();
    pair(s, A, B); pair(s, C, D);
    expect(drawn(s.db)).toEqual(["A:" + A + "+" + B, "B:" + C + "+" + D]);
    pair(s, A, C);
    expect(drawn(s.db)).toEqual(["A:" + [A, B, C].join("+"), D]);
    expect(supersetOf(s.db, DAY, D)).toEqual([]);
  });
  test("ungroup, and removing an exercise from a pair", () => {
    const s = fresh();
    pair(s, A, B);
    clearSuperset(s, DAY, B);
    expect(drawn(s.db)).toEqual([A, B, C, D]);
    pair(s, A, B);
    removeExercise(s, DAY, B);
    expect(drawn(s.db)).toEqual([A, C, D]);
  });
  test("with itself, or with one that isn't there: nothing", () => {
    const s = fresh(), before = JSON.stringify(s.db);
    pair(s, A, A); pair(s, A, "Nope");
    expect(JSON.stringify(s.db)).toBe(before);
  });
  test("a workout that is still the program gets saved with its grouping", () => {
    const s = localStore(), names = sessionFor(s.db, DAY).exercises.map((x) => x.name);
    expect(sessionFor(s.db, DAY).draft).toBe(true);
    pair(s, names[0], names[1]);
    expect(sessionFor(s.db, DAY)).toMatchObject({ draft: false });
    expect(supersetOf(s.db, DAY, names[0])).toEqual(names.slice(0, 2));
  });
  test("logged sets, counts and the order of the exercises don't change", () => {
    const s = fresh();
    logSet(s, DAY, A, 185, 8);
    const lifts = clone(s.db.lifts), plain = () => s.db.log[DAY].exercises!.map(({ superset: _s, supersetTs: _t, ...x }) => x), before = clone(plain());
    pair(s, A, C);
    expect(s.db.lifts).toEqual(lifts);
    expect(plain()).toEqual(before);
  });
});

describe("sync", () => {
  const devices = (base: Doc) => {
    const a = localStore(clone(base)), b = localStore(clone(base));
    return { a, b, sync: () => { const x = merge(base, a.db, b.db); expect(drawn(merge(base, b.db, a.db))).toEqual(drawn(x)); return x; } };
  };
  test("a grouping reaches the other device, next to what it logged meanwhile", () => {
    const { a, b, sync } = devices(fresh().db);
    pair(a, A, C);
    logSet(b, DAY, A, 185, 8);
    addExercise(b, DAY, "Plank");
    const out = sync();
    expect(drawn(out)).toEqual(["A:" + A + "+" + C, B, D, "Plank"]);
    expect(out.log[DAY].exercises![0].done).toBe(1);
  });
  test("an ungroup isn't undone by an old copy, with or without a base", () => {
    const s = fresh();
    pair(s, A, C);
    const old = clone(s.db), { a, b, sync } = devices(old);
    vi.advanceTimersByTime(1000);
    clearSuperset(a, DAY, A);
    logSet(b, DAY, A, 185, 8);
    expect(drawn(sync())).toEqual([A, B, C, D]);
    expect(drawn(merge(null, old, a.db))).toEqual([A, B, C, D]);
  });
  test("grouped differently on two devices: the later one wins for the exercise they share", () => {
    const { a, b, sync } = devices(fresh().db);
    pair(a, A, B);
    vi.advanceTimersByTime(5000);
    pair(b, A, C);
    expect(drawn(sync())).toEqual(["A:" + A + "+" + C, B, D]);
  });
});

test("workouts from before load with no groups, and an unreadable one is dropped", () => {
  const load = (extra: object) => doc({ log: { [DAY]: { kind: "push", exercises: [{ ...ex(A), ...extra }] } } }).log[DAY].exercises![0];
  expect(load({})).toEqual(ex(A));
  expect(load({ superset: 5 })).toEqual(ex(A));
  expect(load({ superset: "", supersetTs: "x" })).toEqual(ex(A));
  expect(load({ superset: null, supersetTs: 5 })).toEqual({ ...ex(A), superset: null, supersetTs: 5 });
});
