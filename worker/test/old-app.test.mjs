// PUT /state from a build that can't read the stored weekly split, and the day the insights card is filed under.
// Run from the repo root: node --test worker/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { dayInNewYork } from "../src/health.js";
import { APP_HEADER, SPLIT_APP, StateStore } from "../src/state.js";

function api(binding) {
  const kv = new Map(), stored = new Map();
  const env = {
    APP_TOKEN: "t",
    PLATFORM_STATE: {
      get: async (k) => kv.get(k)?.value ?? null,
      getWithMetadata: async (k) => kv.get(k) ?? { value: null, metadata: null },
      put: async (k, value, opts) => void kv.set(k, { value, metadata: opts?.metadata ?? null }),
      delete: async (k) => void kv.delete(k),
    },
  };
  if (binding) {
    const store = new StateStore({ storage: {
      get: async (k) => (Array.isArray(k) ? new Map(k.map((x) => [x, stored.get(x)])) : stored.get(k)),
      put: async (entries) => Object.entries(entries).forEach(([k, v]) => stored.set(k, v)),
    } }, env);
    env.STATE_STORE = { idFromName: (n) => n, get: () => ({ fetch: (url, init) => store.fetch(new Request(url, init)) }) };
  }
  const call = (method, body, headers = {}) => worker.fetch(new Request("https://x/state", { method, body, headers: { Authorization: "Bearer t", ...headers } }), env);
  const save = (doc, rev, version) => {
    const headers = {};
    if (rev !== null) headers["X-State-Rev"] = String(rev);
    if (version !== null) headers[APP_HEADER] = String(version);
    return call("PUT", JSON.stringify(doc), headers);
  };
  const read = async () => { const r = await call("GET"); return { rev: r.headers.get("X-State-Rev"), doc: await r.json() }; };
  return { save, read };
}
const meta = { updated: 9 };
const EDITED_WEEK = { meta, lifts: [], split: { 3: { lift: "rest", run: "none", ts: 5 }, 4: { lift: "pull", run: "quality", ts: 5 } } };
const EDITED_DAY = { meta, lifts: [], programs: { pump_day: { name: "Pump Day", items: [{ name: "Curl", scheme: "3 × 10", wt: 30 }], ts: 5 } } };
const DEFAULTS = { meta, lifts: [], split: { 3: { lift: null, run: "quality" } }, programs: { push: { name: "Push", items: [] } } };

for (const [label, binding] of [["Durable Object", true], ["KV fallback", false]]) {
  for (const [what, stored] of [["weekly split", EDITED_WEEK], ["lift day", EDITED_DAY]]) {
    test(`${label}: once the ${what} is edited, an older build's save gets 426 and changes nothing`, async () => {
      const { save, read } = api(binding);
      assert.equal((await save(stored, 0, SPLIT_APP)).status, 200);
      for (const version of [null, 61, 52, "abc"]) for (const rev of [1, 0, null]) {
        const r = await save({ meta: { updated: 99 }, lifts: [] }, rev, version), body = await r.json();
        assert.deepEqual([r.status, body.minApp, body.state], [426, SPLIT_APP, undefined], `version ${version}, rev ${rev}`);
      }
      assert.deepEqual(await read(), { rev: "1", doc: stored });
      assert.equal((await save(stored, 0, SPLIT_APP)).status, 409); // a current app still gets the normal conflict
      assert.equal((await save(stored, 1, SPLIT_APP)).status, 200);
      assert.equal((await save(stored, 2, SPLIT_APP + 1)).status, 200);
    });
  }
  test(`${label}: until then, older builds save as before`, async () => {
    const { save } = api(binding);
    const statuses = [];
    for (const [rev, version] of [[0, null], [1, 61], [1, 61]]) statuses.push((await save(DEFAULTS, rev, version)).status);
    assert.deepEqual(statuses, [200, 200, 409]);
  });
}

test("the browser may send the version header", async () => {
  const r = await worker.fetch(new Request("https://x/state", { method: "OPTIONS" }), { APP_TOKEN: "t" });
  const allowed = r.headers.get("Access-Control-Allow-Headers").split(",").map((x) => x.trim());
  for (const h of ["Authorization", "Content-Type", "X-State-Rev", APP_HEADER]) assert.ok(allowed.includes(h), h);
});

const MOMENTS = [
  ["2027-01-15T04:30:00Z", "2027-01-14"], // 11:30 PM in winter: a fixed four hours behind UTC said the 15th
  ["2027-01-15T05:30:00Z", "2027-01-15"],
  ["2027-07-15T03:30:00Z", "2027-07-14"], // 11:30 PM in summer
  ["2027-07-15T04:30:00Z", "2027-07-15"],
  ["2027-03-14T04:59:00Z", "2027-03-13"], ["2027-03-15T03:59:00Z", "2027-03-14"], // the day the clocks go forward
  ["2027-11-07T03:59:00Z", "2027-11-06"], ["2027-11-08T04:59:00Z", "2027-11-07"], // and the day they go back
];
test("a moment's day is New York's, summer and winter", () => {
  for (const [utc, day] of MOMENTS) assert.equal(dayInNewYork(Date.parse(utc)), day, utc);
});
test("the insights card is filed under that day", async () => {
  const realNow = Date.now, realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ content: [{ type: "text", text: "{}" }], stop_reason: "end_turn" }));
  try {
    for (const [utc, day] of MOMENTS) {
      Date.now = () => Date.parse(utc);
      const keys = [];
      const env = { APP_TOKEN: "t", ANTHROPIC_API_KEY: "k", PLATFORM_STATE: { get: async (k) => { keys.push(k); return null; }, getWithMetadata: async () => ({ value: null, metadata: null }), put: async (k) => void keys.push(k), delete: async () => {} } };
      await worker.fetch(new Request("https://x/ai/insights", { method: "POST", headers: { Authorization: "Bearer t" }, body: "{}" }), env);
      const filed = keys.filter((k) => k.startsWith("insights:"));
      assert.ok(filed.length > 0);
      for (const k of filed) assert.ok(k.endsWith(":" + day), `${utc}: ${k}`);
    }
  } finally { Date.now = realNow; globalThis.fetch = realFetch; }
});
