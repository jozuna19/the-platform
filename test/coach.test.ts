// PR 1: coach reliability (captured date, history caps, card cache version) and Fuel/input validation.
import { describe, expect, test } from "vitest";
import { createStore, type Store } from "../src/data/store";
import { Sync } from "../src/data/sync";
import type { ChatMessage, Doc, Food } from "../src/data/types";
import { GOAL_RANGE, RUNGS, START_WEIGHT } from "../src/domain/body";
import { CHAT_KEEP, CHAT_SEND, CHAT_TIMEOUT_MS, chatHistory, chatTurn, COACH_PROMPT_VERSION, coachKey, trimChat } from "../src/domain/coach";
import { cleanTargets, createLatest, moveFood, targetValue } from "../src/domain/food";
import { stepperValue } from "../src/ui/input";
// @ts-expect-error plain JS module
import { PROMPT_VERSION } from "../worker/src/prompts.js";

const D1 = "2026-12-28", D2 = "2026-12-29";

/* a connected store whose /ai/chat answer we control */
function coachStore(reply: (body: any) => Promise<Response>, initial: Partial<Doc> = {}) {
  const data = new Map<string, string>([
    ["platform.v2", JSON.stringify(Sync.normalize(JSON.parse(JSON.stringify(initial))))],
    ["platform.cfg", JSON.stringify({ url: "https://api.test", tok: "t" })],
  ]);
  const store = createStore({
    storage: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) },
    fetch: (async (_url: string, init?: RequestInit) => reply(JSON.parse(String(init?.body || "{}")))) as typeof fetch,
    setTimeout: () => 0, clearTimeout: () => {},
  });
  return store;
}
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const chat = (n: number): ChatMessage[] => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "m" + i, ts: 1_700_000_000_000 + i }));

describe("chatTurn", () => {
  test("a reply that lands after midnight logs to the day the message was sent", async () => {
    let clockDay = D1;
    const store: Store = coachStore(async () => {
      clockDay = D2; // midnight passes while the coach thinks
      return ok({ reply: "Logged it.", actions: [{ tool: "log_food", input: { items: [{ name: "Eggs", cal: 140, protein: 12 }] } }, { tool: "log_weight", input: { lb: 238.4 } }] });
    });
    const day = clockDay; // captured before the await, as coachSession does
    const turn = await chatTurn(store, day);
    expect(clockDay).toBe(D2);
    expect(turn.ok).toBe(true);
    expect(store.db.food[D1]?.map((x) => x.name)).toEqual(["Eggs"]);
    expect(store.db.food[D2]).toBeUndefined();
    expect(store.db.weights).toEqual([{ d: D1, v: 238.4 }]);
    expect(turn.notes).toHaveLength(2);
  });

  test("the context is built for the captured day too", async () => {
    let sent: any;
    const store = coachStore(async (body) => { sent = body; return ok({ reply: "hi" }); });
    await chatTurn(store, D1);
    expect(sent.context.today).toBe(D1);
  });

  test("sends only the last 24 user/coach turns", async () => {
    let sent: any;
    const store = coachStore(async (body) => { sent = body; return ok({ reply: "hi" }); }, { chat: [...chat(80), { role: "act", content: "✓ Logged", ts: 1 }] });
    await chatTurn(store, D1);
    expect(sent.messages).toHaveLength(CHAT_SEND);
    expect(CHAT_SEND).toBe(24);
    expect(sent.messages.at(-1).content).toBe("m79");
    expect(sent.messages.every((m: any) => m.role === "user" || m.role === "assistant")).toBe(true);
  });

  test("a hung chat times out (so the coach can't stay on thinking) and reports it", async () => {
    const timers: { fn: () => void; ms: number }[] = [];
    const data = new Map<string, string>([["platform.cfg", JSON.stringify({ url: "https://api.test", tok: "t" })]]);
    const store = createStore({
      storage: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) },
      fetch: ((_u: string, init?: RequestInit) => new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as typeof fetch,
      setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; }, clearTimeout: () => {},
    });
    const pending = chatTurn(store, D1);
    await Promise.resolve();
    const t = timers.find((x) => x.ms === CHAT_TIMEOUT_MS)!;
    expect(t).toBeDefined();
    t.fn();
    expect(await pending).toMatchObject({ ok: false, error: "timeout" });
  });

  test("a failed call never throws and says why", async () => {
    const store = coachStore(async () => { throw new TypeError("offline"); });
    const turn = await chatTurn(store, D1);
    expect(turn).toMatchObject({ ok: false, error: "network" });
    const down = coachStore(async () => new Response("x", { status: 500 }));
    expect(await chatTurn(down, D1)).toMatchObject({ ok: false, error: "server" });
  });

  test("one broken action doesn't drop the reply or the other actions", async () => {
    const store = coachStore(async () => ok({ reply: "Done", actions: [{ tool: "edit_race", input: { name: "X", date: "2027-01-01" } }, null, { tool: "log_weight", input: { lb: 239 } }] }));
    const turn = await chatTurn(store, D1);
    expect(turn.ok).toBe(true);
    // the race is only a suggestion, so a backend that said "Done" before hearing back is corrected
    expect(turn.reply).toBe("Done\n\nTo be clear: the plan change is a suggestion until you accept it.");
    expect(store.db.races).toEqual({});
    expect(store.db.weights.map((w) => w.v)).toEqual([239]);
  });
});

describe("chat history is capped", () => {
  test("the device keeps the newest 100 messages", () => {
    expect(CHAT_KEEP).toBeGreaterThanOrEqual(60);
    expect(CHAT_KEEP).toBeLessThanOrEqual(100);
    const kept = trimChat(chat(250));
    expect(kept).toHaveLength(CHAT_KEEP);
    expect(kept.at(-1)!.content).toBe("m249");
    expect(trimChat(chat(5))).toHaveLength(5);
  });
  test("the sync rules keep the same window, so trimming sticks across devices", () => {
    expect(Sync.normalize({ chat: chat(250) }).chat).toHaveLength(CHAT_KEEP);
  });
  test("history sent to the coach is stamped with the send time", () => {
    const h = chatHistory(chat(3));
    expect(h[0].content).toMatch(/^\[.+\] m0$/);
    expect(h[1].content).toBe("m1");
  });
});

describe("cached coach cards", () => {
  test("the card key carries the prompt version, so old cards regenerate", () => {
    const store = coachStore(async () => ok({}));
    expect(coachKey(store, D1).startsWith("p" + COACH_PROMPT_VERSION + "#")).toBe(true);
    expect(COACH_PROMPT_VERSION).toBe(PROMPT_VERSION);
  });
  test("a card cached under the old key no longer matches", () => {
    const store = coachStore(async () => ok({}));
    const old = coachKey(store, D1).split("#").slice(1).join("#");
    expect(old).not.toBe(coachKey(store, D1));
  });
});

describe("profile numbers in the app", () => {
  test("start weight is ~240 cutting to 195-200, not 247", () => {
    expect(START_WEIGHT).toBe(240);
    expect(GOAL_RANGE).toBe("195–200");
    expect(RUNGS[0]).toBe(240);
    expect(RUNGS).not.toContain(247);
  });
});

describe("macro targets", () => {
  test("are never negative", () => {
    expect(targetValue("-200")).toBe(0);
    expect(targetValue("")).toBe(0);
    expect(targetValue("abc")).toBe(0);
    expect(targetValue("2400.4")).toBe(2400);
    expect(cleanTargets({ cal: -2400, p: 200, c: -5, f: NaN, fib: 30 })).toEqual({ cal: 0, p: 200, c: 0, f: 0, fib: 30 });
  });
});

describe("moving a food to another meal", () => {
  const eggs: Food = { name: "Eggs", amt: "2", cal: 140, protein: 12, meal: "breakfast", ts: 5 };
  test("works after a sync replaced the day's list (no object identity)", () => {
    const store = coachStore(async () => ok({}), { food: { [D1]: [{ ...eggs }, { name: "Rice", cal: 200, protein: 4, ts: 6 }] } });
    const drawn = { ...store.db.food[D1][0] }; // what the screen holds: a copy, as after a sync
    store.cache((db) => { db.food[D1] = JSON.parse(JSON.stringify(db.food[D1])); });
    expect(moveFood(store, D1, drawn, "lunch")).toBe(true);
    expect(store.db.food[D1].map((x) => x.meal)).toEqual(["lunch", undefined]);
  });
  test("finds the item by its key fields even if another field changed", () => {
    const store = coachStore(async () => ok({}), { food: { [D1]: [{ ...eggs, protein: 13 }] } });
    expect(moveFood(store, D1, eggs, "dinner")).toBe(true);
    expect(store.db.food[D1][0].meal).toBe("dinner");
  });
  test("a food that is gone changes nothing", () => {
    const store = coachStore(async () => ok({}), { food: { [D1]: [{ name: "Rice", cal: 200, protein: 4, ts: 6 }] } });
    expect(moveFood(store, D1, eggs, "dinner")).toBe(false);
    expect(store.db.food[D1][0].meal).toBeUndefined();
  });
});

describe("recipe macro calculation", () => {
  test("only the newest request may write its result", async () => {
    const latest = createLatest();
    const results: string[] = [];
    const replies: Record<string, () => void> = {};
    /* each request finishes when the test says so, not after a timer, so the order is exact on any machine */
    const run = async (label: string) => {
      const token = latest.start();
      await new Promise<void>((r) => { replies[label] = r; });
      if (latest.isCurrent(token)) results.push(label);
    };
    const first = run("slow first");
    const second = run("fast second");
    replies["fast second"]();
    await second;
    replies["slow first"](); // the stale reply lands last
    await first;
    expect(results).toEqual(["fast second"]);
  });
  test("an edit cancels a calculation in flight", async () => {
    const latest = createLatest();
    const token = latest.start();
    latest.cancel(); // the ingredients changed
    expect(latest.isCurrent(token)).toBe(false);
  });
});

describe("stepper input (iOS Safari: typed values count without a blur)", () => {
  test("every keystroke that forms a number is a value", () => {
    expect(stepperValue("285")).toBe(285);
    expect(stepperValue("22.5")).toBe(22.5);
    expect(stepperValue(".5")).toBe(0.5);
    expect(stepperValue(" 8 ")).toBe(8);
  });
  test("partial or junk input is not a value yet, and min is respected", () => {
    for (const raw of ["", "-", "2.", "abc", "1e3"]) expect(stepperValue(raw)).toBeNull();
    expect(stepperValue("-5")).toBe(0);
    expect(stepperValue("3", 5)).toBe(5);
  });
});
