// Run from the repo root: node --test test/*.test.mjs worker/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { API, backend, count, device, history } from "./app-harness.mjs";

const FULL = count(history());
const has = (doc, lift) => doc.lifts.some((x) => x.lift === lift);
const foods = (doc) => Object.values(doc.food).flat().map((x) => x.name);
/* a device that was already connected and in sync */
async function synced(server) {
  const d = await device(server).open();
  await d.connect();
  return d;
}
function assertHistory(doc) {
  const c = count(doc);
  for (const k of Object.keys(FULL)) assert.ok(c[k] >= FULL[k], `${k}: ${c[k]} of ${FULL[k]} left`);
}

test("new device: logging before and after connecting sync only adds to the cloud", async () => {
  const server = backend(history());
  const fresh = await device(server).open();
  await fresh.logLift("Deadlift", 315, 3); // sync not set up yet
  await fresh.connect();
  await fresh.logFood("Eggs", 140);
  const cloud = server.state();
  assertHistory(cloud);
  assert.ok(has(cloud, "Deadlift") && foods(cloud).includes("Eggs"));
  assert.equal(cloud.settings.eatBack, true);
  assert.equal(cloud.settings.targets.train.cal, 2000);
  assertHistory(fresh.local());
});

test("new device: connecting without logging anything writes nothing", async () => {
  const server = backend(history());
  const fresh = await synced(server);
  assert.equal(server.puts, 0);
  assertHistory(fresh.local());
});

test("new device with logs from before the first pull finished", async () => {
  const server = backend(history());
  const storage = new Map([["platform.cfg", JSON.stringify({ url: API, tok: "test-token" })]]);
  const d = device(server, storage);
  d.online = false;
  await d.open();
  await d.logFood("Rice", 200);
  await d.reconnect();
  assertHistory(server.state());
  assert.ok(foods(server.state()).includes("Rice"));
});

test("stale resident app: a lift logged on the desktop survives the phone's next log", async () => {
  const server = backend(history());
  const phone = await synced(server);
  const desktop = await synced(server);
  await desktop.logLift("Press", 135, 5);
  await phone.logFood("Yogurt", 90);
  assert.ok(has(server.state(), "Press"), "desktop lift was overwritten");
  assert.ok(foods(server.state()).includes("Yogurt"));
  assert.ok(has(phone.local(), "Press"));
});

test("returning to the app pulls what other devices logged", async () => {
  const server = backend(history());
  const phone = await synced(server);
  const desktop = await synced(server);
  await desktop.logLift("Row", 155, 8);
  await phone.foreground();
  assert.ok(has(phone.local(), "Row"));
  assert.match(phone.shown("sBody"), /Row/);
});

test("reset clears the device, leaves the cloud alone, and the data comes back", async () => {
  const server = backend(history());
  const phone = await synced(server);
  await phone.reset();
  assert.deepEqual(phone.errors, []);
  assert.equal(count(phone.local()).lifts, 0);
  assertHistory(server.state());
  await phone.logFood("Banana", 100);
  assertHistory(server.state());
  assertHistory(phone.local());
  assert.ok(foods(server.state()).includes("Banana"));
});

test("reset then reopen", async () => {
  const server = backend(history());
  const phone = await synced(server);
  await phone.reset();
  const reopened = await device(server, phone.storage).open();
  assert.deepEqual(reopened.errors, []);
  assertHistory(reopened.local());
  assertHistory(server.state());
});

test("offline: nothing is written blind, and both sides' logs merge on reconnect", async () => {
  const server = backend(history());
  const phone = await synced(server);
  const desktop = await synced(server);
  phone.online = false;
  await phone.logLift("Curl", 35, 12);
  await phone.logWeight(231.4);
  await desktop.logLift("Dip", 45, 10);
  await phone.reconnect();
  const cloud = server.state();
  assert.ok(has(cloud, "Curl") && has(cloud, "Dip"));
  assert.ok(cloud.weights.some((x) => x.v === 231.4));
  assertHistory(cloud);
});

test("offline edits survive closing and reopening the app", async () => {
  const server = backend(history());
  const phone = await synced(server);
  phone.online = false;
  await phone.logLift("Curl", 35, 12);
  const desktop = await synced(server);
  await desktop.logLift("Dip", 45, 10);
  const reopened = await device(server, phone.storage).open();
  assert.ok(has(server.state(), "Curl") && has(server.state(), "Dip"));
  assert.ok(has(reopened.local(), "Curl") && has(reopened.local(), "Dip"));
});

test("a lagging KV read does not undo what was just saved", async () => {
  const server = backend(history());
  const phone = await synced(server);
  const before = JSON.stringify(server.state());
  await phone.logLift("Press", 135, 5);
  server.staleReads.push(before, "{}");
  await phone.foreground();
  await phone.foreground();
  assert.ok(has(phone.local(), "Press"));
  assert.ok(has(server.state(), "Press"));
  assertHistory(server.state());
});

test("an old cached tab that sends no revision can't overwrite the cloud", async () => {
  const server = backend(history());
  const phone = await synced(server);
  await phone.logLift("Press", 135, 5);
  const blind = await server.put({ log: {}, weights: [], waist: [], lifts: [], runs: [], food: {}, dtype: {}, meta: { updated: Date.now() + 5000 } });
  assert.equal(blind.status, 409);
  const body = await blind.json();
  assert.ok(Number(body.rev) >= 1 && has(body.state, "Press")); // it gets the current copy to merge with instead
  await phone.foreground();
  assertHistory(server.state());
  assert.ok(has(server.state(), "Press"));
});

test("the classic app sends the revision it read, and on 409 merges with the newer copy and saves again", async () => {
  const server = backend(history());
  const desktop = await synced(server);
  const sent = [], statuses = [];
  let interleave = null;
  // the phone's own view of the server: records its saves, and lets the desktop save between its read and write
  const phoneServer = { ...server, request: async (url, init = {}) => {
    const isPut = new URL(url).pathname === "/state" && init.method === "PUT";
    if (isPut) {
      sent.push(new Headers(init.headers).get("X-State-Rev"));
      if (interleave) { const run = interleave; interleave = null; await run(); }
    }
    const r = await server.request(url, init);
    if (isPut) statuses.push(r.status);
    return r;
  } };
  const phone = await device(phoneServer).open();
  await phone.connect();
  const rev = Number((await server.get()).headers.get("X-State-Rev"));
  interleave = () => desktop.logLift("Press", 135, 5);
  await phone.logLift("Row", 155, 8);
  assert.deepEqual(statuses, [409, 200]);
  assert.equal(sent[0], String(rev)); // the revision from its read, not a blind save
  assert.equal(sent[1], String(rev + 1)); // then the revision the 409 handed back
  const cloud = server.state();
  assert.ok(has(cloud, "Press") && has(cloud, "Row"));
  assert.ok(has(phone.local(), "Press"));
  assertHistory(cloud);
  assert.deepEqual(phone.errors, []);
});

test("the classic app: two 409s in a row never undo the other device's newer value", async () => {
  const server = backend(history());
  const cal = () => server.state().settings.targets.train.cal;
  /* another device saves between this phone's read and write: one setting goes 2000 -> 2001 -> 2002 */
  const otherDevice = (n) => async () => {
    const r = await server.get();
    const doc = await r.json();
    doc.settings.targets.train.cal = n;
    doc.meta.updated = Math.max(Date.now(), doc.meta.updated + 1); // as Sync.stamp does
    assert.equal((await server.put(doc, { "X-State-Rev": r.headers.get("X-State-Rev") })).status, 200);
  };
  let interleave = [];
  const statuses = [];
  const phoneServer = { ...server, request: async (url, init = {}) => {
    const isPut = new URL(url).pathname === "/state" && init.method === "PUT";
    if (isPut && interleave.length) await interleave.shift()();
    const r = await server.request(url, init);
    if (isPut) statuses.push(r.status);
    return r;
  } };
  // a phone whose clock runs ahead, so it wins real conflicts: the other device's value must not look like one
  const ahead = { ...history(), meta: { updated: Date.now() + 600_000 } };
  const phone = await device(phoneServer, new Map([["platform.v2", JSON.stringify(ahead)]])).open();
  await phone.connect();
  statuses.length = 0;
  interleave = [otherDevice(2001), otherDevice(2002)];
  await phone.logLift("Row", 155, 8);
  assert.deepEqual(statuses, [409, 409, 200]);
  assert.equal(cal(), 2002);
  assert.equal(phone.local().settings.targets.train.cal, 2002);
  assert.ok(has(server.state(), "Row"));
});

test("a deleted lift stays deleted on every device", async () => {
  const server = backend(history());
  const phone = await synced(server);
  const desktop = await synced(server);
  const before = server.state().lifts.length;
  await phone.deleteLift(0);
  await desktop.logFood("Toast", 80); // desktop still holds the deleted lift
  await phone.foreground();
  for (const doc of [server.state(), phone.local(), desktop.local()]) {
    assert.equal(doc.lifts.length, before - 1);
    assert.ok(!doc.lifts.some((x) => x.wt === 185));
  }
});

test("two identical sets are both kept, and deleting one removes one", async () => {
  const server = backend(history());
  const phone = await synced(server);
  await phone.logLift("Squat", 225, 5);
  await phone.logLift("Squat", 225, 5);
  const squats = () => server.state().lifts.filter((x) => x.lift === "Squat").length;
  assert.equal(squats(), 2);
  await phone.deleteLift(phone.local().lifts.findIndex((x) => x.lift === "Squat"));
  await phone.foreground();
  assert.equal(squats(), 1);
});

test("upgrading a v51 device: offline edits are pushed, newer cloud edits are kept", async () => {
  const old = history(1000);
  const cloud = history(2000);
  cloud.lifts.push({ lift: "Press", wt: 135, reps: 5, d: "2026-11-04" });
  cloud.weights[0].v = 199.5;
  const server = backend(cloud);
  const storage = new Map([["platform.v2", JSON.stringify(old)], ["platform.cfg", JSON.stringify({ url: API, tok: "test-token" })]]);
  const phone = await device(server, storage).open();
  assert.ok(has(phone.local(), "Press"));
  assert.equal(server.state().weights[0].v, 199.5);
  assertHistory(server.state());
});

test("importing an empty or unrelated file removes nothing", async () => {
  const server = backend(history());
  const phone = await synced(server);
  await phone.importFile("{}");
  await phone.importFile("[]");
  await phone.importFile(JSON.stringify({ log: {}, lifts: [], food: {} }));
  assertHistory(phone.local());
  assertHistory(server.state());
});

test("importing a backup brings back a record deleted since", async () => {
  const server = backend(history());
  const phone = await synced(server);
  const backup = JSON.stringify(phone.local());
  await phone.deleteLift(0);
  await phone.importFile(backup);
  await phone.foreground();
  assert.ok(server.state().lifts.some((x) => x.wt === 185));
  assertHistory(server.state());
});

test("Health Auto Export keeps its own store, and the app still reads it", async () => {
  const server = backend(history());
  const phone = await synced(server);
  const today = new Date().toLocaleDateString("sv");
  const push = { data: { workouts: [{ name: "Outdoor Run", start: `${today} 07:00:00 -0500`, end: `${today} 07:30:00 -0500`, duration: 1800, distance: { qty: 3.1, units: "mi" }, activeEnergyBurned: { qty: 310, units: "kcal" } }] } };
  assert.equal((await server.pushHealth(push)).status, 200);
  const health = JSON.stringify(server.healthDoc());
  await phone.logLift("Press", 135, 5);
  await phone.foreground();
  await phone.reset();
  await phone.foreground();
  assert.equal(JSON.stringify(server.healthDoc()), health);
  assert.equal(server.state().health, undefined);
  assert.match(phone.shown("healthSync"), /Last synced/);
});
