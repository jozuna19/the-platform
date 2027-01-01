// QA on release 63, sync.js: a backup never deletes what is here, and an older build's food delete stays deleted.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const Sync = createRequire(import.meta.url)("../sync.js");
const copy = (x) => JSON.parse(JSON.stringify(x));
const DAY = "2026-12-28", PATH = "food." + DAY, T0 = 1_700_000_000_000;
const legacy = (name, extra = {}) => ({ name, amt: "1 serving", cal: 200, protein: 20, ts: T0, ...extra });
const withId = (id, name, extra = {}) => ({ ...legacy(name), id, ...extra });
const oldKey = (x) => JSON.stringify([x.ts || 0, x.name, x.amt, x.cal]);
const doc = (extra) => Sync.normalize(copy({ meta: { updated: T0 + 1000 }, ...extra }));
/* removes list[i] the way the app does */
const remove = (db, path, list, i) => { Sync.forget(db, path, list, i); list.splice(i, 1); db.meta.updated = Sync.stamp(db); };
const names = (d) => (d.food[DAY] || []).map((x) => x.name).sort();

/* ---------- restoring a backup ---------- */

test("a backup whose copy deleted a food leaves that food here alone, now and after the next sync", () => {
  for (const eggs of [legacy("Eggs"), withId("f1", "Eggs")]) {
    const here = doc({ food: { [DAY]: [eggs] } }), file = doc({ food: { [DAY]: [eggs, withId("f2", "Toast")] } });
    remove(file, PATH, file.food[DAY], 0);
    const out = Sync.importBackup(copy(here), copy(file));
    assert.deepEqual(names(out), ["Eggs", "Toast"]);
    assert.deepEqual(names(Sync.reconcile(copy(here), copy(out), copy(here), null).doc), ["Eggs", "Toast"]);
  }
});

test("the same for lifts, runs, and an exercise on a day", () => {
  const set = { lift: "Bench", wt: 185, reps: 6, d: DAY, ts: T0, id: "s1" }, loose = { lift: "Row", wt: 135, reps: 8, d: DAY, ts: T0 + 5 };
  const base = { lifts: [set, loose], runs: [{ d: DAY, mi: 3, t: "30:00", ts: T0 }], log: { [DAY]: { kind: "push", exercises: [{ name: "Bench", target: 4, done: 1, ts: T0 }] } } };
  const here = doc(base), file = doc({ ...base, memory: ["something to restore"] });
  remove(file, "lifts", file.lifts, 0);
  remove(file, "lifts", file.lifts, 0);
  remove(file, "runs", file.runs, 0);
  remove(file, `log.${DAY}.exercises`, file.log[DAY].exercises, 0);
  const out = Sync.importBackup(copy(here), copy(file));
  assert.deepEqual(out.lifts.map((x) => x.lift).sort(), ["Bench", "Row"]);
  assert.equal(out.runs.length, 1);
  assert.deepEqual(out.log[DAY].exercises.map((x) => [x.name, x.done]), [["Bench", 1]]);
  assert.deepEqual(out.memory, ["something to restore"]);
});

test("an entry the backup holds edited replaces its old version here instead of sitting next to it", () => {
  // a food without an id, edited by this build: its id comes from the old key
  const eggs = legacy("Eggs"), a = doc({ food: { [DAY]: [eggs] } }), here = copy(a);
  const id = Sync.foodId(a.food[DAY], 0);
  Sync.forget(a, PATH, a.food[DAY], 0);
  a.food[DAY][0] = { ...eggs, cal: 300, id, rev: Sync.stamp(a) + 1 };
  assert.deepEqual(Sync.importBackup(copy(here), a).food[DAY].map((x) => x.cal), [300]);
  // the same by an older build: no id, and the next rev after its tombstone
  const b = copy(here), t = Sync.stamp(b);
  b.meta.deleted[PATH + "|" + oldKey(eggs) + "#0"] = t;
  b.food[DAY][0] = { ...eggs, cal: 300, rev: t + 1 };
  assert.deepEqual(Sync.importBackup(copy(here), b).food[DAY].map((x) => x.cal), [300]);
  // a set without an id
  const row = { lift: "Row", wt: 135, reps: 8, d: DAY, ts: T0 }, c = doc({ lifts: [row] }), mine = copy(c);
  Sync.forget(c, "lifts", c.lifts, 0);
  c.lifts[0] = { ...row, reps: 10, rev: Sync.stamp(c) + 1 };
  assert.deepEqual(Sync.importBackup(mine, c).lifts.map((x) => x.reps), [10]);
});

test("a race or lift day the backup says was removed stays while it is here; on an empty device the removal counts", () => {
  const gone = doc({ memory: ["x"], races: { "City 10K": { removed: true } }, programs: { pump: { name: "Pump", items: [], removed: true, ts: 9 } } });
  const here = doc({ races: { "City 10K": { d: "2027-02-06", dist: "10K" } }, programs: { pump: { name: "Pump", items: [{ name: "Curl", scheme: "3 × 10", wt: 30 }], ts: 5 } } });
  const out = Sync.importBackup(here, copy(gone));
  assert.equal(out.races["City 10K"].removed, undefined);
  assert.equal(out.races["City 10K"].d, "2027-02-06");
  assert.equal(out.programs.pump.removed, undefined);
  const empty = Sync.importBackup(Sync.normalize({}), copy(gone));
  assert.equal(empty.races["City 10K"].removed, true);
  assert.equal(empty.programs.pump.removed, true);
});

/* ---------- an older build's food deletes ---------- */

/* what an older build's delete writes: a tombstone on the values, numbered among equal entries */
function oldBuildDelete(db, i) {
  const day = db.food[DAY], k = oldKey(day[i]), copies = day.filter((y) => oldKey(y) === k).length;
  db.meta.updated = db.meta.deleted[PATH + "|" + k + "#" + (copies - 1)] = Sync.stamp(db);
  day.splice(i, 1);
}
/* both directions, with and without a known base */
function everyWay(base, a, b, check) {
  for (const [x, y] of [[a, b], [b, a]]) for (const known of [base, null]) check(Sync.reconcile(known && copy(known), copy(x), copy(y), null).doc);
}

test("a food with an id that an older build deleted stays deleted", () => {
  const base = doc({ food: { [DAY]: [withId("f1", "Eggs"), withId("f2", "Toast")] } }), old = copy(base);
  oldBuildDelete(old, 0);
  everyWay(base, base, old, (d) => {
    assert.deepEqual(names(d), ["Toast"]);
    assert.deepEqual(names(Sync.reconcile(copy(d), copy(base), copy(d), null).doc), ["Toast"], "and on the next sync");
  });
});

test("one of two equal servings deleted there: one is left, the one that build kept", () => {
  const base = doc({ food: { [DAY]: [withId("f1", "Eggs"), withId("f2", "Eggs")] } }), old = copy(base);
  oldBuildDelete(old, 0);
  everyWay(base, base, old, (d) => assert.deepEqual(d.food[DAY].map((x) => x.id), ["f2"]));
});

test("an edit made after that delete keeps the food", () => {
  const base = doc({ food: { [DAY]: [withId("f1", "Eggs")] } }), old = copy(base), mine = copy(base);
  oldBuildDelete(old, 0);
  mine.food[DAY][0] = { ...mine.food[DAY][0], protein: 30, rev: old.meta.updated + 5 };
  mine.meta.updated = old.meta.updated + 5;
  everyWay(base, mine, old, (d) => assert.deepEqual(d.food[DAY].map((x) => x.protein), [30]));
});

test("deleting a food without an id leaves an equal one that has an id", () => {
  const db = doc({ food: { [DAY]: [legacy("Eggs"), withId("f1", "Eggs")] } }), base = copy(db);
  remove(db, PATH, db.food[DAY], 0);
  everyWay(base, db, base, (d) => assert.deepEqual(d.food[DAY].map((x) => x.id), ["f1"]));
});

test("a food an older build deleted comes back from a backup", () => {
  const cur = doc({ food: { [DAY]: [withId("f1", "Eggs")] } }), file = copy(cur);
  oldBuildDelete(cur, 0);
  const out = Sync.importBackup(cur, file);
  assert.deepEqual(names(out), ["Eggs"]);
  assert.deepEqual(names(Sync.reconcile(null, copy(out), copy(cur), null).doc), ["Eggs"]);
});
