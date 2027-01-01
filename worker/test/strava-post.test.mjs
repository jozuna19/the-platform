// POST /strava/post and the activity:write permission: nothing goes out without both, nothing goes out twice, and no
// answer carries a token. Strava itself is pretended.
// Run from the repo root: node --test worker/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { PostLedger } from "../src/index.js";

const DAY = "2027-01-05";
const LIFT = { key: "lift:" + DAY, sport: "WeightTraining", name: "Push workout", description: "1 exercise · 3 sets", start: DAY + "T18:05:00", elapsed: 900 };
const ON = { meta: { updated: 9 }, lifts: [], settings: { stravaPost: { on: true, ts: 5 } } };
const SCOPE = "read,activity:write,activity:read_all";
const SECRETS = ["ACCESS-1", "REFRESH-1", "ACCESS-2", "REFRESH-2", "CLIENT-SECRET"];
const reply = (status, body = {}) => new Response(JSON.stringify(body), { status });

/* create: answers each POST /activities in turn (the last one repeats). list: what is on Strava. */
function setup({ binding = true, doc = ON, scope = SCOPE, tokens = {}, create = [() => reply(201, { id: 77 })], list = () => reply(200, []) } = {}) {
  const kv = new Map(), stored = new Map(), sent = [], lists = [];
  const at = Math.floor(Date.now() / 1000);
  if (doc) kv.set("state:john", JSON.stringify(doc));
  if (tokens) kv.set("strava:john", JSON.stringify({ access_token: "ACCESS-1", refresh_token: "REFRESH-1", expires_at: at + 3600, ...(scope === null ? {} : { scope }), ...tokens }));
  const env = {
    APP_TOKEN: "t", STRAVA_CLIENT_ID: "1", STRAVA_CLIENT_SECRET: "CLIENT-SECRET", APP_URL: "https://app.test/",
    PLATFORM_STATE: {
      get: async (k) => kv.get(k) ?? null,
      getWithMetadata: async (k) => ({ value: kv.get(k) ?? null, metadata: null }),
      put: async (k, v) => void kv.set(k, v),
      delete: async (k) => void kv.delete(k),
    },
  };
  if (binding) {
    const ledger = new PostLedger({ storage: { get: async (k) => stored.get(k), put: async (k, v) => void stored.set(k, structuredClone(v)), delete: async (k) => stored.delete(k) } }, env);
    env.POST_LEDGER = { idFromName: (n) => n, get: () => ({ fetch: (url, init) => ledger.fetch(new Request(url, init)) }) };
  }
  const strava = async (url, init = {}) => {
    const u = new URL(String(url));
    assert.equal(u.hostname, "www.strava.com");
    if (u.pathname === "/oauth/token") return reply(200, { access_token: "ACCESS-2", refresh_token: "REFRESH-2", expires_at: at + 9999, athlete: { firstname: "J" } });
    if (u.pathname === "/api/v3/athlete/activities") { lists.push(u); return list(u); }
    assert.equal(u.pathname + " " + init.method, "/api/v3/activities POST");
    sent.push({ auth: new Headers(init.headers).get("Authorization"), form: Object.fromEntries(new URLSearchParams(init.body)) });
    return create[Math.min(sent.length, create.length) - 1]();
  };
  const call = async (path, body, { method = "POST", auth = "Bearer t" } = {}) => {
    const real = globalThis.fetch, error = console.error, logged = [];
    globalThis.fetch = strava;
    console.error = (...x) => logged.push(x.join(" "));
    try {
      const r = await worker.fetch(new Request("https://api.test" + path, { method, headers: auth ? { Authorization: auth } : {}, body: body === undefined ? undefined : JSON.stringify(body) }), env);
      const text = await r.text();
      for (const s of SECRETS) for (const out of [text, ...logged]) assert.ok(!out.includes(s), path + " leaks " + s);
      return { status: r.status, location: r.headers.get("Location"), body: text.startsWith("{") ? JSON.parse(text) : text };
    } finally { globalThis.fetch = real; console.error = error; }
  };
  const post = async (s = LIFT) => { const r = await call("/strava/post", s); assert.equal(r.status, 200); return r.body; };
  return { call, post, sent, lists, kv, stored, saved: () => JSON.parse(kv.get("strava:john")) };
}
/* lets the minute pass in which a try may still be on its way */
async function later(fn) {
  const real = Date.now;
  Date.now = () => real() + 120_000;
  try { return await fn(); } finally { Date.now = real; }
}

const RUN = { key: "run:" + DAY, sport: "Run", name: "Easy 5", description: "5 mi", start: DAY + "T07:00:00", elapsed: 2700, meters: 8047 };
test("one workout becomes one activity, however often it is sent", async () => {
  const s = setup();
  assert.deepEqual(await s.post(), { ok: true, id: 77 });
  assert.deepEqual(await s.post(), { ok: true, duplicate: true, id: 77 });
  assert.deepEqual(await later(() => s.post({ ...LIFT, name: "Renamed", elapsed: 1200 })), { ok: true, duplicate: true, id: 77 });
  assert.equal(s.sent.length, 1);
  assert.deepEqual(s.sent[0], { auth: "Bearer ACCESS-1", form: {
    name: "Push workout", type: "WeightTraining", sport_type: "WeightTraining", start_date_local: DAY + "T18:05:00Z", elapsed_time: "900", description: "1 exercise · 3 sets",
  } });
});
test("two devices at the same moment post it once", async () => {
  const s = setup({ create: [async () => { await new Promise((r) => setTimeout(r, 20)); return reply(201, { id: 77 }); }] });
  const call = () => s.post();
  const out = await Promise.all([call(), call(), call()]);
  assert.equal(s.sent.length, 1);
  assert.equal(out.filter((x) => x.ok && !x.duplicate).length, 1);
});
test("a try without an answer is looked up before another one is sent", async () => {
  for (const body of [LIFT, RUN]) {
    const there = () => reply(200, [{ id: 88, name: body.name, start_date_local: body.start + "Z" }]);
    for (const lost of [() => { throw new Error("timeout"); }, () => reply(502), () => new Response("<html>", { status: 200 })]) {
      const s = setup({ create: [lost], list: there });
      assert.deepEqual(await s.post(body), { ok: false, reason: "failed" });
      assert.deepEqual(await s.post(body), { ok: false, reason: "busy" });
      assert.deepEqual(await later(() => s.post(body)), { ok: true, duplicate: true, id: 88 });
      assert.equal(s.sent.length, 1);
    }
  }
});
test("when it isn't there, it is sent again; when Strava can't say, it isn't", async () => {
  const gone = setup({ create: [() => reply(502), () => reply(201, { id: 99 })] });
  await gone.post();
  assert.deepEqual(await later(() => gone.post()), { ok: true, id: 99 });
  assert.equal(gone.sent.length, 2);
  const unsure = setup({ create: [() => reply(502)], list: () => reply(500) });
  await unsure.post(RUN); // a run isn't looked up on its first try
  assert.deepEqual(await later(() => unsure.post(RUN)), { ok: false, reason: "failed" });
  assert.equal(unsure.sent.length, 1);
  assert.deepEqual(await unsure.post(), { ok: false, reason: "failed" }); // a lift is, always
  assert.equal(unsure.sent.length, 1);
});

test("without the ledger binding nothing is sent, by any isolate", async () => {
  const s = setup({ binding: false });
  assert.deepEqual(await Promise.all([s.post(), s.post(RUN)]), [{ ok: false, reason: "unavailable" }, { ok: false, reason: "unavailable" }]);
  assert.deepEqual([s.sent.length, s.lists.length], [0, 0]);
});

const OFF = JSON.stringify({ ...ON, settings: { stravaPost: { on: false, ts: 9 } } });
test("turned off while a post waits its turn: it isn't sent", async () => {
  let release;
  const held = new Promise((r) => { release = r; });
  const s = setup({ create: [async () => { await held; return reply(201, { id: 77 }); }] });
  const first = s.post(), second = s.post(RUN); // both let in while posting was on
  while (!s.sent.length) await new Promise((r) => setTimeout(r, 1));
  s.kv.set("state:john", OFF);
  release();
  assert.deepEqual([await first, await second], [{ ok: true, id: 77 }, { ok: false, reason: "off" }]);
  assert.equal(s.sent.length, 1);
  assert.equal(s.stored.has(RUN.key), false); // never left, so it isn't taken for a try that might have landed
  s.kv.set("state:john", JSON.stringify(ON));
  assert.equal((await s.post(RUN)).ok, true);
});
test("turned off at the last moment, after Strava was asked what it has: it isn't sent, and an earlier try is remembered", async () => {
  let off = false;
  const s = setup({ create: [() => reply(502)], list: () => { if (off) s.kv.set("state:john", OFF); return reply(200, []); } });
  await s.post();
  const tried = structuredClone(s.stored.get(LIFT.key));
  off = true;
  assert.deepEqual(await later(() => s.post()), { ok: false, reason: "off" });
  assert.equal(s.sent.length, 1);
  assert.deepEqual(s.stored.get(LIFT.key), tried);
});
test("the setting can't be read at the last moment: nothing is sent", async () => {
  const s = setup({ list: () => { s.kv.set("state:john", "{not json"); return reply(200, []); } });
  assert.deepEqual(await s.post(), { ok: false, reason: "failed" });
  assert.equal(s.sent.length, 0);
});

test("a lift on a day Strava already has a strength activity isn't posted, then or later", async () => {
  const at = (time, extra) => ({ id: 5, name: "Evening session", start_date_local: DAY + "T" + time + "Z", ...extra });
  for (const a of [at("18:00:00", { sport_type: "WeightTraining" }), at("06:30:00", { type: "WeightTraining" }), at("18:10:00", { sport_type: "Workout", name: "Strength Training" })]) {
    const s = setup({ list: () => reply(200, [at("07:00:00", { id: 4, sport_type: "Run" }), a]) });
    assert.deepEqual(await s.post(), { ok: true, duplicate: true, id: 5 });
    assert.deepEqual(await s.post(), { ok: true, duplicate: true, id: 5 });
    assert.equal(s.sent.length, 0);
  }
  const others = [at("07:00:00", { sport_type: "Run" }), at("12:00:00", { sport_type: "Workout", name: "Core" }), { ...at("", { sport_type: "WeightTraining" }), start_date_local: "2027-01-04T18:00:00Z" }];
  const s = setup({ list: () => reply(200, others) });
  assert.deepEqual(await s.post(), { ok: true, id: 77 });
  assert.equal((await s.post(RUN)).ok, true); // and a strength activity never stops a run
});

test("the setting is off, missing or unreadable in the synced copy: nothing is sent", async () => {
  const docs = [null, { ...ON, settings: {} }, { ...ON, settings: { stravaPost: { on: false, ts: 9 } } }, { ...ON, settings: { stravaPost: { on: "true", ts: 9 } } }, { ...ON, settings: { stravaPost: true } }];
  for (const doc of docs) {
    const s = setup({ doc });
    assert.deepEqual(await s.post(), { ok: false, reason: "off" });
    assert.equal(s.sent.length, 0);
  }
});

test("no activity:write: nothing is sent and the app is told. Tokens from before count as read-only", async () => {
  for (const scope of [null, "", "read,activity:read_all", "activity:write_something"]) {
    const s = setup({ scope });
    assert.deepEqual(await s.post(), { ok: false, reason: "scope" });
    assert.equal(s.sent.length, 0);
    assert.equal((await s.call("/strava/status", undefined, { method: "GET" })).body.canPost, false);
    assert.equal((await s.call("/strava/activities?force=1", undefined, { method: "GET" })).body.canPost, false);
  }
  const s = setup({ tokens: null });
  assert.deepEqual(await s.post(), { ok: false, reason: "not_connected" });
});

test("Strava refuses the permission: remembered, reading goes on, and it is never a 401 to the app", async () => {
  for (const status of [401, 403]) {
    const s = setup({ create: [() => reply(status, { message: "Authorization Error", token: "ACCESS-1" })] });
    assert.deepEqual(await s.post(), { ok: false, reason: "scope" });
    assert.equal(s.saved().scope, "read,activity:read_all");
    assert.equal(s.saved().access_token, "ACCESS-1");
    assert.deepEqual(await s.post(), { ok: false, reason: "scope" });
    assert.equal(s.sent.length, 1);
    assert.equal((await s.call("/strava/activities?force=1", undefined, { method: "GET" })).body.connected, true);
  }
});

test("other refusals: a duplicate counts as posted, a bad one is final, a rate limit is tried again", async () => {
  const dup = setup({ create: [() => reply(409)] });
  assert.deepEqual(await dup.post(), { ok: true, duplicate: true, id: null });
  assert.deepEqual(await dup.post(), { ok: true, duplicate: true, id: null });
  assert.equal(dup.sent.length, 1);
  assert.deepEqual(await setup({ create: [() => reply(400)] }).post(), { ok: false, reason: "bad" });
  const limited = setup({ create: [() => reply(429), () => reply(201, { id: 5 })] });
  assert.deepEqual(await limited.post(), { ok: false, reason: "failed" });
  assert.deepEqual(await limited.post(), { ok: true, id: 5 });
});

test("an expired token is refreshed first, and keeps the permission", async () => {
  const s = setup({ tokens: { expires_at: 1 } });
  assert.deepEqual(await s.post(), { ok: true, id: 77 });
  assert.equal(s.sent[0].auth, "Bearer ACCESS-2");
  assert.deepEqual([s.saved().refresh_token, s.saved().scope], ["REFRESH-2", SCOPE]);
});

test("a run has its distance; anything malformed is refused before Strava hears of it", async () => {
  const s = setup();
  assert.equal((await s.post(RUN)).ok, true);
  assert.equal(s.sent[0].form.distance, "8047");
  const bad = [null, {}, { ...LIFT, key: "lift:today" }, { ...LIFT, sport: "Run" }, { ...LIFT, name: " " }, { ...LIFT, description: "x".repeat(4001) }, { ...LIFT, start: "2027-01-06T18:05:00" }, { ...LIFT, start: DAY + "T99:00:00" }, { ...LIFT, elapsed: 0 }, { ...LIFT, elapsed: 1.5 }, { ...LIFT, meters: -1 }];
  for (const b of bad) assert.deepEqual(await s.post(b), { ok: false, reason: "bad" }, JSON.stringify(b));
  assert.equal(s.sent.length, 1);
});

test("posting needs the app's token", async () => {
  const s = setup();
  for (const auth of [null, "Bearer nope"]) assert.equal((await s.call("/strava/post", LIFT, { auth })).status, 401);
  assert.equal(s.sent.length, 0);
});

test("connect asks for activity:write only when told to", async () => {
  const s = setup(), asked = async (body) => new URL((await s.call("/strava/connect", body)).body.url).searchParams;
  for (const body of [undefined, {}, { write: "true" }]) assert.equal((await asked(body)).get("scope"), "read,activity:read_all");
  const p = await asked({ write: true });
  assert.deepEqual([p.get("scope"), p.get("approval_prompt")], ["read,activity:read_all,activity:write", "force"]);
});

test("the callback keeps what he allowed, which may be less than was asked", async () => {
  for (const [granted, can] of [["read,activity:write,activity:read_all", true], ["read,activity:read_all", false], [null, false]]) {
    const s = setup({ tokens: null });
    const state = new URL((await s.call("/strava/connect", { write: true })).body.url).searchParams.get("state");
    const back = await s.call("/strava/callback?" + new URLSearchParams({ state, code: "c", ...(granted ? { scope: granted } : {}) }), undefined, { method: "GET", auth: null });
    assert.match(back.location, /strava=connected/);
    assert.equal((await s.call("/strava/status", undefined, { method: "GET" })).body.canPost, can);
    assert.equal((await s.post()).ok, can);
  }
});
