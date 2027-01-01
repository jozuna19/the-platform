// Run from the repo root: node --test worker/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { dayInNewYork } from "../src/health.js";
import { APP_HEADER, SPLIT_APP, StateStore } from "../src/state.js";
import { COACH_SYSTEM, DEBRIEF_SYSTEM, INSIGHTS_SYSTEM, JOHN_PROFILE, PROMPT_VERSION, TODAY_SYSTEM, digestSystem, suggestSystem } from "../src/prompts.js";

function fakeEnv({ initial, binding = true } = {}) {
  const kv = new Map(initial ? [["state:john", { value: initial, metadata: null }]] : []);
  const env = {
    APP_TOKEN: "t",
    PLATFORM_STATE: {
      get: async (k) => kv.get(k)?.value ?? null,
      getWithMetadata: async (k) => kv.get(k) ?? { value: null, metadata: null },
      put: async (k, value, opts) => { await new Promise((r) => setTimeout(r, 2)); kv.set(k, { value, metadata: opts?.metadata ?? null }); },
      delete: async (k) => void kv.delete(k),
    },
  };
  const storage = new Map();
  if (binding) {
    const store = new StateStore({ storage: {
      get: async (k) => (Array.isArray(k) ? new Map(k.map((x) => [x, storage.get(x)])) : storage.get(k)),
      put: async (entries) => Object.entries(entries).forEach(([k, v]) => storage.set(k, v)),
    } }, env);
    env.STATE_STORE = { idFromName: (n) => n, get: () => ({ fetch: (url, init) => store.fetch(new Request(url, init)) }) };
  }
  const call = (method, body, headers = {}) =>
    worker.fetch(new Request("https://x/state", { method, body, headers: { Authorization: "Bearer t", ...headers } }), env);
  return {
    kv, env, storage,
    get: async () => { const r = await call("GET"); return { status: r.status, rev: r.headers.get("X-State-Rev"), doc: await r.json(), headers: r.headers }; },
    put: async (doc, rev) => { const r = await call("PUT", JSON.stringify(doc), rev == null ? {} : { "X-State-Rev": String(rev) }); return { status: r.status, rev: r.headers.get("X-State-Rev"), body: await r.json() }; },
    raw: call,
  };
}

for (const binding of [true, false]) {
  const label = binding ? "Durable Object" : "KV fallback";

  test(`${label}: every save bumps the revision and GET reports it`, async () => {
    const api = fakeEnv({ binding });
    assert.deepEqual(await api.get().then((x) => [x.status, x.rev, x.doc]), [200, "0", {}]);
    const a = await api.put({ meta: { updated: 1 }, lifts: [] }, 0);
    assert.equal(a.status, 200);
    assert.equal(a.body.rev, 1);
    const got = await api.get();
    assert.equal(got.rev, "1");
    assert.deepEqual(got.doc, { meta: { updated: 1 }, lifts: [] });
  });

  test(`${label}: a save from a stale read is refused with 409 and the current copy`, async () => {
    const api = fakeEnv({ binding });
    await api.put({ meta: { updated: 1 }, lifts: [{ lift: "Press" }] }, 0); // the desktop saves first
    const phone = await api.put({ meta: { updated: 2 }, lifts: [{ lift: "Row" }] }, 0); // the phone read rev 0
    assert.equal(phone.status, 409);
    assert.equal(phone.rev, "1");
    assert.equal(phone.body.rev, 1);
    assert.deepEqual(phone.body.state.lifts, [{ lift: "Press" }]);
    assert.deepEqual((await api.get()).doc.lifts, [{ lift: "Press" }]); // nothing was overwritten
    const retry = await api.put({ meta: { updated: 3 }, lifts: [{ lift: "Press" }, { lift: "Row" }] }, phone.body.rev);
    assert.equal(retry.status, 200);
    assert.equal((await api.get()).doc.lifts.length, 2);
  });

  test(`${label}: a save without a revision (an old cached app) can't replace saved data`, async () => {
    const api = fakeEnv({ binding });
    const first = await api.put({ meta: { updated: 1 }, lifts: [{ lift: "Press" }] }); // nothing saved yet: allowed
    assert.equal(first.status, 200);
    assert.equal(first.body.rev, 1);
    const legacy = await api.put({ meta: { updated: 2 }, lifts: [] });
    assert.equal(legacy.status, 409);
    assert.equal(legacy.body.rev, 1); // the current revision and copy come back, so the app can merge
    assert.deepEqual(legacy.body.state.lifts, [{ lift: "Press" }]);
    assert.deepEqual((await api.get()).doc.lifts, [{ lift: "Press" }]);
    assert.equal((await api.put({ meta: { updated: 3 }, lifts: [{ lift: "Press" }, { lift: "Row" }] }, legacy.body.rev)).status, 200);
  });

  test(`${label}: simultaneous saves from the same revision: exactly one wins`, async () => {
    const api = fakeEnv({ binding });
    const replies = await Promise.all([1, 2, 3, 4].map((n) => api.put({ meta: { updated: n }, n }, 0)));
    assert.deepEqual(replies.map((r) => r.status).sort(), [200, 409, 409, 409]);
    const winner = replies.find((r) => r.status === 200);
    const got = await api.get();
    assert.equal(got.rev, String(winner.body.rev));
    assert.equal(got.rev, "1");
    // header-less saves race the same way: only the first lands on the empty copy
    const fresh = fakeEnv({ binding });
    const legacy = await Promise.all([1, 2, 3].map((n) => fresh.put({ meta: { updated: n }, n })));
    assert.deepEqual(legacy.map((r) => r.status).sort(), [200, 409, 409]);
  });

  test(`${label}: bodies that are not a JSON object are rejected`, async () => {
    const api = fakeEnv({ binding });
    for (const body of ["nope", "[]", "null", "42"]) {
      const r = await api.raw("PUT", body);
      assert.equal(r.status, binding ? 400 : 400, body);
    }
    assert.equal((await api.raw("PUT", "{}", { "X-State-Rev": "abc" })).status, 400);
    assert.deepEqual((await api.get()).doc, {});
  });
}

test("the existing KV document is copied in on the first read, and no later KV copy can roll it back", async () => {
  const original = JSON.stringify({ meta: { updated: 5 }, lifts: [{ lift: "Bench" }] });
  const api = fakeEnv({ initial: original });
  const first = await api.get();
  assert.deepEqual(first.doc.lifts, [{ lift: "Bench" }]);
  assert.equal(first.rev, "1"); // a stored document is never revision 0, so a client that read nothing can't replace it
  // persisted right away, before any save: the object is the source of truth from its first request
  assert.equal(api.storage.get("meta").migrated, true);
  assert.equal(api.storage.get("meta").rev, 1);
  assert.equal(api.storage.get("c0"), original);
  // a different (older) KV snapshot seen before the first save does not get its own revision 0
  api.kv.set("state:john", { value: JSON.stringify({ meta: { updated: 2 }, lifts: [] }), metadata: null });
  const again = await api.get();
  assert.deepEqual([again.rev, again.doc.lifts], ["1", [{ lift: "Bench" }]]);
  assert.equal((await api.put({ meta: { updated: 3 }, lifts: [] }, 0)).status, 409);
  await api.put({ meta: { updated: 6 }, lifts: [{ lift: "Bench" }, { lift: "Squat" }] }, 1);
  api.kv.set("state:john", { value: original, metadata: null }); // a lagging KV read of the copied value
  assert.equal((await api.get()).doc.lifts.length, 2);
  api.kv.set("state:john", { value: JSON.stringify({ meta: { updated: 9 }, lifts: [] }), metadata: null }); // an older foreign copy
  const after = await api.get();
  assert.deepEqual([after.rev, after.doc.lifts.length], ["2", 2]);
  assert.equal((await api.put({ meta: { updated: 10 } }, 2)).status, 200);
});

test("an empty KV starts the object at revision 0, still persisted, and the first save is revision 1", async () => {
  const api = fakeEnv();
  assert.deepEqual(await api.get().then((x) => [x.rev, x.doc]), ["0", {}]);
  assert.equal(api.storage.get("meta").migrated, true);
  api.kv.set("state:john", { value: JSON.stringify({ meta: { updated: 1 }, lifts: [{ lift: "Late" }] }), metadata: null });
  assert.deepEqual((await api.get()).doc, {}); // KV is never read again once migrated
  assert.equal((await api.put({ meta: { updated: 2 } }, 0)).body.rev, 1);
});

test("CORS lets the app send and read the revision header", async () => {
  const api = fakeEnv();
  const pre = await worker.fetch(new Request("https://x/state", { method: "OPTIONS" }), api.env);
  assert.match(pre.headers.get("Access-Control-Allow-Headers"), /X-State-Rev/);
  const got = await api.get();
  assert.match(got.headers.get("Access-Control-Expose-Headers"), /X-State-Rev/);
});

test("/state still requires the token", async () => {
  const api = fakeEnv();
  const r = await worker.fetch(new Request("https://x/state", { method: "PUT", body: "{}" }), api.env);
  assert.equal(r.status, 401);
});

/* ---------- prompts ---------- */

/* a retired label that must never come back; built from its letters so this file never spells it out */
const BANNED = new RegExp(["hyb", "rid\\s+ath", "lete"].join(""), "i");

test("the shared profile has John's current numbers", () => {
  for (const fact of ["John Ozuna", "5'10\"", "240 lb", "195-200 lb", "2,300-2,500 kcal", "190-220 g protein", "60-80 g fat", "8,000-12,000 steps",
    "Mon Lower, Tue Push, Wed Tempo Run, Thu Pull, Fri Easy Run, Sat Long Run, Sun Rest", "Squats stay", "March 7, 2027", "26.2 mi",
    "upper chest, lateral delts, rear delts, lats, biceps, chest, back", "recomposition"]) assert.ok(JOHN_PROFILE.includes(fact), fact);
});

const PROMPTS = { COACH_SYSTEM, TODAY_SYSTEM, DEBRIEF_SYSTEM, INSIGHTS_SYSTEM, digest: digestSystem({ avgCal: 2400 }), suggest: suggestSystem({ dayType: "upper", done: [] }) };
for (const [name, text] of Object.entries(PROMPTS)) {
  test(`${name} starts from the shared profile and carries nothing stale`, () => {
    assert.ok(text.startsWith(JOHN_PROFILE), name);
    assert.doesNotMatch(text, BANNED);
    assert.doesNotMatch(text, /247|1,900|1900 kcal|185g|186g|Thanksgiving|Half Marathon|sub-2:15|soccer|freeform/i);
  });
}

test("no source or test file uses the retired label", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const dirs = ["worker/src", "worker/test", "src", "src/domain", "src/views", "src/data", "src/ui", "src/three", "test"];
  const files = dirs.flatMap((d) => readdirSync(d).map((f) => d + "/" + f)).concat(["sync.js", "app.js", "index.html"]);
  for (const f of files) if (/\.(m?js|ts|tsx|html)$/.test(f)) assert.doesNotMatch(readFileSync(f, "utf8"), BANNED, f);
});

/* every coach route sends the profile to Anthropic, and cached results are keyed by prompt version */
async function captured(path, body, kvSeed = {}) {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes("anthropic.com")) {
      calls.push(JSON.parse(init.body));
      const text = path === "/ai/chat" ? "On it." : JSON.stringify({ headline: "Easy 3", why: "x", call: "go", bullets: ["a"], next: "rest", cards: [], focus: "f", suggestions: [] });
      return new Response(JSON.stringify({ content: [{ type: "text", text }], stop_reason: "end_turn" }), { status: 200 });
    }
    if (String(url).includes("strava.com")) return new Response(JSON.stringify({ id: 7, name: "Run", distance: 5000, moving_time: 1800 }), { status: 200 });
    return new Response("{}", { status: 404 });
  };
  const api = fakeEnv();
  Object.entries(kvSeed).forEach(([k, v]) => api.kv.set(k, { value: v, metadata: null }));
  try {
    const r = await worker.fetch(new Request("https://x" + path, { method: "POST", headers: { Authorization: "Bearer t" }, body: JSON.stringify(body) }), api.env);
    return { status: r.status, calls, kv: api.kv };
  } finally { globalThis.fetch = realFetch; }
}
const systemText = (call) => (Array.isArray(call.system) ? call.system.map((b) => b.text).join("\n") : call.system);

for (const [path, body] of [["/ai/chat", { messages: [{ role: "user", content: "hi" }] }], ["/ai/today", {}], ["/ai/digest", { avgCal: 2400 }], ["/ai/suggest", { dayType: "upper" }], ["/ai/insights", {}]]) {
  test(`${path} sends John's profile`, async () => {
    const { status, calls } = await captured(path, body);
    assert.equal(status, 200);
    assert.ok(calls.length >= 1);
    for (const c of calls) {
      assert.ok(systemText(c).includes(JOHN_PROFILE), path);
      assert.doesNotMatch(systemText(c), BANNED);
      assert.doesNotMatch(systemText(c), /247 lb|Thanksgiving Half/i);
    }
  });
}

test("/ai/debrief sends the profile, and an old-version cached debrief is regenerated", async () => {
  const stale = JSON.stringify({ id: 7, headline: "Old Half card", bullets: [], next: "", ts: 1 });
  const strava = JSON.stringify({ access_token: "a", refresh_token: "r", expires_at: Math.floor(Date.now() / 1000) + 3600 });
  const { status, calls, kv } = await captured("/ai/debrief", { id: 7 }, { "debrief:7": stale, "strava:john": strava });
  assert.equal(status, 200);
  assert.equal(calls.length, 1);
  assert.ok(systemText(calls[0]).includes(JOHN_PROFILE));
  assert.ok(kv.has("debrief:v" + PROMPT_VERSION + ":7"));
});

test("an old-version cached insights card is regenerated", async () => {
  const day = dayInNewYork(Date.now());
  const { calls, kv } = await captured("/ai/insights", {}, { ["insights:" + day]: JSON.stringify({ day, headline: "Old" }) });
  assert.equal(calls.length, 1);
  assert.ok(kv.has("insights:v" + PROMPT_VERSION + ":" + day));
});
