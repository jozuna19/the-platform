// "Saved" means saved: on a phone whose storage is full, a change counts only once the cloud confirms it. And an app
// too old to read the edited split can't overwrite it. Real store, real Worker, in-memory storage.
import { afterEach, describe, expect, test, vi } from "vitest";
import { createStore } from "../src/data/store";
import { suggestionsFor } from "../src/domain/adapt";
import { applyChanges } from "../src/domain/changes";
import { chatTurn, runAction } from "../src/domain/coach";
import { planFor } from "../src/domain/run";
import { liftDays, splitDay, splitText } from "../src/domain/training";
import { APP_VERSION } from "../src/version";
// @ts-expect-error untyped test harness
import { API, backend, device as classicDevice } from "./app-harness.mjs";
// @ts-expect-error plain JS module
import { SPLIT_APP } from "../worker/src/state.js";
import { doc } from "./pr3-helpers";
import { FRI, MON, plan, profile } from "./plan-helpers";

const TOKEN = "test-token", SCREEN_ONLY = "on this screen only until sync works";
const SPLIT = { changes: [{ weekday: "Wed", run: "none" }, { weekday: "Thu", run: "quality" }] };
const start = () => backend(doc({ runProfile: profile(), genPlan: plan(), meta: { updated: 1000, deleted: {} } }));

/* the current app. `state.full`: its storage takes nothing more. `state.down`: requests to this path fail. */
async function phone(server: any, storage = new Map<string, string>()) {
  const state = { full: false, down: "" };
  const store = createStore({
    storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => { if (state.full) throw new Error("QuotaExceededError"); storage.set(k, v); }, removeItem: (k) => void storage.delete(k) },
    fetch: (async (url: string, init?: RequestInit) => {
      if (state.down && String(url).includes(state.down)) throw new TypeError("offline");
      return server.request(String(url), { ...init, signal: undefined });
    }) as typeof fetch,
    setTimeout: () => 0, clearTimeout: () => {},
  });
  if (!store.connected()) await store.connect(API, TOKEN); else await store.syncNow();
  return { store, state, storage };
}

describe("a phone with full storage and sync set up", () => {
  test("a change is pending, and says so, until the cloud has it", async () => {
    const server = start(), { store, state } = await phone(server);
    Object.assign(state, { full: true, down: "/state" });
    const r = runAction(store, MON, { tool: "edit_split", input: { ...SPLIT, apply_now: true } });
    expect(r.status).toBe("pending");
    expect(r.tell).toMatch(/^NOT SAVED YET\./);
    expect(r.tell).toContain(SCREEN_ONLY);
    expect(r.note).toContain(SCREEN_ONLY);
    expect(r.note).not.toMatch(/✓/);
    expect(r.undo).toBeDefined();
    expect(splitDay(store.db, 4).role).toBe("quality"); // it is on this screen
    await store.syncNow();
    expect(store.saved).toBe(false); // a sync that failed confirms nothing
    expect(splitText(doc(server.state()))).toContain("Thu Pull,");
    state.down = "";
    await store.syncNow();
    expect(store.saved).toBe(true);
    expect(splitText(doc(server.state()))).toContain("Thu Pull + Tempo run");
    store.update((db) => { db.memory.push("newer"); });
    expect(store.saved).toBe(false); // the confirmation was for the copy before this edit
  });
  test("the same for a card he accepts, a logged weight and a suggestion", async () => {
    const { store, state } = await phone(start());
    Object.assign(state, { full: true, down: "/state" });
    expect(applyChanges(store, MON, [{ op: "run", date: FRI, edit: { mi: 4 } }], "Change a run")).toMatchObject({ ok: true, pending: true });
    expect(runAction(store, MON, { tool: "log_weight", input: { lb: 230 } })).toMatchObject({ status: "pending", tell: expect.stringMatching(/^NOT SAVED YET\./) });
    const card = runAction(store, MON, { tool: "edit_split", input: SPLIT });
    expect(card).toMatchObject({ status: "suggested", note: expect.stringContaining(SCREEN_ONLY), tell: expect.stringContaining(SCREEN_ONLY) });
    expect(suggestionsFor(store, MON).some((c) => c.src === "coach")).toBe(true);
  });
  test("storage that works is saved at once, online or not", async () => {
    const { store, state } = await phone(start());
    state.down = "/state";
    expect(runAction(store, MON, { tool: "edit_split", input: { ...SPLIT, apply_now: true } })).toMatchObject({ status: "applied", tell: expect.stringMatching(/^SAVED\./) });
  });
  test("connecting to another backend starts over: it has confirmed nothing", async () => {
    const { store, state } = await phone(start());
    state.full = true;
    store.update((db) => { db.memory.push("x"); });
    await store.syncNow();
    expect(store.saved).toBe(true);
    state.down = "/state";
    await store.connect("https://other.test", TOKEN);
    expect(store.saved).toBe(false);
  });
});

describe("the Coach on that phone", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  /* the model calls edit_split, then repeats the result it was given */
  async function ask(down: string) {
    const told: string[] = [], p = await phone(start());
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (!String(url).includes("anthropic.com")) return new Response("{}", { status: 404 });
      const last = JSON.parse(String(init.body)).messages.at(-1).content;
      const result = Array.isArray(last) && last.find((b: any) => b.type === "tool_result");
      if (result) told.push(result.content);
      const content = result ? [{ type: "text", text: "ok" }] : [{ type: "tool_use", id: "a", name: "edit_split", input: { ...SPLIT, apply_now: true } }];
      return new Response(JSON.stringify({ content, stop_reason: result ? "end_turn" : "tool_use" }));
    });
    p.store.db.chat.push({ role: "user", content: "Move my quality run to Thursday, do it now", ts: 1 });
    Object.assign(p.state, { full: true, down });
    return { ...p, told, turn: await chatTurn(p.store, MON) };
  }
  test("the cloud takes it: the model is told SAVED, after it is", async () => {
    const { store, told, turn } = await ask("");
    expect(told).toEqual([expect.stringMatching(/^SAVED\./)]);
    expect(turn.notes).toEqual([expect.stringMatching(/^✓ Weekly split/)]);
    expect(turn.undos).toHaveLength(1);
    expect(store.saved).toBe(true);
  });
  test("the cloud doesn't: the model is told it isn't saved yet, and the change can still be undone", async () => {
    const { store, told, turn } = await ask("/state");
    expect(told).toEqual([expect.stringMatching(/^NOT SAVED YET\./)]);
    expect(turn.notes).toEqual([expect.stringContaining(SCREEN_ONLY)]);
    expect(turn.undos).toHaveLength(1);
    expect(store.saved).toBe(false);
  });
});

describe("an older build still open somewhere", () => {
  test("this build is one the Worker lets through", () => {
    expect(APP_VERSION).toBeGreaterThanOrEqual(62);
    expect(APP_VERSION).toBeGreaterThanOrEqual(SPLIT_APP);
  });
  test("can't touch the edited week or his lift days, and what it logged arrives after it updates", async () => {
    const server = start(), old = classicDevice(server), { store } = await phone(server);
    await old.open();
    await old.connect();
    runAction(store, MON, { tool: "edit_split", input: { ...SPLIT, apply_now: true } });
    runAction(store, MON, { tool: "add_training_day", input: { name: "Pump Day", weekday: "Fri", exercises: [{ name: "Curl", sets: 3, reps: 10, weight: 30 }], apply_now: true } });
    await store.syncNow();
    const week = "Mon Lower, Tue Push, Wed Rest, Thu Pull + Tempo run, Fri Pump Day + Easy run, Sat Long run, Sun Rest";
    const check = (what: string) => {
      const cloud = doc(server.state());
      expect(splitText(cloud), what).toBe(week);
      expect(liftDays(cloud), what).toContain("pump_day");
      expect(planFor(cloud, "2027-01-14")?.type, what).toBe("tempo");
    };
    check("edited");
    const puts = server.puts;
    await old.logLift("Deadlift", 315, 3);
    await old.foreground();
    expect(server.puts).toBeGreaterThan(puts); // it did try
    check("after the old app tried to save");
    expect(server.state().lifts.some((x: any) => x.lift === "Deadlift")).toBe(false);
    expect(old.local().lifts.some((x: any) => x.lift === "Deadlift")).toBe(true); // still on that device

    const updated = await phone(server, old.storage);
    await updated.store.syncNow();
    check("after the old device updated");
    expect(splitText(updated.store.db)).toBe(week);
    expect(server.state().lifts.some((x: any) => x.lift === "Deadlift")).toBe(true);
  });
  test("a current app that gets refused (an even newer one is needed) says to reload and keeps its data", async () => {
    const server = start(), { store } = await phone({ ...server, request: (url: string, init: RequestInit) => (init?.method === "PUT" ? Promise.resolve(new Response("{}", { status: 426 })) : server.request(url, init)) });
    store.update((db) => { db.memory.push("kept"); });
    await store.syncNow();
    expect(store.status).toBe("off");
    expect(store.syncError).toContain("out of date, reload it");
    expect(store.db.memory).toContain("kept");
  });
});
