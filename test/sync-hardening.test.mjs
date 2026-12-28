// Malformed backups and cloud copies are rejected or cleaned up, never thrown on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const Sync = createRequire(import.meta.url)("../sync.js");
const DAY = "2026-12-28";
const good = () => Sync.normalize({
  meta: { updated: 1000 },
  lifts: [{ lift: "Bench", wt: 225, reps: 5, d: DAY, ts: 1 }],
  runs: [{ mi: 3.1, t: "30:00", d: DAY }],
  food: { [DAY]: [{ name: "Eggs", cal: 140, protein: 12, ts: 2 }] },
  log: { [DAY]: { kind: "push", exercises: [{ name: "Bench", target: 4, done: 1 }] } },
});

const MALFORMED = [
  ["a null run", { runs: [null] }],
  ["a food day that is one object", { food: { [DAY]: { name: "x" } } }],
  ["a list field that is not a list", { runs: { mi: 3 } }],
  ["a map field that is a list", { food: [] }],
  ["a string where lifts belong", { lifts: "bench 225x5" }],
  ["primitives inside lists", { lifts: [1, "two", true], weights: [null, 7], chat: [null] }],
  ["records missing their key fields", { lifts: [{ wt: 225 }], runs: [{ mi: "x", d: DAY }], weights: [{ v: 230 }] }],
  ["a log day that is not an object", { log: { [DAY]: "push" } }],
  ["exercises that are not a list", { log: { [DAY]: { exercises: "Bench" } } }],
  ["exercise entries without names", { log: { [DAY]: { exercises: [null, 5, { done: 1 }] } } }],
  ["a day kind no build knows", { log: { [DAY]: { kind: "bad" } } }],
  ["a day kind that is not a string", { log: { [DAY]: { kind: { rest: true } } } }],
  ["a day kind named after an Object method", { log: { [DAY]: { kind: "constructor" } } }],
  ["a non-object", "hello"],
  ["an array", [{ lifts: [] }]],
  ["null", null],
  ["an empty object", {}],
  ["nothing known", { hello: "world" }],
];

for (const [name, file] of MALFORMED) {
  test(`isBackup rejects ${name}, and nothing throws`, () => {
    assert.equal(Sync.isBackup(file), false);
    assert.doesNotThrow(() => Sync.normalize(JSON.parse(JSON.stringify(file))));
    assert.doesNotThrow(() => Sync.importBackup(good(), file));
  });

  test(`reconcile survives a cloud copy with ${name}`, () => {
    const mine = good();
    let out;
    assert.doesNotThrow(() => { out = Sync.reconcile(null, mine, file, null); });
    assert.equal(out.doc.lifts.length, 1); // what this device has is never lost
    assert.equal(out.doc.food[DAY].length, 1);
    assert.ok(Array.isArray(out.doc.runs) && out.doc.runs.every((r) => r && typeof r === "object"));
    for (const day of Object.keys(out.doc.food)) assert.ok(Array.isArray(out.doc.food[day]), "food days are lists");
  });
}

test("a local copy with junk is cleaned on load instead of breaking the app", () => {
  const d = Sync.normalize({ runs: [null, { mi: "3.1", t: 1800, d: DAY }], food: { [DAY]: { name: "x" }, "2026-12-27": [null, { name: "Rice", cal: "200" }] }, dtype: { [DAY]: "maybe" }, meta: { deleted: { a: "x", b: 5 } } });
  assert.deepEqual(d.runs, [{ mi: 3.1, t: "1800", d: DAY }]);
  assert.equal(d.food[DAY], undefined);
  assert.deepEqual(d.food["2026-12-27"], [{ name: "Rice", cal: 200 }]);
  assert.deepEqual(d.dtype, {});
  assert.deepEqual(d.meta.deleted, { b: 5 });
});

test("unreadable numbers become 0, never NaN later", () => {
  const d = Sync.normalize({ log: { [DAY]: { exercises: [{ name: "Bench", target: "x", done: null }] } }, lifts: [{ lift: "Row", wt: null, reps: "8", d: DAY }] });
  assert.deepEqual(d.log[DAY].exercises[0], { name: "Bench", target: 0, done: 0 });
  assert.deepEqual(d.lifts[0], { lift: "Row", wt: 0, reps: 8, d: DAY });
});

test("a backup with one bad record imports the good ones", () => {
  const file = { lifts: [null, { lift: "Squat", wt: 315, reps: 3, d: DAY }], food: { [DAY]: [{ name: "Oats", cal: 300, protein: 10 }, "junk"] } };
  assert.equal(Sync.isBackup(file), true);
  const doc = Sync.importBackup(good(), file);
  assert.deepEqual(doc.lifts.map((x) => x.lift).sort(), ["Bench", "Squat"]);
  assert.deepEqual(doc.food[DAY].map((x) => x.name).sort(), ["Eggs", "Oats"]);
});

test("a real export still imports", () => {
  assert.equal(Sync.isBackup(JSON.parse(JSON.stringify(good()))), true);
});

test("reconcile does not throw on a null or array remote", () => {
  for (const remote of [null, [], "x"]) assert.doesNotThrow(() => Sync.reconcile(null, good(), remote, null));
});

test("chat is a rolling window of the newest messages on every device", () => {
  const msgs = (from, n) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "m" + (from + i), ts: from + i }));
  const mine = Sync.normalize({ meta: { updated: 3000 }, chat: msgs(1, 90) });
  const theirs = Sync.normalize({ meta: { updated: 2000 }, chat: msgs(50, 90) });
  const { doc } = Sync.reconcile(null, mine, { ...theirs, lifts: [{ lift: "x", wt: 1, reps: 1, d: DAY }] }, null);
  assert.equal(doc.chat.length, Sync.CHAT_MAX);
  assert.equal(doc.chat.at(-1).content, "m139");
  assert.equal(Sync.normalize({ chat: msgs(1, 250) }).chat.length, Sync.CHAT_MAX);
});

test("an unknown day kind is dropped on load, and the rest of the day survives", () => {
  const d = Sync.normalize({ log: { [DAY]: { kind: "bad", finished: true, exercises: [{ name: "Bench", target: 3, done: 3 }] }, "2026-12-27": { kind: "rest" } } });
  assert.equal(d.log[DAY].kind, undefined);
  assert.equal(d.log[DAY].exercises.length, 1);
  assert.equal(d.log["2026-12-27"].kind, "rest");
  for (const kind of ["push", "pull", "legs", "arms", "full", "soccer", "rest"]) assert.equal(Sync.normalize({ log: { [DAY]: { kind } } }).log[DAY].kind, kind);
  // a cloud copy carrying one is cleaned during the merge too
  const { doc } = Sync.reconcile(null, good(), { meta: { updated: 2000 }, log: { "2026-12-29": { kind: "bad" } } }, null);
  assert.equal(doc.log["2026-12-29"]?.kind, undefined);
});
