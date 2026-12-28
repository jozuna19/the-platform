// PR 4: food entries with a stable id, legacy food keys unchanged, and Daily-Stack-only backups.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const Sync = createRequire(import.meta.url)("../sync.js");
const copy = (x) => JSON.parse(JSON.stringify(x));
const DAY = "2026-12-28", NEXT = "2026-12-29";
const PATH = "food." + DAY;

const legacy = (name, extra = {}) => ({ name, amt: "1 serving", cal: 200, protein: 20, ts: 1_700_000_000_000, ...extra });
const withId = (id, name, extra = {}) => ({ ...legacy(name), id, ...extra });

/* two devices that both last synced `base`, each then edited; mine saved last */
function diverge(base, editMine, editTheirs, preferMineClock = true) {
  base = Sync.normalize(copy(base));
  const mine = copy(base), theirs = copy(base);
  editTheirs(theirs); theirs.meta.updated = preferMineClock ? 2000 : 3000;
  editMine(mine); mine.meta.updated = preferMineClock ? 3000 : 2000;
  return Sync.reconcile(base, mine, theirs, null).doc;
}

/* ---------- legacy food (no id) behaves exactly as before ---------- */

test("legacy food keeps its [ts, name, amt, cal] key, and keyOf matches it", () => {
  const x = legacy("Eggs");
  assert.equal(Sync.keyOf(PATH, x), JSON.stringify([x.ts, x.name, x.amt, x.cal]));
  assert.equal(Sync.keyOf(PATH, { name: "Rice", cal: 200 }), JSON.stringify([0, "Rice", null, 200]));
});

test("legacy-only merge is unchanged: a field edit on each side merges field by field", () => {
  const base = { meta: { updated: 1000 }, food: { [DAY]: [legacy("Eggs", { meal: "breakfast" })] } };
  const doc = diverge(base, (m) => (m.food[DAY][0].protein = 24), (t) => (t.food[DAY][0].meal = "lunch"));
  assert.equal(doc.food[DAY].length, 1);
  assert.equal(doc.food[DAY][0].protein, 24);
  assert.equal(doc.food[DAY][0].meal, "lunch");
});

test("legacy-only merge is unchanged: two identical entries stay two, and new ones from each side are added", () => {
  const base = { meta: { updated: 1000 }, food: { [DAY]: [legacy("Eggs"), legacy("Eggs")] } };
  const doc = diverge(base, (m) => m.food[DAY].push(legacy("Oats", { ts: 5 })), (t) => t.food[DAY].push(legacy("Rice", { ts: 6 })));
  assert.deepEqual(doc.food[DAY].map((x) => x.name).sort(), ["Eggs", "Eggs", "Oats", "Rice"]);
});

test("legacy delete via forget still propagates, and only one of two identical entries goes", () => {
  const base = { meta: { updated: 1000 }, food: { [DAY]: [legacy("Eggs"), legacy("Eggs")] } };
  const doc = diverge(base, (m) => { Sync.forget(m, PATH, m.food[DAY], 0); m.food[DAY].splice(0, 1); }, () => {});
  assert.equal(doc.food[DAY].length, 1);
  assert.ok(Object.keys(doc.meta.deleted).some((k) => k.startsWith(PATH + "|[")), "legacy tombstone key");
});

test("legacy records restore from a backup exactly as before (a deleted one comes back)", () => {
  const cur = Sync.normalize({ meta: { updated: 5 }, food: { [DAY]: [legacy("Eggs")] } });
  Sync.forget(cur, PATH, cur.food[DAY], 0);
  cur.food[DAY] = [];
  cur.meta.updated = Sync.stamp(cur); // as store.save does after a delete
  const file = { food: { [DAY]: [legacy("Eggs")] } };
  assert.equal(Sync.isBackup(file), true);
  const doc = Sync.importBackup(cur, file);
  assert.deepEqual(doc.food[DAY].map((x) => x.name), ["Eggs"]);
});

/* ---------- id-bearing food ---------- */

test("an entry with an id is keyed by it, apart from every legacy key", () => {
  const x = withId("fabc", "Eggs");
  assert.equal(Sync.keyOf(PATH, x), "id:fabc");
  assert.equal(Sync.keyOf(PATH, { ...x, name: "Egg whites", cal: 120, amt: "2 servings" }), "id:fabc", "an edit keeps the key");
  assert.notEqual(Sync.keyOf(PATH, x), Sync.keyOf(PATH, legacy("Eggs")));
});

test("an unreadable id is dropped on load, so the entry falls back to its legacy key", () => {
  for (const id of ["", 12, null, {}]) {
    const d = Sync.normalize({ food: { [DAY]: [{ ...legacy("Eggs"), id }] } });
    assert.equal("id" in d.food[DAY][0], false, String(id));
    assert.equal(Sync.keyOf(PATH, d.food[DAY][0]), Sync.keyOf(PATH, legacy("Eggs")));
  }
  assert.equal(Sync.normalize({ food: { [DAY]: [withId("f1", "Eggs")] } }).food[DAY][0].id, "f1");
});

test("two devices editing the same id differently resolve to ONE entry: the later edit wins", () => {
  const base = { meta: { updated: 1000 }, food: { [DAY]: [withId("f1", "Chicken", { cal: 280 })] } };
  const doc = diverge(base,
    (m) => Object.assign(m.food[DAY][0], { name: "Chicken (2)", amt: "2 × 6 oz", cal: 560, protein: 104, rev: 5000 }),
    (t) => Object.assign(t.food[DAY][0], { cal: 300, protein: 55, rev: 6000 }));
  assert.equal(doc.food[DAY].length, 1);
  assert.deepEqual([doc.food[DAY][0].name, doc.food[DAY][0].cal, doc.food[DAY][0].protein], ["Chicken", 300, 55]);
  assert.equal(doc.food[DAY][0].id, "f1");
});

test("the result is whole: never one device's calories with the other's amount", () => {
  const base = { meta: { updated: 1000 }, food: { [DAY]: [withId("f1", "Rice", { cal: 200, amt: "1 cup" })] } };
  const doc = diverge(base,
    (m) => Object.assign(m.food[DAY][0], { amt: "2 × 1 cup", cal: 400, rev: 7000 }),
    (t) => Object.assign(t.food[DAY][0], { meal: "dinner", rev: 6000 }));
  assert.equal(doc.food[DAY].length, 1);
  assert.deepEqual([doc.food[DAY][0].amt, doc.food[DAY][0].cal, doc.food[DAY][0].meal], ["2 × 1 cup", 400, undefined]);
});

test("the winner is the same whichever device merges, including on a rev tie", () => {
  const base = Sync.normalize({ meta: { updated: 1000 }, food: { [DAY]: [withId("f1", "Oats")] } });
  const a = copy(base), b = copy(base);
  Object.assign(a.food[DAY][0], { cal: 310, rev: 4000 }); a.meta.updated = 2000;
  Object.assign(b.food[DAY][0], { cal: 290, rev: 4000 }); b.meta.updated = 2000;
  const onA = Sync.reconcile(base, a, b, null).doc, onB = Sync.reconcile(base, b, a, null).doc;
  assert.equal(onA.food[DAY].length, 1);
  assert.deepEqual(onA.food[DAY], onB.food[DAY]);
  // and with no shared base (a first sync), still one deterministic entry
  const noBase = Sync.reconcile(null, a, b, null).doc, noBase2 = Sync.reconcile(null, b, a, null).doc;
  assert.equal(noBase.food[DAY].length, 1);
  assert.deepEqual(noBase.food[DAY], noBase2.food[DAY]);
});

test("only one side edited since the last sync: that edit wins, whatever the clocks", () => {
  const base = { meta: { updated: 1000 }, food: { [DAY]: [withId("f1", "Oats", { rev: 9000 })] } };
  const doc = diverge(base, () => {}, (t) => Object.assign(t.food[DAY][0], { cal: 150, rev: 100 }));
  assert.equal(doc.food[DAY][0].cal, 150);
});

test("deleting an id-bearing entry propagates, even after the other device edited it earlier", () => {
  const base = Sync.normalize({ meta: { updated: 1000 }, food: { [DAY]: [withId("f1", "Eggs"), withId("f2", "Toast")] } });
  const mine = copy(base), theirs = copy(base);
  theirs.food[DAY][0].cal = 250; theirs.food[DAY][0].rev = 1_700_000_000_500; theirs.meta.updated = 1_700_000_000_500;
  mine.meta.updated = 1_700_000_001_000;
  Sync.forget(mine, PATH, mine.food[DAY], 0);
  mine.food[DAY].splice(0, 1);
  assert.ok(Object.keys(mine.meta.deleted).includes(PATH + "|id:f1#0"));
  const doc = Sync.reconcile(base, mine, theirs, null).doc;
  assert.deepEqual(doc.food[DAY].map((x) => x.name), ["Toast"]);
  // and the merged copy stays deleted on the next merge with the other device
  const again = Sync.reconcile(doc, theirs, doc, null).doc;
  assert.deepEqual(again.food[DAY].map((x) => x.name), ["Toast"]);
});

test("an id is scoped to its day: removing it from one day and logging it on another is a move, not a duplicate", () => {
  const base = Sync.normalize({ meta: { updated: 1000 }, food: { [DAY]: [withId("f1", "Eggs")] } });
  const mine = copy(base), theirs = copy(base);
  const rec = mine.food[DAY][0];
  Sync.forget(mine, PATH, mine.food[DAY], 0);
  mine.food[DAY].splice(0, 1);
  mine.food[NEXT] = [{ ...rec, rev: Sync.stamp(mine) + 1 }];
  mine.meta.updated = 5000;
  const doc = Sync.reconcile(base, mine, theirs, null).doc;
  assert.deepEqual(doc.food[DAY], []);
  assert.deepEqual(doc.food[NEXT].map((x) => x.id), ["f1"]);
});

test("mixed legacy and id-bearing entries on one day merge without loss or duplicates", () => {
  const base = { meta: { updated: 1000 }, food: { [DAY]: [legacy("Eggs"), withId("f1", "Shake", { cal: 120 })] } };
  const doc = diverge(base,
    (m) => { m.food[DAY][0].meal = "breakfast"; m.food[DAY].push(withId("f2", "Rice")); },
    (t) => { Object.assign(t.food[DAY][1], { cal: 240, rev: 4000 }); t.food[DAY].push(legacy("Banana", { ts: 9 })); });
  assert.deepEqual(doc.food[DAY].map((x) => x.name).sort(), ["Banana", "Eggs", "Rice", "Shake"]);
  assert.equal(doc.food[DAY].find((x) => x.name === "Eggs").meal, "breakfast");
  assert.equal(doc.food[DAY].find((x) => x.id === "f1").cal, 240);
});

test("an old build that edits an id-bearing entry (keeping its id) still lands on one entry", () => {
  // the old editFood tombstoned the old legacy key; the id keeps both copies on one key regardless
  const base = Sync.normalize({ meta: { updated: 1000 }, food: { [DAY]: [withId("f1", "Eggs")] } });
  const mine = copy(base), theirs = copy(base);
  theirs.meta.deleted[PATH + "|" + JSON.stringify([base.food[DAY][0].ts, "Eggs", "1 serving", 200]) + "#0"] = 1500;
  Object.assign(theirs.food[DAY][0], { name: "Eggs x3", cal: 300, rev: 1501 });
  theirs.meta.updated = 2000; mine.meta.updated = 1000;
  const doc = Sync.reconcile(base, mine, theirs, null).doc;
  assert.equal(doc.food[DAY].length, 1);
  assert.equal(doc.food[DAY][0].name, "Eggs x3");
});

test("id-bearing entries restore from a backup: a deleted one comes back once", () => {
  const cur = Sync.normalize({ meta: { updated: 5 }, food: { [DAY]: [withId("f1", "Eggs"), withId("f2", "Toast")] } });
  Sync.forget(cur, PATH, cur.food[DAY], 0);
  cur.food[DAY].splice(0, 1);
  cur.meta.updated = Sync.stamp(cur);
  const file = { food: { [DAY]: [withId("f1", "Eggs"), withId("f2", "Toast")] } };
  const doc = Sync.importBackup(cur, file);
  assert.deepEqual(doc.food[DAY].map((x) => x.id).sort(), ["f1", "f2"]);
});

/* ---------- a device still on an older build (no ids; keys every food by [ts, name, amt, cal]) ---------- */

const legacyKeyOf = (x) => JSON.stringify([x.ts || 0, x.name, x.amt, x.cal]);
/* what an older build's edit writes: the edited record with a later rev, and a tombstone on the old key */
function oldBuildEdit(db, i, next) {
  const day = db.food[DAY], old = day[i], k = legacyKeyOf(old);
  const copies = day.filter((y) => legacyKeyOf(y) === k).length;
  const t = Sync.stamp(db);
  db.meta.deleted[PATH + "|" + k + "#" + (copies - 1)] = t;
  day[i] = { ...old, ...next, ts: old.ts, rev: t + 1 };
  db.meta.updated = t + 1;
}
/* what this build's editFood writes for a key-changing edit of a legacy entry */
function newBuildLegacyEdit(db, i, next) {
  const day = db.food[DAY], id = Sync.foodId(day, i);
  Sync.forget(db, PATH, day, i);
  day[i] = { ...day[i], ...next, ts: day[i].ts, id, rev: Sync.stamp(db) + 1 };
  db.meta.updated = Sync.stamp(db);
}

test("old build and this build make the same edit of one legacy entry offline: ONE entry, whichever merges", () => {
  const base = Sync.normalize({ meta: { updated: 1000 }, food: { [DAY]: [legacy("Rice"), legacy("Eggs", { ts: 1_700_000_100_000 })] } });
  const mine = copy(base), theirs = copy(base);
  newBuildLegacyEdit(mine, 0, { cal: 250 });
  theirs.meta.updated = Date.now() + 5000;
  oldBuildEdit(theirs, 0, { cal: 250 });
  for (const [a, b] of [[mine, theirs], [theirs, mine]]) {
    for (const known of [copy(base), null]) {
      const doc = Sync.reconcile(known, copy(a), copy(b), null).doc;
      assert.deepEqual(doc.food[DAY].map((x) => x.name + "/" + x.cal).sort(), ["Eggs/200", "Rice/250"]);
    }
  }
});

test("an older build's twin is only dropped when it matches a derived-id edit exactly; different edits both stay", () => {
  const base = Sync.normalize({ meta: { updated: 1000 }, food: { [DAY]: [legacy("Rice")] } });
  const mine = copy(base), theirs = copy(base);
  newBuildLegacyEdit(mine, 0, { cal: 250 });
  theirs.meta.updated = Date.now() + 5000;
  oldBuildEdit(theirs, 0, { cal: 300 });
  const doc = Sync.reconcile(copy(base), mine, theirs, null).doc;
  assert.deepEqual(doc.food[DAY].map((x) => x.cal).sort(), [250, 300], "differing edits: kept, as two old builds would");
});

test("an older build that synced an id-bearing entry across an edit sends both versions back: they fold into the later one", () => {
  const v1 = withId("f1", "Shake", { cal: 120 }), v2 = withId("f1", "Shake", { cal: 240, amt: "2 scoops", rev: 1_700_000_500_000 });
  const d = Sync.normalize({ meta: { updated: 9 }, food: { [DAY]: [v1, legacy("Eggs"), v2] } });
  assert.deepEqual(d.food[DAY].map((x) => x.name + "/" + x.cal), ["Shake/240", "Eggs/200"], "the later edit, in the first one's place");
  const flipped = Sync.normalize({ meta: { updated: 9 }, food: { [DAY]: [copy(v2), legacy("Eggs"), copy(v1)] } });
  assert.equal(flipped.food[DAY][0].cal, 240, "same answer in either order");
  // and through a sync: the cloud copy from the older build doubles nothing here
  const cloud = Sync.normalize({ meta: { updated: 5000 }, food: { [DAY]: [copy(v1), copy(v2)] } });
  const here = Sync.normalize({ meta: { updated: 4000 }, food: { [DAY]: [copy(v2)] } });
  const doc = Sync.reconcile(null, here, cloud, null).doc;
  assert.deepEqual(doc.food[DAY].map((x) => x.cal), [240]);
});

test("editing or deleting an id-bearing entry also tombstones its old [ts, name, amt, cal], so an older build drops its version", () => {
  const db = Sync.normalize({ meta: { updated: 1000 }, food: { [DAY]: [withId("f1", "Eggs"), withId("f2", "Toast")] } });
  const k1 = legacyKeyOf(db.food[DAY][0]);
  assert.equal(Sync.retireLegacyKey(db, PATH, db.food[DAY], 0, { ...db.food[DAY][0], protein: 99 }), false, "same legacy key: nothing to retire");
  assert.deepEqual(db.meta.deleted, {});
  assert.equal(Sync.retireLegacyKey(db, PATH, db.food[DAY], 0, { ...db.food[DAY][0], cal: 300 }), true);
  assert.ok(db.meta.deleted[PATH + "|" + k1 + "#0"] >= db.food[DAY][0].ts);
  const k2 = legacyKeyOf(db.food[DAY][1]);
  Sync.forget(db, PATH, db.food[DAY], 1);
  assert.ok(PATH + "|id:f2#0" in db.meta.deleted, "this build's own tombstone");
  assert.ok(PATH + "|" + k2 + "#0" in db.meta.deleted, "and the one an older build reads");
  // a legacy entry's forget is exactly as before: one tombstone on its legacy key
  const old = Sync.normalize({ meta: { updated: 1000 }, food: { [DAY]: [legacy("Rice")] } });
  Sync.forget(old, PATH, old.food[DAY], 0);
  assert.deepEqual(Object.keys(old.meta.deleted), [PATH + "|" + legacyKeyOf(old.food[DAY][0]) + "#0"]);
});

test("separate servings are never folded: different ids, or identical contents with no edit linking them, stay apart", () => {
  const twoIds = Sync.normalize({ meta: { updated: 9 }, food: { [DAY]: [withId("f1", "Eggs"), withId("f2", "Eggs")] } });
  assert.equal(twoIds.food[DAY].length, 2);
  const base = Sync.normalize({ meta: { updated: 1000 }, food: {} });
  const a = Sync.normalize({ meta: { updated: 2000 }, food: { [DAY]: [withId("f1", "Rice")] } });
  const b = Sync.normalize({ meta: { updated: 3000 }, food: { [DAY]: [legacy("Rice", { rev: 1_700_000_000_500 })] } });
  assert.equal(Sync.reconcile(base, a, b, null).doc.food[DAY].length, 2, "no tombstone ties them to one edit");
  // a derived-id entry next to an identical legacy serving that was never edited (no rev): both stay
  const r = { name: "Rice", amt: "1 cup", cal: 300, protein: 4, ts: 1_700_000_000_000 };
  const db = Sync.normalize({ meta: { updated: 1000 }, food: { [DAY]: [{ ...r, cal: 200 }, copy(r)] } });
  newBuildLegacyEdit(db, 0, { cal: 300 });
  const merged = Sync.reconcile(null, db, Sync.normalize({ meta: { updated: 500 }, food: { [DAY]: [copy(r)] } }), null).doc;
  assert.equal(merged.food[DAY].length, 2);
});

test("a day with no ids normalizes and merges exactly as before (nothing folded)", () => {
  const list = [legacy("Eggs"), legacy("Eggs"), legacy("Rice", { rev: 5 }), { name: "Rice", amt: "1 serving", cal: 200, protein: 20, ts: 1_700_000_000_000, rev: 7 }];
  assert.deepEqual(Sync.normalize({ food: { [DAY]: copy(list) } }).food[DAY], list);
});

/* ---------- restoring a backup: the file wins for id-bearing entries too ---------- */

const f1Now = () => ({ id: "f1", name: "Eggs", cal: 200, protein: 9, ts: 1000, rev: 4000 });
const f1File = () => ({ id: "f1", name: "Eggs", cal: 200, protein: 4, ts: 1000 });

test("restore: the backup's copy of an id-bearing entry wins over a later edit here, like a legacy entry", () => {
  const cur = Sync.normalize({ meta: { updated: 5000 }, food: { [DAY]: [f1Now()] } });
  const doc = Sync.importBackup(cur, { food: { [DAY]: [f1File()] } });
  assert.equal(doc.food[DAY].length, 1);
  assert.equal(doc.food[DAY][0].protein, 4);
  assert.equal(doc.food[DAY][0].id, "f1");
  assert.ok(doc.food[DAY][0].rev > 4000 && doc.food[DAY][0].rev <= doc.meta.updated, "stamped as the newest edit");
  // the legacy rule it now matches
  const legacyDoc = Sync.importBackup(Sync.normalize({ meta: { updated: 5000 }, food: { [DAY]: [{ name: "Eggs", cal: 200, protein: 9, ts: 1000 }] } }),
    { food: { [DAY]: [{ name: "Eggs", cal: 200, protein: 4, ts: 1000 }] } });
  assert.equal(legacyDoc.food[DAY][0].protein, 4);
  assert.equal(legacyDoc.food[DAY][0].rev, undefined, "legacy restore unchanged: no rev");
});

test("restore: the restored value survives the next sync and reaches the other device", () => {
  const cloud = Sync.normalize({ meta: { updated: 5000 }, food: { [DAY]: [f1Now()] } });
  const restored = Sync.importBackup(copy(cloud), { food: { [DAY]: [f1File()] } });
  // this device syncs, with and without a known base
  for (const base of [copy(cloud), null]) {
    const r = Sync.reconcile(base, copy(restored), copy(cloud), null);
    assert.equal(r.push, true);
    assert.equal(r.doc.food[DAY].length, 1);
    assert.equal(r.doc.food[DAY][0].protein, 4);
  }
  const pushed = Sync.reconcile(copy(cloud), copy(restored), copy(cloud), null).doc;
  // another device still holding the old value pulls it, with and without a known base
  for (const base of [copy(cloud), null]) {
    const other = Sync.reconcile(base, copy(cloud), copy(pushed), copy(cloud)).doc;
    assert.equal(other.food[DAY].length, 1);
    assert.equal(other.food[DAY][0].protein, 4);
  }
});

test("restore: a later edit elsewhere still wins over the restored copy (normal conflict resolution)", () => {
  const cloud = Sync.normalize({ meta: { updated: 5000 }, food: { [DAY]: [f1Now()] } });
  const restored = Sync.importBackup(copy(cloud), { food: { [DAY]: [f1File()] } });
  const pushed = Sync.reconcile(copy(cloud), copy(restored), copy(cloud), null).doc;
  const other = copy(pushed);
  other.food[DAY][0] = { ...other.food[DAY][0], protein: 30, rev: pushed.meta.updated + 10 };
  other.meta.updated = pushed.meta.updated + 10;
  const back = Sync.reconcile(copy(pushed), copy(pushed), other, null).doc;
  assert.equal(back.food[DAY][0].protein, 30);
  // and with both sides changed since the last sync, the later edit wins on either device
  const a = copy(pushed); a.food[DAY][0] = { ...a.food[DAY][0], protein: 11, rev: pushed.meta.updated + 5 }; a.meta.updated += 5;
  const mineFirst = Sync.reconcile(copy(pushed), copy(a), copy(other), null).doc;
  const theirsFirst = Sync.reconcile(copy(pushed), copy(other), copy(a), null).doc;
  assert.equal(mineFirst.food[DAY][0].protein, 30);
  assert.equal(theirsFirst.food[DAY][0].protein, 30);
});

test("restore: an unchanged id-bearing entry is left alone (no new rev), and a delete after the restore still propagates", () => {
  const cloud = Sync.normalize({ meta: { updated: 5000 }, food: { [DAY]: [f1Now(), withId("f2", "Toast")] } });
  const restored = Sync.importBackup(copy(cloud), { food: { [DAY]: [f1Now(), withId("f2", "Toast")] } });
  assert.deepEqual(restored.food[DAY], cloud.food[DAY], "the file matches: nothing to restore, nothing stamped");
  const changed = Sync.importBackup(copy(cloud), { food: { [DAY]: [f1File()] } });
  assert.equal(changed.food[DAY].length, 2, "restoring never removes");
  const i = changed.food[DAY].findIndex((x) => x.id === "f1");
  Sync.forget(changed, PATH, changed.food[DAY], i);
  changed.food[DAY].splice(i, 1);
  changed.meta.updated = Sync.stamp(changed);
  const merged = Sync.reconcile(copy(cloud), changed, copy(cloud), null).doc;
  assert.deepEqual(merged.food[DAY].map((x) => x.id), ["f2"]);
});

test("restore: an id-bearing entry deleted since the backup comes back with the file's values", () => {
  const cur = Sync.normalize({ meta: { updated: 5000 }, food: { [DAY]: [f1Now()] } });
  Sync.forget(cur, PATH, cur.food[DAY], 0);
  cur.food[DAY].splice(0, 1);
  cur.meta.updated = Sync.stamp(cur);
  const doc = Sync.importBackup(cur, { food: { [DAY]: [f1File()] } });
  assert.equal(doc.food[DAY].length, 1);
  assert.equal(doc.food[DAY][0].protein, 4);
  const again = Sync.reconcile(null, copy(doc), copy(cur), null).doc;
  assert.equal(again.food[DAY].length, 1, "the revival outlives the old tombstone on the next sync");
});

test("foodId: an entry's own id, else one derived from its legacy key and copy number, the same on every device", () => {
  const list = [withId("f9", "Shake"), legacy("Eggs"), legacy("Eggs"), legacy("Rice")];
  assert.equal(Sync.foodId(list, 0), "f9");
  const eggs = Sync.foodId(list, 1), rice = Sync.foodId(list, 3);
  assert.match(eggs, /^L[0-9a-z]+$/);
  assert.equal(Sync.foodId(copy(list), 1), eggs, "deterministic");
  assert.equal(Sync.foodId(list, 2), eggs, "identical copies derive from the last copy number, like forget");
  assert.notEqual(Sync.foodId(list.slice(0, 2), 1), eggs, "with one copy left the next edit gets another id");
  assert.notEqual(rice, eggs);
});

/* ---------- Daily-Stack-only backups ---------- */

test("a backup holding only Daily Stack checks is restorable", () => {
  const file = { stack: { [DAY]: { creatine: true, creatineTs: 5, ts: 5 } } };
  assert.equal(Sync.isBackup(file), true);
  assert.equal(Sync.isBackup({ stack: { [DAY]: { electrolytes: false, electrolytesTs: 9 } } }), true, "an uncheck is a habit value too");
  const doc = Sync.importBackup(Sync.normalize({}), file);
  assert.equal(doc.stack[DAY].creatine, true);
});

test("empty or unreadable stack days don't make a backup", () => {
  assert.equal(Sync.isBackup({ stack: {} }), false);
  assert.equal(Sync.isBackup({ stack: { [DAY]: {} } }), false);
  assert.equal(Sync.isBackup({ stack: { [DAY]: { ts: 5 } } }), false);
  assert.equal(Sync.isBackup({ stack: { [DAY]: { creatine: "yes", creatineTs: "x" } } }), false);
  assert.equal(Sync.isBackup({ stack: { [DAY]: null, [NEXT]: 4 } }), false);
  assert.equal(Sync.isBackup({ stack: [] }), false);
});
