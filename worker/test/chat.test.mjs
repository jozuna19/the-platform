// /ai/chat: the coach may only confirm a plan change after the app reports that it was saved.
// Run from the repo root: node --test worker/test/*.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";
import { COACH_SYSTEM, TODAY_SYSTEM } from "../src/prompts.js";
import { CHAT_TOOLS, isClientTool, LEGACY_NOTE, LEGACY_RESULT, LEGACY_TOOLS } from "../src/tools.js";

const env = { APP_TOKEN: "t", PLATFORM_STATE: { get: async () => null, getWithMetadata: async () => ({ value: null, metadata: null }), put: async () => {}, delete: async () => {} } };
const text = (t) => ({ type: "text", text: t });
const use = (id, name, input = {}) => ({ type: "tool_use", id, name, input });
/* posts to /ai/chat with the model's answers scripted, one list of blocks per call */
async function chat(body, ...script) {
  const calls = [], realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes("anthropic.com")) return new Response("{}", { status: 404 });
    calls.push(JSON.parse(init.body));
    const content = script[Math.min(calls.length, script.length) - 1];
    return new Response(JSON.stringify({ content, stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn" }));
  };
  try {
    const r = await worker.fetch(new Request("https://x/ai/chat", { method: "POST", headers: { Authorization: "Bearer t" }, body: JSON.stringify({ messages: [{ role: "user", content: "move it" }], ...body }) }), env);
    return { calls, out: await r.json() };
  } finally { globalThis.fetch = realFetch; }
}
const systemText = (call) => (Array.isArray(call.system) ? call.system.map((b) => b.text).join("\n") : call.system);
const SPLIT = use("a", "edit_split", { changes: [{ weekday: "Thu", run: "quality" }] });

test("a plan tool call stops and waits for the app; words written beside it are dropped", async () => {
  const { calls, out } = await chat({ confirm: true }, [text("All moved!"), SPLIT]);
  assert.equal(calls.length, 1);
  assert.equal(out.pending, true);
  assert.equal(out.reply, undefined);
  assert.deepEqual(out.actions, [{ id: "a", tool: "edit_split", input: SPLIT.input }]);
  assert.doesNotMatch(JSON.stringify(out.resume.said), /All moved/);
});

test("the app's result is what the model answers from", async () => {
  const first = await chat({ confirm: true }, [SPLIT]);
  const { calls, out } = await chat({ confirm: true, resume: first.out.resume, results: [{ id: "a", content: "NOT SAVED. Nothing changed.", is_error: true }] }, [text("It did not go through.")]);
  assert.deepEqual(calls[0].messages.at(-1), { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: "NOT SAVED. Nothing changed.", is_error: true }] });
  assert.deepEqual(calls[0].messages.at(-2).content, [SPLIT]);
  assert.equal(out.reply, "It did not go through.");
  assert.ok(!out.pending);
});

test("a call the app never reported on counts as not saved", async () => {
  const first = await chat({ confirm: true }, [SPLIT, use("b", "skip_run", { date: "2027-01-08" })]);
  const { calls } = await chat({ confirm: true, resume: first.out.resume, results: [{ id: "b", content: "SAVED.", is_error: false }] }, [text("ok")]);
  const [a, b] = calls[0].messages.at(-1).content;
  assert.equal(a.is_error, true);
  assert.match(a.content, /^NOT SAVED/);
  assert.deepEqual([b.tool_use_id, b.is_error, b.content], ["b", false, "SAVED."]);
});

test("when the model has no words left, the fallback claims nothing", async () => {
  const first = await chat({ confirm: true }, [SPLIT]);
  const { out } = await chat({ confirm: true, resume: first.out.resume, results: [] }, []);
  assert.match(out.reply, /notes in this chat show/);
  assert.doesNotMatch(out.reply, /done|saved|updated|moved/i);
});

test("an older app gets only the tools it can run, and the model is told it can't see the outcome", async () => {
  const { calls, out } = await chat({}, [use("a", "edit_plan", { changes: [] })], [text("I sent it to the app.")]);
  const names = calls[0].tools.map((t) => t.name);
  for (const t of ["edit_plan", "rebuild_plan", "edit_race", "log_food"]) assert.ok(names.includes(t), t);
  for (const t of ["edit_split", "add_training_day", "set_targets", "move_run"]) assert.ok(!names.includes(t), t);
  assert.ok(systemText(calls[0]).includes(LEGACY_NOTE));
  assert.equal(calls[1].messages.at(-1).content[0].content, LEGACY_RESULT);
  assert.equal(out.actions.length, 1);
  assert.equal(out.reply, "I sent it to the app.");
  assert.doesNotMatch(JSON.stringify(LEGACY_TOOLS), /apply_now|accept or dismiss/);
});

test("the current app gets every tool and no older-app note", async () => {
  const { calls } = await chat({ confirm: true }, [text("hi")]);
  assert.deepEqual(calls[0].tools.map((t) => t.name), CHAT_TOOLS.map((t) => t.name));
  assert.ok(!systemText(calls[0]).includes(LEGACY_NOTE));
});

test("every plan tool says it only suggests, and when apply_now is allowed", () => {
  const plan = CHAT_TOOLS.filter((t) => t.input_schema?.properties?.apply_now);
  assert.equal(plan.length, 12);
  for (const t of plan) {
    assert.ok(isClientTool(t.name));
    assert.match(t.description, /only SUGGESTS/);
    assert.match(t.input_schema.properties.apply_now.description, /ONLY when John's latest message explicitly says/);
    assert.ok(!t.input_schema.required.includes("apply_now"));
  }
});

test("the prompt: quote the plan, and only SAVED means done", () => {
  assert.match(COACH_SYSTEM, /HIS PLAN, EXACTLY/);
  assert.match(COACH_SYSTEM, /CONTEXT\.next7Days/);
  assert.match(COACH_SYSTEM, /Never say a change is made, moved, updated, added, saved or done unless the tool result says SAVED/);
  assert.match(COACH_SYSTEM, /apply_now to true only when his latest message explicitly tells you/);
  assert.match(TODAY_SYSTEM, /DATA\.next7Days/);
  for (const t of CHAT_TOOLS.filter((x) => x.input_schema?.properties?.apply_now)) assert.ok(COACH_SYSTEM.includes(t.name), t.name);
});
