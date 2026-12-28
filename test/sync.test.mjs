import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const Sync = createRequire(import.meta.url)("../sync.js");
const copy = (x) => JSON.parse(JSON.stringify(x));
const DAY = "2026-12-28";

const seen = () => Sync.normalize({
  meta: { updated: 1000 },
  weights: [{ d: DAY, v: 230 }],
  settings: { eatBack: false, targets: { train: { cal: 1900 } } },
  log: { [DAY]: { kind: "push", finished: false, exercises: [{ name: "Bench", scheme: "4 × 6", target: 4, done: 0 }, { name: "Dip", scheme: "3 × 8", target: 3, done: 0 }] } },
});
/* two devices that both last synced seen(), each then edited */
function diverge(editMine, editTheirs, base = seen()) {
  const mine = copy(base), theirs = copy(base);
  editTheirs(theirs); theirs.meta.updated = 2000;
  editMine(mine); mine.meta.updated = 3000;
  return Sync.reconcile(base, mine, theirs, null).doc;
}

test("a stale value does not override a newer edit, even from the device that saved last", () => {
  const doc = diverge((m) => m.memory.push("x"), (t) => { t.weights[0].v = 229; t.settings.eatBack = true; });
  assert.equal(doc.weights[0].v, 229);
  assert.equal(doc.settings.eatBack, true);
});

test("sets ticked on different exercises on two devices are both kept", () => {
  const doc = diverge((m) => (m.log[DAY].exercises[0].done = 3), (t) => (t.log[DAY].exercises[1].done = 2));
  assert.deepEqual(doc.log[DAY].exercises.map((x) => x.done), [3, 2]);
});

test("clearing a setting or a day's kind sticks", () => {
  const doc = diverge((m) => { m.settings.targets = null; m.log[DAY].kind = null; }, () => {});
  assert.equal(doc.settings.targets, null);
  assert.equal(doc.log[DAY].kind, null);
});

test("a deleted exercise stays deleted, and can be added again", () => {
  const mine = seen();
  Sync.forget(mine, `log.${DAY}.exercises`, mine.log[DAY].exercises, 0);
  mine.log[DAY].exercises.splice(0, 1);
  mine.meta.updated = Sync.stamp(mine);
  const gone = Sync.reconcile(seen(), mine, seen(), null).doc;
  assert.deepEqual(gone.log[DAY].exercises.map((x) => x.name), ["Dip"]);

  const again = copy(gone);
  again.log[DAY].exercises.push({ name: "Bench", done: 0, ts: Sync.stamp(again) });
  again.meta.updated = Sync.stamp(again);
  const back = Sync.reconcile(gone, again, gone, null).doc;
  assert.deepEqual(back.log[DAY].exercises.map((x) => x.name).sort(), ["Bench", "Dip"]);
});

test("a new device's defaults never replace what is in the cloud", () => {
  const fresh = Sync.normalize({ meta: { updated: 9000 }, settings: { eatBack: false, defaultShoe: "evo" }, log: { [DAY]: { finished: false, exercises: [] } } });
  const cloud = seen();
  cloud.settings = { eatBack: true, defaultShoe: "s2" };
  cloud.log[DAY].finished = true;
  cloud.runProfile = { goalRace: "Half" };
  const { doc, push } = Sync.reconcile(null, fresh, cloud, fresh);
  assert.equal(doc.settings.eatBack, true);
  assert.equal(doc.settings.defaultShoe, "s2");
  assert.equal(doc.log[DAY].finished, true);
  assert.equal(doc.log[DAY].exercises.length, 2);
  assert.deepEqual(doc.runProfile, { goalRace: "Half" });
  assert.equal(push, false);
});

test("a base newer than the local copy is ignored", () => {
  const lost = Sync.normalize({ meta: { updated: 5 } });
  const cloud = seen();
  cloud.runProfile = { goalRace: "Half" };
  const { doc } = Sync.reconcile(cloud, lost, cloud, lost);
  assert.deepEqual(doc.runProfile, { goalRace: "Half" });
  assert.equal(doc.weights.length, 1);
});

test("nothing to say means nothing to write", () => {
  assert.equal(Sync.reconcile(seen(), seen(), seen(), seen()).push, false);
  assert.equal(Sync.reconcile(null, Sync.normalize({}), {}, null).push, false);
});

test("only a state document is accepted from the backend", () => {
  assert.ok(Sync.isDoc({}) && Sync.isDoc(seen()));
  for (const bad of [null, [], "", { error: "unauthorized" }]) assert.equal(Sync.isDoc(bad), false);
});
