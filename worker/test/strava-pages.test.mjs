// GET /strava/activities reads every page. Strava lists the oldest first when asked with `after`, so a page limit would
// leave out the newest runs. Strava itself is pretended.
// Run from the repo root: node --test worker/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const START = Date.parse("2026-01-01T12:00:00Z");
const activity = (i) => ({ id: i + 1, name: "Run " + (i + 1), type: "Run", sport_type: "Run", start_date: new Date(START + i * 3_600_000).toISOString(), start_date_local: new Date(START + i * 3_600_000).toISOString(), distance: 5000, moving_time: 1800, elapsed_time: 1800, total_elevation_gain: 0 });

/* an account with `n` activities */
async function read(n) {
  const kv = new Map([["strava:john", JSON.stringify({ access_token: "A", refresh_token: "R", expires_at: Math.floor(Date.now() / 1000) + 3600 })]]), pages = [];
  const env = { APP_TOKEN: "t", STRAVA_CLIENT_ID: "1", STRAVA_CLIENT_SECRET: "S", PLATFORM_STATE: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => void kv.set(k, v), delete: async (k) => void kv.delete(k) } };
  const real = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const q = new URL(String(url)).searchParams, page = +q.get("page"), per = +q.get("per_page");
    assert.ok(q.get("after"), "asked by date, so oldest first");
    pages.push(page);
    return new Response(JSON.stringify(Array.from({ length: n }, (_, i) => activity(i)).slice((page - 1) * per, page * per)));
  };
  try {
    const r = await worker.fetch(new Request("https://api.test/strava/activities?force=1", { headers: { Authorization: "Bearer t" } }), env);
    assert.equal(r.status, 200);
    return { acts: (await r.json()).acts, pages };
  } finally { globalThis.fetch = real; }
}

test("past 300 activities the newest is still there, first", async () => {
  const { acts, pages } = await read(437);
  assert.equal(acts.length, 437);
  assert.equal(acts[0].id, 437);
  assert.deepEqual(pages, [1, 2, 3, 4, 5]);
});

test("it stops at a short or an empty page", async () => {
  assert.deepEqual((await read(40)).pages, [1]);
  assert.deepEqual((await read(0)).pages, [1]);
  const full = await read(300);
  assert.equal(full.acts.length, 300);
  assert.deepEqual(full.pages, [1, 2, 3, 4]);
});
