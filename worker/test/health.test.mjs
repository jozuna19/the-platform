// Run from the repo root: node --test worker/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { HealthStore, mergeHealth } from "../src/health.js";

const NOW = Date.parse("2026-12-28T15:00:00Z");
const at = (date, time = "00:00:00") => `${date} ${time} -0500`;
const TODAY = "2026-12-28";
const metric = (name, data, units) => ({ data: { metrics: [{ name, units, data }] } });
const workouts = (...list) => ({ data: { workouts: list } });
const run = (extra) => ({ name: "Outdoor Run", start: at(TODAY, "07:00:00"), end: at(TODAY, "07:30:00"), duration: 1800, ...extra });
const DAILY = { aggregation: "days", period: "Default" };
const merge = (hs, body, headers, now = NOW) => { mergeHealth(hs, body, headers, now); return hs; };

// A `health:john` value in the shape the previous Worker wrote.
const legacy = () => ({
  "2026-12-01": {
    kcalToday: 500,
    workouts: [{ id: "old-1", type: "Outdoor Run", kcal: 500, min: 45, mi: 4.1, start: at("2026-12-01", "07:00:00"), end: null, raw: {}, ts: 1 }],
    metrics: { steps: 9000 }, recovery: { hrv: 48, rhr: 55 }, rsamples: { hrv: { a: 48 }, rhr: { a: 55 } }, updated: 1,
  },
  "2026-12-27": { kcalToday: 320, workouts: [{ id: "1766846000000", type: "Soccer", kcal: 320, min: 60, ts: 1 }], updated: 1 },
  "2026-12-28": { kcalToday: 0, workouts: [], samples: { steps: { [at(TODAY, "08:00:00")]: 3000 } }, metrics: { steps: 3000 }, updated: NOW },
});

test("stored days a push does not mention are left as they were", () => {
  const before = legacy();
  const after = merge(legacy(), metric("step_count", [{ date: at(TODAY, "09:00:00"), qty: 2000 }]));
  assert.deepEqual(after["2026-12-27"], before["2026-12-27"]);
  const { samples, ...old } = before["2026-12-01"];
  assert.deepEqual(after["2026-12-01"], old);
  assert.equal(after[TODAY].metrics.steps, 5000);
});

test("a daily total replaces stored samples instead of adding to them", () => {
  const hs = merge(legacy(), metric("step_count", [{ date: at(TODAY), qty: 5000 }]), DAILY);
  assert.equal(hs[TODAY].metrics.steps, 5000);
  merge(hs, metric("step_count", [{ date: at(TODAY), qty: 4800 }]), DAILY);
  assert.equal(hs[TODAY].metrics.steps, 4800);
});

test("a midnight point without HAE headers is treated as a daily total", () => {
  assert.equal(merge(legacy(), metric("step_count", [{ date: at(TODAY), qty: 5000 }]))[TODAY].metrics.steps, 5000);
});

test("Since Last Sync keeps adding samples", () => {
  const hs = merge(legacy(), metric("step_count", [{ date: at(TODAY), qty: 200 }]), { aggregation: "days", period: "Since Last Sync" });
  assert.equal(hs[TODAY].metrics.steps, 3200);
});

test("a late partial sync cannot shrink a pruned day", () => {
  const hs = merge(legacy(), metric("step_count", [{ date: at("2026-12-01", "21:00:00"), qty: 50 }]));
  assert.equal(hs["2026-12-01"].metrics.steps, 9000);
});

test("batches for one old day accumulate", () => {
  const hs = merge({}, metric("step_count", [{ date: at("2026-12-10", "08:00:00"), qty: 4000 }]));
  merge(hs, metric("step_count", [{ date: at("2026-12-10", "20:00:00"), qty: 3000 }]));
  assert.equal(hs["2026-12-10"].metrics.steps, 7000);
});

test("kJ, km and kg are converted", () => {
  const hs = merge({}, metric("active_energy", [{ date: at(TODAY), qty: 2092 }], "kJ"), DAILY);
  merge(hs, metric("walking_running_distance", [{ date: at(TODAY), qty: 10 }], "km"), DAILY);
  merge(hs, metric("weight_body_mass", [{ date: at(TODAY), qty: 109 }], "kg"), DAILY);
  assert.equal(hs[TODAY].metrics.move, 500);
  assert.equal(Math.round(hs[TODAY].metrics.distanceMi * 100), 621);
  assert.equal(hs[TODAY].body.weightLb, 240.3);
});

test("unsummarized sleep is totalled and overlapping sources count once", () => {
  const seg = (a, b, value, qty) => ({ startDate: a, endDate: b, sleepEnd: at(TODAY, "07:00:00"), value, qty });
  const hs = merge({}, metric("sleep_analysis", [
    seg(at("2026-12-27", "23:00:00"), at(TODAY, "05:00:00"), "Core", 6),
    seg(at(TODAY, "04:00:00"), at(TODAY, "05:00:00"), "Core", 1),
    seg(at(TODAY, "05:00:00"), at(TODAY, "05:30:00"), "REM", 0.5),
    seg(at(TODAY, "05:30:00"), at(TODAY, "05:45:00"), "Awake", 0.25),
  ]));
  assert.equal(hs[TODAY].recovery.sleepHrs, 6.5);
  assert.equal(hs[TODAY].recovery.sleep.awake, 0.25);
});

test("sleep segments without sleepEnd: UTC and local stamps put one night on one morning", () => {
  const night = (...ends) => merge({}, metric("sleep_analysis", ends.map(([startDate, endDate]) => ({ startDate, endDate, value: "Core" }))));
  const days = (hs) => Object.keys(hs).filter((d) => hs[d].recovery).map((d) => [d, hs[d].recovery.sleepHrs]);
  // 9 pm to 11 pm and 11 pm to 1 am in New York: both end on a January 2 UTC date, one of them on January 1 here
  assert.deepEqual(days(night(["2027-01-02T02:00:00Z", "2027-01-02T04:00:00Z"], ["2027-01-02T04:00:00Z", "2027-01-02T06:00:00Z"])), [["2027-01-02", 4]]);
  assert.deepEqual(days(night([at("2027-01-01", "21:00:00"), at("2027-01-01", "23:00:00")], [at("2027-01-01", "23:00:00"), at("2027-01-02", "01:00:00")])), [["2027-01-02", 4]]);
  // 6:30 pm UTC is an afternoon here: that nap stays on its own day
  assert.deepEqual(days(night(["2027-01-02T17:30:00Z", "2027-01-02T18:30:00Z"])), [["2027-01-02", 1]]);
  // in summer 6 pm is 22:00Z, and a month's last evening moves to the next month
  assert.deepEqual(days(night(["2026-07-31T21:00:00Z", "2026-07-31T21:59:00Z"])).map((x) => x[0]), ["2026-07-31"]);
  assert.deepEqual(days(night(["2026-07-31T21:00:00Z", "2026-07-31T22:00:00Z"])).map((x) => x[0]), ["2026-08-01"]);
});

test("a clipped night does not overwrite the full one", () => {
  const night = (totalSleep) => metric("sleep_analysis", [{ date: at(TODAY), totalSleep }]);
  const hs = merge({}, night(7.4), DAILY);
  merge(hs, night(6.1), DAILY);
  assert.equal(hs[TODAY].recovery.sleepHrs, 7.4);
});

test("the same run from two sources counts once", () => {
  const hs = merge({}, workouts(
    run({ id: "watch", activeEnergyBurned: { qty: 400 }, heartRate: { avg: { qty: 150 } } }),
    run({ id: "strava", name: "Running", activeEnergyBurned: { qty: 390 } }),
  ));
  assert.equal(hs[TODAY].workouts.length, 1);
  assert.equal(hs[TODAY].kcalToday, 400);
  merge(hs, workouts(run({ id: "strava", name: "Running", activeEnergyBurned: { qty: 390 } })));
  assert.equal(hs[TODAY].workouts.length, 1);
  assert.equal(hs[TODAY].kcalToday, 400);
});

test("duplicates already stored collapse when re-sent", () => {
  const stored = (id, kcal) => ({ id, type: "Outdoor Run", kcal, min: 30, mi: 3, start: at(TODAY, "07:00:00"), end: at(TODAY, "07:30:00"), raw: {}, ts: 1 });
  const hs = { [TODAY]: { kcalToday: 790, workouts: [stored("watch", 400), stored("strava", 390)] } };
  merge(hs, workouts(run({ id: "watch", activeEnergyBurned: { qty: 400 } })));
  assert.equal(hs[TODAY].workouts.length, 1);
  assert.equal(hs[TODAY].kcalToday, 400);
});

test("a re-sent workout takes the newer values", () => {
  const hs = merge({}, workouts(run({ id: "w", activeEnergyBurned: { qty: 400 }, distance: { qty: 3.1, units: "mi" } })));
  merge(hs, workouts(run({ id: "w", activeEnergyBurned: { qty: 450 } })));
  assert.equal(hs[TODAY].workouts[0].kcal, 450);
  assert.equal(hs[TODAY].workouts[0].mi, 3.1);
});

test("an updated workout keeps its place in the day's list", () => {
  const second = run({ id: "b", start: at(TODAY, "18:00:00"), end: at(TODAY, "18:30:00") });
  const hs = merge({}, workouts(run({ id: "a" }), second));
  merge(hs, workouts(run({ id: "a" })));
  assert.deepEqual(hs[TODAY].workouts.map((w) => w.id), ["a", "b"]);
});

test("back to back sessions of one kind stay separate", () => {
  const hs = merge({}, workouts(run({ id: "a" }), run({ id: "b", start: at(TODAY, "07:30:00"), end: at(TODAY, "08:00:00") })));
  assert.equal(hs[TODAY].workouts.length, 2);
});

test("UTC stamps are filed on the Atlanta date, including a row stored on the wrong day", () => {
  const hs = { "2026-12-29": { kcalToday: 300, workouts: [{ id: "u", type: "Outdoor Run", kcal: 300, min: 30, start: "2026-12-29T01:30:00Z" }] } };
  merge(hs, workouts({ id: "u", name: "Outdoor Run", start: "2026-12-29T01:30:00Z", duration: 1800, activeEnergyBurned: { qty: 300 } }));
  assert.equal(hs[TODAY].kcalToday, 300);
  assert.equal(hs["2026-12-29"].kcalToday, 0);
});

test("Shortcut shape: re-sends do not duplicate and its calorie total survives HAE pushes", () => {
  const shortcut = { date: TODAY, workout: { type: "Run", kcal: 400 } };
  const hs = merge(merge({}, shortcut), shortcut);
  assert.equal(hs[TODAY].workouts.length, 1);
  assert.equal(hs[TODAY].kcalToday, 400);
  merge(hs, { date: TODAY, kcalToday: 600 });
  merge(hs, metric("step_count", [{ date: at(TODAY), qty: 100 }]), DAILY);
  merge(hs, workouts(run({ id: "w", start: at(TODAY, "18:00:00"), end: at(TODAY, "18:30:00"), activeEnergyBurned: { qty: 200 } })));
  assert.equal(hs[TODAY].kcalToday, 600);
});

function fakeEnv(initial) {
  const kv = new Map(initial ? [["health:john", { value: initial, metadata: null }]] : []);
  const storage = new Map();
  const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
  const env = {
    APP_TOKEN: "t",
    PLATFORM_STATE: {
      get: async (k) => kv.get(k)?.value ?? null,
      getWithMetadata: async (k) => { await pause(); return kv.get(k) ?? { value: null, metadata: null }; },
      put: async (k, value, opts) => { await pause(); kv.set(k, { value, metadata: opts?.metadata ?? null }); },
    },
  };
  const ctx = {
    storage: {
      get: async (k) => (Array.isArray(k) ? new Map(k.map((x) => [x, storage.get(x)])) : storage.get(k)),
      put: async (entries) => Object.entries(entries).forEach(([k, v]) => storage.set(k, v)),
    },
  };
  const store = new HealthStore(ctx, env);
  env.HEALTH_STORE = { idFromName: (n) => n, get: () => ({ fetch: (url, init) => store.fetch(new Request(url, init)) }) };
  const call = (method, body, headers) => worker.fetch(new Request("https://x/health", { method, body, headers: { Authorization: "Bearer t", ...headers } }), env);
  return { kv, call, post: (b, h) => call("POST", JSON.stringify(b), h), get: () => call("GET").then((r) => r.json()) };
}

test("simultaneous posts all survive and the response shape is unchanged", async () => {
  const api = fakeEnv(JSON.stringify(legacy()));
  const replies = await Promise.all([
    api.post(metric("step_count", [{ date: at(TODAY), qty: 5000 }]), { "automation-aggregation": "days" }),
    api.post(metric("resting_heart_rate", [{ date: at(TODAY), qty: 55 }]), { "automation-aggregation": "days" }),
    api.post(workouts(run({ id: "a" }))),
  ]);
  assert.deepEqual(await Promise.all(replies.map((r) => r.json())), [{ ok: true, imported: 0 }, { ok: true, imported: 0 }, { ok: true, imported: 1 }]);
  const hs = await api.get();
  assert.equal(hs[TODAY].metrics.steps, 5000);
  assert.equal(hs[TODAY].recovery.rhr, 55);
  assert.equal(hs[TODAY].workouts.length, 1);
  assert.equal(hs["2026-12-01"].metrics.steps, 9000);
});

test("a KV value written outside the store is adopted once, and a stale read of it is ignored", async () => {
  const original = JSON.stringify(legacy());
  const api = fakeEnv(original);
  await api.post(workouts(run({ id: "a" })));
  api.kv.set("health:john", { value: original, metadata: null });
  await api.post(metric("resting_heart_rate", [{ date: at(TODAY), qty: 55 }]));
  assert.equal((await api.get())[TODAY].workouts.length, 1);
  api.kv.set("health:john", { value: "{}", metadata: null });
  await api.post(workouts(run({ id: "b", start: at(TODAY, "18:00:00"), end: at(TODAY, "18:30:00") })));
  assert.deepEqual((await api.get())[TODAY].workouts.map((w) => w.id), ["b"]);
});

test("a body that is not JSON still returns 500 with an error", async () => {
  const reply = await fakeEnv().call("POST", "nope");
  assert.equal(reply.status, 500);
  assert.ok((await reply.json()).error);
});
