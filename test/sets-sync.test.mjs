// Logged sets through the merge engine: one delete stays deleted against any stale copy, an edit stays one set,
// Undo (restore) beats its own tombstone everywhere, and a card's done count follows the sets that are left.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const Sync = createRequire(import.meta.url)("../sync.js");
const copy = (x) => JSON.parse(JSON.stringify(x));
const DAY = "2026-12-28", EX = `log.${DAY}.exercises`;
const set = (n, extra = {}) => ({ lift: "Back Squat", wt: 275, reps: 6, d: DAY, ts: 100 + n, id: "s" + n, ...extra });
const legacyKey = (x) => JSON.stringify([x.d, x.lift, x.wt, x.reps, x.ts || 0]);
const doc = (lifts, done = lifts.filter((x) => x.id).length, updated = 1000) => Sync.normalize({
  meta: { updated }, lifts: copy(lifts),
  log: { [DAY]: { kind: "legs", finished: false, exercises: [{ name: "Back Squat", scheme: "3 × 6", target: 3, done, ts: 50 }] } },
});
const save = (db) => { db.meta.updated = Sync.stamp(db); return db; };
const card = (db) => db.log[DAY].exercises.find((x) => x.name === "Back Squat");
function drop(db, id) {
  const i = db.lifts.findIndex((x) => x.id === id), record = copy(db.lifts[i]);
  Sync.forget(db, "lifts", db.lifts, i);
  db.lifts.splice(i, 1);
  card(db).done -= 1;
  save(db);
  return { i, record };
}
function change(db, id, values) {
  const i = db.lifts.findIndex((x) => x.id === id), next = { ...db.lifts[i], ...values };
  Sync.retireLegacyKey(db, "lifts", db.lifts, i, next);
  next.rev = Sync.stamp(db) + 1;
  db.lifts[i] = next;
  return save(db);
}
/* what an app from before this build writes: tombstones on the values only, whatever id the set has */
function oldBuildForget(db, x) { db.meta.deleted[`lifts|${legacyKey(x)}#0`] = Sync.stamp(db); }
const ids = (db) => db.lifts.map((x) => x.id);
/* every way two copies can meet: with and without a base, and from either side */
function everyMerge(base, a, b) {
  return [
    Sync.reconcile(base, a, b, null), Sync.reconcile(base, b, a, null),
    Sync.reconcile(null, a, b, null), Sync.reconcile(null, b, a, null),
  ].map((r) => r.doc);
}

test("a deleted set never comes back from a stale copy, whichever side merges, with or without a base", () => {
  const base = doc([set(1), set(2), set(3)]), phone = copy(base), stale = copy(base);
  drop(phone, "s2");
  for (const d of everyMerge(base, phone, stale)) {
    assert.deepEqual(ids(d), ["s1", "s3"]);
    assert.equal(card(d).done, 2);
  }
});

test("not even when the stale device has saved something newer since", () => {
  const base = doc([set(1), set(2)]), phone = copy(base), stale = copy(base);
  drop(phone, "s1");
  stale.memory.push("note");
  stale.meta.updated = Date.now() + 60_000;
  for (const d of everyMerge(base, phone, stale)) {
    assert.deepEqual(ids(d), ["s2"]);
    assert.equal(card(d).done, 1);
    assert.deepEqual(d.memory, ["note"]);
  }
});

test("a set edited and then deleted stays gone against the copy from before the edit", () => {
  const base = doc([set(1), set(2)]), phone = copy(base);
  change(phone, "s1", { wt: 285 });
  drop(phone, "s1");
  for (const d of everyMerge(base, phone, copy(base))) assert.deepEqual(ids(d), ["s2"]);
});

test("deleting an old copy of a set also removes the version another device edited before that", () => {
  const base = doc([set(1), set(2)]), phone = copy(base), desktop = copy(base);
  change(phone, "s1", { wt: 285 });
  desktop.meta.updated = phone.meta.updated + 10; // the delete comes after the edit, without having seen it
  drop(desktop, "s1");
  for (const d of everyMerge(base, phone, desktop)) assert.deepEqual(ids(d), ["s2"]);
});

test("two devices editing one set keep one set, the later edit", () => {
  const base = doc([set(1)]), phone = copy(base), desktop = copy(base);
  change(phone, "s1", { wt: 285 });
  desktop.meta.updated = phone.meta.updated + 10;
  change(desktop, "s1", { wt: 290, reps: 5 });
  for (const d of everyMerge(base, phone, desktop)) {
    assert.deepEqual(d.lifts.map((x) => [x.id, x.wt, x.reps]), [["s1", 290, 5]]);
    assert.equal(card(d).done, 1);
  }
});

test("the done count follows the sets: both devices delete the same set, or a different one", () => {
  const base = doc([set(1), set(2), set(3)]);
  const both = (x, y) => { const a = copy(base), b = copy(base); drop(a, x); drop(b, y); return everyMerge(base, a, b); };
  for (const d of both("s1", "s1")) { assert.deepEqual(ids(d), ["s2", "s3"]); assert.equal(card(d).done, 2); }
  for (const d of both("s1", "s3")) { assert.deepEqual(ids(d), ["s2"]); assert.equal(card(d).done, 1); }
});

test("the done count follows the sets: each device logs one while the other deletes", () => {
  const base = doc([set(1)]), a = copy(base), b = copy(base);
  a.lifts.push(set(8, { ts: Date.now() })); card(a).done = 2; save(a);
  b.lifts.push(set(9, { ts: Date.now() })); card(b).done = 2; save(b);
  drop(b, "s1");
  for (const d of everyMerge(base, a, b)) { assert.deepEqual(ids(d).sort(), ["s8", "s9"]); assert.equal(card(d).done, 2); }
});

test("old checkmarks with no set behind them keep their count, and an unchanged document isn't rewritten", () => {
  const base = doc([set(1)], 3), phone = copy(base); // two checkmarks and one logged set
  drop(phone, "s1");
  for (const d of everyMerge(base, phone, copy(base))) assert.equal(card(d).done, 2);
  assert.equal(Sync.reconcile(base, copy(base), copy(base), null).push, false);
  const noDone = doc([]); delete card(noDone).done;
  assert.equal(Sync.reconcile(noDone, copy(noDone), copy(noDone), null).push, false);
});

test("restore clears the tombstones, puts the set back in its place and outlives a cloud that holds the delete", () => {
  const base = doc([set(1), set(2), set(3)]), phone = copy(base);
  const { i, record } = drop(phone, "s2");
  assert.equal(Object.keys(phone.meta.deleted).length, 2, "its id, and its values for an older build");
  const cloud = Sync.reconcile(base, phone, copy(base), null).doc; // the delete got out before Undo

  assert.equal(Sync.restore(phone, "lifts", phone.lifts, i, record), true);
  card(phone).done += 1;
  save(phone);
  assert.deepEqual(phone.meta.deleted, {});
  assert.deepEqual(ids(phone), ["s1", "s2", "s3"]);
  for (const d of [...everyMerge(cloud, phone, cloud), ...everyMerge(base, phone, copy(base))]) {
    assert.deepEqual(ids(d).sort(), ["s1", "s2", "s3"]);
    assert.equal(card(d).done, 3);
  }
  // a third device still holding the original, meeting the merged cloud
  const merged = Sync.reconcile(cloud, phone, cloud, null).doc;
  for (const d of everyMerge(base, copy(base), merged)) assert.deepEqual(ids(d).sort(), ["s1", "s2", "s3"]);
  // and it can be deleted again
  drop(merged, "s2");
  for (const d of everyMerge(cloud, merged, phone)) assert.deepEqual(ids(d).sort(), ["s1", "s3"]);
});

test("restore never makes a second copy of a set or exercise that is already back", () => {
  const db = doc([set(1)]);
  assert.equal(Sync.restore(db, "lifts", db.lifts, 0, set(1)), false);
  assert.equal(Sync.restore(db, EX, db.log[DAY].exercises, 0, { name: "back squat", target: 3, done: 1 }), false);
  assert.equal(db.lifts.length, 1);
  assert.equal(db.log[DAY].exercises.length, 1);
});

test("sets without an id: one of two identical ones can be deleted and restored, through a synced tombstone", () => {
  const plain = { lift: "Back Squat", wt: 225, reps: 5, d: DAY };
  const base = doc([plain, plain]), phone = copy(base);
  Sync.forget(phone, "lifts", phone.lifts, 0);
  phone.lifts.splice(0, 1);
  save(phone);
  const cloud = Sync.reconcile(base, phone, copy(base), null).doc;
  assert.equal(cloud.lifts.length, 1);
  assert.equal(Sync.restore(phone, "lifts", phone.lifts, 0, plain), true);
  save(phone);
  for (const d of everyMerge(cloud, phone, cloud)) assert.equal(d.lifts.length, 2);
});

test("a whole exercise deleted with its sets stays gone; restored, it and its sets stay", () => {
  const base = doc([set(1)]), phone = copy(base);
  const { i, record } = drop(phone, "s1");
  const ex = copy(card(phone));
  Sync.forget(phone, EX, phone.log[DAY].exercises, 0);
  phone.log[DAY].exercises.splice(0, 1);
  save(phone);
  for (const d of everyMerge(base, phone, copy(base))) { assert.deepEqual(d.lifts, []); assert.deepEqual(d.log[DAY].exercises, []); }

  const cloud = Sync.reconcile(base, phone, copy(base), null).doc;
  Sync.restore(phone, "lifts", phone.lifts, i, record);
  Sync.restore(phone, EX, phone.log[DAY].exercises, 0, { ...ex, done: 1 });
  save(phone);
  assert.deepEqual(phone.meta.deleted, {});
  for (const d of [...everyMerge(cloud, phone, cloud), ...everyMerge(base, phone, copy(base))]) {
    assert.deepEqual(ids(d), ["s1"]);
    assert.equal(card(d).done, 1);
  }
});

test("an app from before this build: its deletes hold here, and ours hold there", () => {
  const base = doc([set(1), set(2)]), old = copy(base);
  oldBuildForget(old, set(1));
  old.lifts.splice(0, 1);
  card(old).done = 1;
  save(old);
  for (const d of everyMerge(base, copy(base), old)) { assert.deepEqual(ids(d), ["s2"]); assert.equal(card(d).done, 1); }

  const phone = copy(base);
  change(phone, "s1", { reps: 5 });
  drop(phone, "s1");
  for (const values of [set(1), set(1, { reps: 5 })]) assert.ok(phone.meta.deleted[`lifts|${legacyKey(values)}#0`] >= 101, "the key it looks up");
});

test("an older build that kept both versions of an edited set folds back into one", () => {
  const d = doc([set(1), set(1, { wt: 285, rev: 5000 }), set(2)]);
  assert.deepEqual(d.lifts.map((x) => [x.id, x.wt]), [["s1", 285], ["s2", 275]]);
  assert.equal(Sync.normalize({ lifts: [{ ...set(1), id: 7 }] }).lifts[0].id, undefined);
});

test("a backup brings a deleted set back once, and its version of an edited one wins without a duplicate", () => {
  const file = doc([set(1), set(2)]), now = copy(file);
  drop(now, "s1");
  change(now, "s2", { wt: 300 });
  const back = Sync.importBackup(now, file);
  assert.deepEqual(back.lifts.map((x) => [x.id, x.wt]).sort(), [["s1", 275], ["s2", 275]]);
  assert.equal(card(back).done, 2);
  for (const d of everyMerge(now, back, now)) assert.deepEqual(d.lifts.map((x) => [x.id, x.wt]).sort(), [["s1", 275], ["s2", 275]]);
});

test("sync.ts declares exactly what sync.js exports", () => {
  const src = readFileSync(new URL("../src/data/sync.ts", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("interface SyncApi {"), src.indexOf("\n}\n"));
  const declared = [...body.matchAll(/^ {2}(\w+)[(:]/gm)].map((m) => m[1]);
  for (const name of declared) assert.ok(name in Sync, name + " is declared but missing in sync.js");
  for (const name of Object.keys(Sync).filter((k) => typeof Sync[k] === "function")) assert.ok(declared.includes(name), name + " is missing in sync.ts");
});
