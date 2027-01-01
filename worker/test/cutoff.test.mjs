// /ai/chat: a reply that stops in the middle of a tool call must not claim a change that never reached the app.
// Run from the repo root: node --test worker/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

const env = { APP_TOKEN: "t", PLATFORM_STATE: { get: async () => null, getWithMetadata: async () => ({ value: null, metadata: null }), put: async () => {}, delete: async () => {} } };
const text = (t) => ({ type: "text", text: t });
const use = (name, input) => ({ type: "tool_use", id: "a", name, input });
const SPLIT = use("edit_split", { changes: [{ weekday: "Thu", run: "quality" }] });
/* the first model call answers with `content` and `stop_reason`, any later one with plain words */
async function chat(confirm, content, stop_reason) {
  let calls = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (!String(url).includes("anthropic.com")) return new Response("{}", { status: 404 });
    return new Response(JSON.stringify(++calls === 1 ? { content, stop_reason } : { content: [text("Fine.")], stop_reason: "end_turn" }));
  };
  try {
    const body = JSON.stringify({ messages: [{ role: "user", content: "move it" }], confirm });
    const r = await worker.fetch(new Request("https://x/ai/chat", { method: "POST", headers: { Authorization: "Bearer t" }, body }), env);
    return { calls, out: await r.json() };
  } finally { globalThis.fetch = realFetch; }
}

for (const confirm of [true, false]) for (const stop of ["max_tokens", "refusal", "end_turn"]) {
  test(`${confirm ? "current" : "older"} app, stopped for ${stop} inside a tool call: no claim and no action`, async () => {
    const { out } = await chat(confirm, [text("Done, your quality run is on Thursday now!"), SPLIT], stop);
    assert.doesNotMatch(out.reply, /Done|Thursday/);
    assert.match(out.reply, /cut off.*not saved/);
    assert.deepEqual(out.actions || [], []);
    assert.ok(!out.pending);
  });
}

test("cut off inside the Worker's own lookup: the words beside it go too, and it is asked to answer", async () => {
  const { calls, out } = await chat(true, [text("I checked that run and it was perfect."), use("strava_run_detail", { id: 1 })], "max_tokens");
  assert.equal(calls, 2);
  assert.equal(out.reply, "Fine.");
});

test("a long answer with no tool call is still shown", async () => {
  const { out } = await chat(true, [text("Saturday is 10 miles, and")], "max_tokens");
  assert.match(out.reply, /^Saturday is 10 miles/);
});
