// The Coach's plan tools: a card by default, applied only when he says so, and never a claim that wasn't saved.
// The conversation tests run the app's real code against the real Worker; only the model's answers are scripted.
import { afterEach, describe, expect, test, vi } from "vitest";
import { createStore, type Store } from "../src/data/store";
import type { Doc } from "../src/data/types";
import { suggestionsFor } from "../src/domain/adapt";
import { applyChanges, answerSuggestion, joinUndos, undoChanges } from "../src/domain/changes";
import { chatContext, chatTurn, coachKey, runAction, todayPayload } from "../src/domain/coach";
import { next7Days, PLAN_TOOLS } from "../src/domain/coachPlan";
import { addDays } from "../src/domain/dates";
import { stepGoal, targetsFor } from "../src/domain/food";
import { curZones, paceFor, planFor, planLabel, racesAll } from "../src/domain/run";
import { saysNow } from "../src/domain/sayso";
import { liftDays, splitDay, splitText } from "../src/domain/training";
// @ts-expect-error plain JS module
import worker from "../worker/src/index.js";
// @ts-expect-error plain JS module
import { CHAT_TOOLS, isClientTool } from "../worker/src/tools.js";
import { clone, doc } from "./pr3-helpers";
import { done, FRI, MON, plan, planStore, PREV, profile, SAT, THU, TUE, types, WED } from "./plan-helpers";

const QUALITY_TO_THU = { changes: [{ weekday: "Wed", run: "none" }, { weekday: "Thu", run: "quality" }] };
const ARMS_FRI = { name: "Shoulders & Arms", weekday: "Fri", exercises: [{ name: "Lateral Raise", sets: 4, reps: "12-15", weight: 20, muscles: ["lateralDelts"] }, { name: "Hammer Curl", sets: 3, reps: 10, weight: 35 }] };
/* every plan tool, the input to call it with, and how to see that it happened */
const CASES: [string, any, (db: Doc) => unknown][] = [
  ["edit_split", QUALITY_TO_THU, splitText],
  ["edit_program", { day: "Push", changes: [{ action: "set", exercise: "Bench", sets: 5, reps: 5, weight: 205 }] }, (db) => db.programs.push.items[0]],
  ["add_training_day", { ...ARMS_FRI, name: "Arm Farm" }, (db) => [liftDays(db), splitText(db)]],
  ["remove_training_day", { day: "Pull" }, (db) => [liftDays(db), splitText(db)]],
  ["rename_training_day", { day: "Push", name: "Chest Day" }, splitText],
  ["set_targets", { calories: 2200, protein: 210, steps: 11000 }, (db) => [targetsFor(db, "train"), targetsFor(db, "rest"), stepGoal(db)]],
  ["move_run", { from: WED, to: THU }, (db) => types(db, MON)],
  ["skip_run", { date: FRI }, (db) => types(db, MON)],
  ["edit_run", { date: FRI, miles: 3, type: "shake" }, (db) => planFor(db, FRI)],
  ["edit_plan", { changes: [{ date: FRI, mi: 4 }, { date: WED, remove: true }] }, (db) => [planFor(db, FRI), planFor(db, WED)]],
  ["rebuild_plan", { weeklyMi: 24, goalTime: "4:30:00" }, (db) => [db.runProfile!.weeklyMi, db.runProfile!.goalSec]],
  ["edit_race", { name: "Winter 10K", date: "2027-02-06", dist: "10K" }, (db) => racesAll(db).map((r) => r.name)],
];

describe("the two halves agree on the tools", () => {
  const tools: any[] = CHAT_TOOLS, byName = new Map(tools.map((t) => [t.name, t]));
  test("every plan tool the app can run is offered to the model, and the other way round", () => {
    expect(CASES.map((c) => c[0]).sort()).toEqual([...PLAN_TOOLS].sort());
    expect(tools.filter((t) => t.input_schema?.properties?.apply_now).map((t) => t.name).sort()).toEqual([...PLAN_TOOLS].sort());
    for (const t of PLAN_TOOLS) expect(isClientTool(t)).toBe(true);
  });
  test.each(CASES)("%s: the input used here is one its schema allows", (tool, input) => {
    const { properties, required } = byName.get(tool).input_schema;
    for (const key of Object.keys(input)) expect(Object.keys(properties)).toContain(key);
    for (const key of required) expect(Object.keys(input)).toContain(key);
  });
});

describe.each(CASES)("%s", (tool, input, seen) => {
  test("suggests by default: a card with exact before and after, and nothing changes until he accepts", () => {
    const store = planStore(done(PREV)), before = clone(seen(store.db));
    const r = runAction(store, MON, { tool, input: { ...input, reason: "Because." } });
    expect(r.status).toBe("suggested");
    expect(r.tell).toMatch(/^NOT APPLIED YET\./);
    expect(r.note).toContain("not applied until you accept it");
    expect(r.undo).toBeUndefined();
    expect(clone(seen(store.db))).toEqual(before);
    const c = suggestionsFor(store, MON).find((x) => x.src === "coach")!;
    expect(c.reason).toBe("Because.");
    expect(c.lines.length).toBeGreaterThan(0);
    for (const x of c.lines) expect(x.from).not.toBe(x.to);
    expect(applyChanges(store, MON, c.changes, c.title, c.id).ok).toBe(true);
    expect(clone(seen(store.db))).not.toEqual(before);
    expect(suggestionsFor(store, MON).filter((x) => x.id === c.id)).toEqual([]);
  });
  test("apply_now saves it at once, says so with what changed, and undo puts it back", () => {
    const store = planStore(done(PREV)), before = clone(seen(store.db));
    const r = runAction(store, MON, { tool, input: { ...input, apply_now: true } });
    expect(r.status).toBe("applied");
    expect(r.tell).toMatch(/^SAVED\./);
    expect(r.note).toMatch(/^✓ /);
    expect(clone(seen(store.db))).not.toEqual(before);
    expect(Object.keys(store.db.suggestions)).toEqual([]);
    expect(undoChanges(store, r.undo!)).toEqual({ ok: true });
    expect(clone(seen(store.db))).toEqual(before);
  });
  test("full storage and no cloud: not saved, and it says so", () => {
    const store = fullStore(), before = clone(seen(store.db));
    for (const apply_now of [true, false]) {
      const r = runAction(store, MON, { tool, input: { ...input, apply_now } });
      expect(r.status).toBe("error");
      expect(r.tell).toMatch(/^NOT SAVED\./);
      expect(r.note).toMatch(/^Not saved: /);
      expect(clone(seen(store.db))).toEqual(before);
      expect(store.db.suggestions).toEqual({});
    }
  });
});
function fullStore() {
  const data = new Map([["platform.v2", JSON.stringify(doc({ runProfile: profile(), genPlan: plan() }))]]);
  return createStore({
    storage: { getItem: (k) => data.get(k) ?? null, setItem: () => { throw new Error("QuotaExceededError"); }, removeItem: () => {} },
    fetch: (async () => { throw new Error("offline"); }) as typeof fetch, setTimeout: () => 0, clearTimeout: () => {},
  });
}

describe("bad requests", () => {
  test.each<[string, any, RegExp]>([
    ["edit_split", { changes: [{ weekday: "Blursday", run: "easy" }] }, /isn't a weekday/],
    ["edit_split", { changes: [{ weekday: "Wed", lift: "Leg Blast" }] }, /no lift day called "Leg Blast"/],
    ["edit_split", { changes: [{ weekday: "Sun", run: "long" }] }, /one long run/],
    ["edit_split", {}, /No days were given/],
    ["edit_split", { changes: [{ weekday: "Wed", run: "quality" }] }, /already looks like that/],
    ["edit_program", { day: "Push", changes: [{ action: "remove", exercise: "Curl" }] }, /isn't in Push/],
    ["add_training_day", { name: "New Day", exercises: [] }, /at least one exercise/],
    ["set_targets", { calories: 300 }, /between 1200 and 6,000/],
    ["set_targets", { calories: "lots" }, /isn't a number/],
    ["set_targets", {}, /No targets/],
    ["move_run", { from: TUE, to: THU }, /no run planned/],
    ["move_run", { from: "2026-12-16", to: THU }, /in the past/],
    ["skip_run", { date: "Friday" }, /look like 2027-01-08/],
    ["edit_run", { date: FRI, miles: 80 }, /between 0.5 and 40/],
    ["edit_race", { name: "Mystery" }, /needs a date/],
    ["fly_to_moon", {}, /NOT SAVED/],
  ])("%s %j is refused, with apply_now or not", (tool, input, why) => {
    const store = planStore(null), before = clone(store.db);
    for (const apply_now of [true, false]) {
      const r = runAction(store, MON, { tool, input: { ...input, apply_now } });
      expect(["error", "none"]).toContain(r.status);
      expect(r.tell).toMatch(/^NOT SAVED/);
      expect(r.tell).toMatch(why);
    }
    expect(store.db).toEqual(before);
  });
  test("only a real true applies: a loose value is still just a card", () => {
    for (const apply_now of ["true", 1, null]) expect(runAction(planStore(null), MON, { tool: "edit_split", input: { ...QUALITY_TO_THU, apply_now } }).status).toBe("suggested");
  });
});

describe("the same idea twice", () => {
  test("is one card; once dismissed it isn't shown again, unless he then says to do it", () => {
    const store = planStore(null), ask = (extra = {}) => runAction(store, MON, { tool: "edit_split", input: { ...QUALITY_TO_THU, ...extra } });
    ask();
    ask({ reason: "again" });
    expect(suggestionsFor(store, MON)).toHaveLength(1);
    store.update((db) => answerSuggestion(db, suggestionsFor(store, MON)[0].id, "dismissed"));
    const r = ask();
    expect(r).toMatchObject({ status: "error", note: null });
    expect(r.tell).toMatch(/no card was shown/);
    expect(suggestionsFor(store, MON)).toEqual([]);
    expect(ask({ apply_now: true }).status).toBe("applied");
  });
});

/* ---------- whole conversations ---------- */
afterEach(() => { vi.unstubAllGlobals(); });
type Block = Record<string, any>;
const call = (id: string, name: string, input: any): Block => ({ type: "tool_use", id, name, input });
const say = (text: string): Block => ({ type: "text", text });
/* a connected store talking to the real Worker; `model` gets each Anthropic request and returns the blocks */
function talk(model: (req: any, n: number) => Block[], lose?: (n: number) => boolean, said = "Move my quality run to Thursday, do it now") {
  const kv = new Map<string, string>(), asked: any[] = [];
  const env = { APP_TOKEN: "t", PLATFORM_STATE: { get: async (k: string) => kv.get(k) ?? null, getWithMetadata: async (k: string) => ({ value: kv.get(k) ?? null, metadata: null }), put: async (k: string, v: string) => void kv.set(k, v), delete: async (k: string) => void kv.delete(k) } };
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (!String(url).includes("anthropic.com")) return new Response("{}", { status: 404 });
    const req = JSON.parse(String(init.body));
    asked.push(req);
    const content = model(req, asked.length);
    return new Response(JSON.stringify({ content, stop_reason: content.some((b) => b.type === "tool_use") ? "tool_use" : "end_turn" }));
  });
  const data = new Map([["platform.v2", JSON.stringify(doc({ runProfile: profile(), genPlan: plan() }))], ["platform.cfg", JSON.stringify({ url: "https://api.test", tok: "t" })]]);
  let sent = 0;
  const store: Store = createStore({
    storage: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) },
    fetch: (async (url: string, init: RequestInit) => { if (lose?.(++sent)) throw new TypeError("offline"); return worker.fetch(new Request(url, { ...init, signal: undefined }), env); }) as typeof fetch,
    setTimeout: () => 0, clearTimeout: () => {},
  });
  store.db.chat.push({ role: "user", content: said, ts: 1 });
  return { store, asked };
}
const results = (req: any) => req.messages.at(-1).content.filter((b: any) => b.type === "tool_result");

describe("a conversation", () => {
  test("the model hears what really happened before it writes its answer", async () => {
    const { store, asked } = talk((req, n) => (n === 1 ? [say("Done, moved it!"), call("a", "edit_split", QUALITY_TO_THU)] : [say(results(req)[0].content.startsWith("NOT APPLIED YET") ? "I suggested it. Accept the card to make it so." : "??")]));
    const turn = await chatTurn(store, MON);
    expect(turn).toMatchObject({ ok: true, suggested: true, undos: [], reply: "I suggested it. Accept the card to make it so." }); // "Done, moved it!" was written too early: never shown
    expect(turn.notes).toEqual([expect.stringContaining("Plan update suggested · Weekly split")]);
    expect(splitDay(store.db, 3).role).toBe("quality");
    expect(results(asked[1])[0]).toMatchObject({ tool_use_id: "a", is_error: false });
  });
  test("told to do it now: saved first, then confirmed, with undo", async () => {
    const { store } = talk((req, n) => (n === 1 ? [call("a", "edit_split", { ...QUALITY_TO_THU, apply_now: true })] : [say(results(req)[0].content)]));
    const turn = await chatTurn(store, MON);
    expect(turn.reply).toMatch(/^SAVED\. The app now shows: .*Every Thu: Pull → Pull \+ Tempo run/);
    expect(splitDay(store.db, 4).text).toBe("Pull + Tempo run");
    expect(planFor(store.db, THU)?.type).toBe("tempo");
    expect(undoChanges(store, joinUndos(turn.undos)).ok).toBe(true);
    expect(splitDay(store.db, 4).text).toBe("Pull");
  });
  test("the model can't skip the card on its own: without his say-so, apply_now still only suggests", async () => {
    const { store, asked } = talk((_req, n) => (n === 1 ? [call("a", "remove_training_day", { day: "Pull", apply_now: true })] : [say("I suggested it.")]), undefined, "Look up marathon training tips");
    const turn = await chatTurn(store, MON);
    expect(turn).toMatchObject({ suggested: true, undos: [] });
    expect(results(asked[1])[0].content).toMatch(/^NOT APPLIED YET\./);
    expect(liftDays(store.db)).toContain("pull");
  });
  test("nor by suggesting a card first and then calling it accepted: \"do it now\" came before that card", async () => {
    const { store, asked } = talk((_req, n) => (n < 3 ? [call("x" + n, "remove_training_day", { day: "Pull", apply_now: n === 2 })] : [say("I suggested it.")]), undefined, "do it now");
    const turn = await chatTurn(store, MON);
    expect(results(asked[1])[0].content).toMatch(/^NOT APPLIED YET\./);
    expect(results(asked[2])[0].content).toMatch(/^NOT APPLIED YET\./);
    expect(turn.undos).toEqual([]);
    expect(liftDays(store.db)).toContain("pull");
  });
  test.each([
    "do it now", "Just change it", "apply it", "Move my run to Friday right now", "yes", "Yeah, go ahead", "add a shoulder day on Friday, don’t ask, just do it", "Make the change",
    "Can you move it to Friday right now?", "Ok, do it", "Swap bench for dips and move my run to Friday, do it now",
  ])("\"%s\" counts as his say-so", (text) => { expect(saysNow(text)).toBe(true); });
  test.each([
    "Move my quality run to Thursday", "Can you add a 4th lift day?", "Not now", "don't change it now", "Don’t do it yet", "should I move it now?", "What if we swap bench?", "",
    "Ok, how did I sleep?", "Yes I ran today, 5 miles", "I won't do it now", "No, leave it", "I'm tired now", "Would it help to move it now?", "maybe move it now",
  ])("\"%s\" doesn't", (text) => { expect(saysNow(text)).toBe(false); });
  test("a change that fails comes back as an error, so the model can fix it in the same turn", async () => {
    const { store, asked } = talk((_req, n) => (n === 1 ? [call("a", "move_run", { from: TUE, to: THU, apply_now: true })] : n === 2 ? [call("b", "move_run", { from: WED, to: THU, apply_now: true })] : [say("Moved to Thursday.")]));
    const turn = await chatTurn(store, MON);
    expect(results(asked[1])[0]).toMatchObject({ is_error: true, content: expect.stringMatching(/^NOT SAVED\..*no run planned/) });
    expect(results(asked[2])[0]).toMatchObject({ is_error: false, content: expect.stringMatching(/^SAVED\./) });
    expect(turn.notes).toHaveLength(2);
    expect(types(store.db, MON)).toEqual(["-", "-", "-", "tempo", "easy", "long", "-"]);
  });
  test("several calls at once each get their own result", async () => {
    const { store, asked } = talk((_req, n) => (n === 1 ? [call("a", "log_weight", { lb: 231 }), call("b", "remove_training_day", { day: "Nope" }), call("c", "skip_run", { date: FRI, apply_now: true })] : [say("ok")]), undefined, "I'm 231 today. Skip Friday's run, do it now");
    await chatTurn(store, MON);
    expect(results(asked[1]).map((r: any) => [r.tool_use_id, r.is_error])).toEqual([["a", false], ["b", true], ["c", false]]);
    expect(store.db.weights.at(-1)!.v).toBe(231);
    expect(planFor(store.db, FRI)).toBeNull();
  });
  test("the connection drops after the change: it says what happened in the app and keeps the undo", async () => {
    const { store } = talk(() => [call("a", "skip_run", { date: FRI, apply_now: true })], (n) => n === 2, "Skip Friday's run, do it now");
    const turn = await chatTurn(store, MON);
    expect(turn.reply).toMatch(/lost the connection.*Here is what happened/);
    expect(turn.notes[0]).toMatch(/^✓ Skip a run/);
    expect(turn.undos).toHaveLength(1);
  });
  test("a model that never stops calling tools is made to answer", async () => {
    const { store, asked } = talk((req, n) => (req.tool_choice?.type === "none" ? [say("Here is where we are.")] : [call("x" + n, "log_weight", { lb: 230 + n })]));
    expect((await chatTurn(store, MON)).reply).toBe("Here is where we are.");
    expect(asked.length).toBeLessThanOrEqual(6);
  });
});

/* ---------- what the coach is told ---------- */
describe("the next 7 days the coach quotes", () => {
  test("are exactly what the app shows: dates, miles, paces, steps, lifts", () => {
    const store = planStore(done(PREV), { runPlan: { [FRI]: { type: "easy", mi: 3.5, note: "short one" } } });
    const week = chatContext(store, MON).next7Days, zones = curZones(store.db, store.strava, MON);
    expect(week.map((d) => d.date)).toEqual(Array.from({ length: 7 }, (_, i) => addDays(MON, i)));
    for (const d of week) {
      const p = planFor(store.db, d.date);
      if (!p) expect(d.run).toBeNull();
      else expect(d.run).toMatchObject({ type: p.type, miles: p.mi, label: planLabel(p), pace: paceFor(p, zones), done: false });
    }
    expect(week.map((d) => d.lift)).toEqual(["Lower", "Push", null, "Pull", null, null, "Rest"]);
    expect(week[0].exercises![0]).toBe("Back Squat 3 × 6 @ 275 lb");
    expect((week[2].run as any).steps).toHaveLength(3);
    expect((week[4].run as any).miles).toBe(3.5);
    expect(todayPayload(store, MON).next7Days).toEqual(week);
  });
  test("follow an edit at once, and show a waiting card as waiting", () => {
    const store = planStore(done(PREV));
    runAction(store, MON, { tool: "edit_split", input: QUALITY_TO_THU });
    let ctx = chatContext(store, MON);
    expect(ctx.next7Days[2].run).toMatchObject({ type: "tempo" }); // still Wednesday
    expect(ctx.pendingSuggestions).toEqual([expect.objectContaining({ from: "you", status: "waiting for him, not applied" })]);
    runAction(store, MON, { tool: "edit_split", input: { ...QUALITY_TO_THU, apply_now: true } });
    ctx = chatContext(store, MON);
    expect(ctx.next7Days[2]).toMatchObject({ lift: "Rest", run: null });
    expect(ctx.next7Days[3]).toMatchObject({ weekday: "Thu", lift: "Pull", run: { type: "tempo", miles: 5 } });
    expect(ctx.weeklySplit).toContain("Thu Pull + Tempo run");
    expect(ctx.running.coachProfile).toMatchObject({ runDays: ["Thu", "Fri", "Sat"], workoutDay: "Thu", longDay: "Sat" });
    expect(ctx.pendingSuggestions).toEqual([]);
  });
  test("reach the model word for word", async () => {
    const { store, asked } = talk(() => [say("Saturday is 10 miles.")]);
    await chatTurn(store, MON);
    const system = asked[0].system.map?.((b: any) => b.text).join("\n") ?? asked[0].system;
    expect(system).toContain(JSON.stringify(next7Days(store, MON)));
    expect(system).toContain("CONTEXT.next7Days");
  });
  test("a day he lifts is counted once he starts it", () => {
    const store = planStore(null);
    store.update((db) => { db.log[MON] = { kind: "legs", exercises: [{ name: "Back Squat", scheme: "3 × 6", target: 3, done: 2 }] } as any; });
    expect(next7Days(store, MON)[0].exercises![0]).toContain("(2 of 3 sets done)");
  });
});

describe("a 4th lift day, asked for in chat", () => {
  test("Beach Day on Friday shows up in everything the coach is told, then renames and goes away", () => {
    const store = planStore(done(PREV)), key = coachKey(store, FRI);
    expect(runAction(store, MON, { tool: "add_training_day", input: { ...ARMS_FRI, name: "Beach Day", apply_now: true } }).status).toBe("applied");
    const ctx = () => chatContext(store, MON);
    expect(ctx().weeklySplit).toContain("Fri Beach Day + Easy run");
    expect(ctx().next7Days[4]).toMatchObject({ date: FRI, lift: "Beach Day", exercises: ["Lateral Raise 4 × 12–15 @ 20 lb", "Hammer Curl 3 × 10 @ 35 lb"], run: { type: "easy", miles: 5 } });
    expect(ctx().trainingDays.find((d) => d.name === "Beach Day")!.weekdays).toEqual(["Fri"]);
    expect(coachKey(store, FRI)).not.toBe(key); // the Today card is written again
    runAction(store, MON, { tool: "rename_training_day", input: { day: "beach day", name: "Delts + Guns", apply_now: true } });
    expect(ctx().next7Days[4].lift).toBe("Delts + Guns");
    runAction(store, MON, { tool: "remove_training_day", input: { day: "Delts + Guns", apply_now: true } });
    expect(ctx().next7Days[4]).toMatchObject({ lift: null, run: { type: "easy" } });
    expect(JSON.stringify(ctx())).not.toContain("Delts + Guns");
    expect(types(store.db, SAT, 1)).toEqual(["long"]);
  });
});
