// QA on release 63: two tabs of the app share one copy on the device, and neither may overwrite what the other saved.
import { describe, expect, test } from "vitest";
import { BASEKEY, createStore, KEY, type Store } from "../src/data/store";
import { logWeight } from "../src/domain/coach";
import { deleteSet, logSet } from "../src/domain/training";
// @ts-expect-error untyped test harness
import { API, backend } from "./app-harness.mjs";
import { doc, food } from "./pr3-helpers";

const TUE = "2026-12-29";
function tabs(server: any = null) {
  const data = new Map<string, string>(), state = { full: false, down: false };
  const open = (): Store => createStore({
    storage: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => { if (state.full) throw new Error("QuotaExceededError"); data.set(k, v); }, removeItem: (k) => void data.delete(k) },
    fetch: (async (url: string, init?: RequestInit) => {
      if (!server || state.down) throw new TypeError("offline");
      return server.request(String(url), { ...init, signal: undefined });
    }) as typeof fetch,
    setTimeout: () => 0, clearTimeout: () => {},
  });
  return { open, data, state };
}
const addRun = (s: Store, mi: number) => s.update((db) => { db.runs.push({ d: TUE, mi, t: "30:00", ts: s.stamp() }); });

describe("two tabs, offline", () => {
  test("a weight in one and a run in the other are both there after a reopen", () => {
    const { open } = tabs(), a = open(), b = open();
    logWeight(a, TUE, 238);
    addRun(b, 3);
    const again = open();
    expect(again.db.weights).toEqual([{ d: TUE, v: 238 }]);
    expect(again.db.runs.map((x) => x.mi)).toEqual([3]);
    addRun(a, 4); // the first tab picks up the second one's run as soon as it saves
    expect(a.db.runs.map((x) => x.mi).sort()).toEqual([3, 4]);
    expect(open().db.weights).toHaveLength(1);
  });
  test("sets on the same card from both tabs all count", () => {
    const { open } = tabs(), a = open();
    logSet(a, TUE, "Bench", 185, 6, 10_000);
    const b = open();
    logSet(a, TUE, "Bench", 185, 5, 20_000);
    logSet(b, TUE, "Bench", 190, 4, 30_000);
    const db = open().db;
    expect(db.lifts.map((x) => x.reps).sort()).toEqual([4, 5, 6]);
    expect(db.log[TUE].exercises!.find((x) => x.name === "Bench")!.done).toBe(3);
  });
  test("a delete in one tab isn't undone by a save in the other", () => {
    const { open } = tabs(), a = open();
    logSet(a, TUE, "Bench", 185, 6, 10_000);
    logSet(a, TUE, "Bench", 185, 5, 20_000);
    a.update((db) => { db.food[TUE] = [food("Eggs", "breakfast", { id: "f1" })]; });
    const b = open();
    deleteSet(a, a.db.lifts[0]);
    a.remove("food." + TUE, (db) => db.food[TUE], a.db.food[TUE][0]);
    logWeight(b, TUE, 238);
    const db = open().db;
    expect(db.lifts.map((x) => x.reps)).toEqual([5]);
    expect(db.food[TUE]).toEqual([]);
    expect(db.weights).toHaveLength(1);
  });
  test("an edit in one tab isn't put back by the other's older value", () => {
    const { open } = tabs(), a = open();
    a.update((db) => { db.settings.coachTone = "direct"; });
    const b = open();
    a.update((db) => { db.settings.coachTone = "encouraging"; });
    addRun(b, 3);
    expect(open().db.settings.coachTone).toBe("encouraging");
  });
  test("Reset clears this device, whatever another tab saved last", () => {
    const { open } = tabs(), a = open(), b = open();
    addRun(b, 3);
    a.reset();
    expect(open().db.runs).toEqual([]);
  });
  test("storage another program broke or cleared doesn't take the tab's data with it", () => {
    const { open, data } = tabs(), a = open();
    addRun(a, 3);
    data.set(KEY, "{not json");
    addRun(a, 4);
    expect(open().db.runs).toHaveLength(2);
    data.delete(KEY);
    addRun(a, 5);
    expect(open().db.runs).toHaveLength(3);
  });
  test("with full storage the other tab's logs are still read, and written once there is room", () => {
    const { open, state } = tabs(), a = open(), b = open();
    addRun(b, 3);
    state.full = true;
    addRun(a, 4);
    expect(a.db.runs).toHaveLength(2);
    expect(a.storageError).toBeTruthy();
    state.full = false;
    addRun(a, 5);
    expect(open().db.runs).toHaveLength(3);
  });
});

describe("two tabs with sync", () => {
  test("a tab that syncs sends the other tab's logs too, and shows them", async () => {
    const server = backend(doc({ meta: { updated: 1000, deleted: {} } })), { open } = tabs(server), a = open();
    await a.connect(API, "test-token");
    const b = open();
    addRun(a, 3);
    await b.syncNow();
    expect(server.state().runs).toHaveLength(1);
    expect(b.db.runs).toHaveLength(1);
  });
  test("a tab that was idle doesn't put back a value the cloud has moved on from", async () => {
    const server = backend(doc({ settings: { stepTarget: 8000 }, meta: { updated: 1000, deleted: {} } })), { open, data } = tabs(server), a = open();
    await a.connect(API, "test-token");
    const b = open(), phone = tabs(server).open();
    await phone.connect(API, "test-token");
    phone.update((db) => { db.settings.stepTarget = 9000; });
    await phone.syncNow();
    await b.syncNow(); // b saw 9000, and wrote it down for this device
    expect(JSON.parse(data.get(BASEKEY)!).doc.settings.stepTarget).toBe(9000);
    phone.update((db) => { db.settings.stepTarget = 10000; });
    await phone.syncNow();
    addRun(a, 3);
    await a.syncNow();
    expect(a.db.settings.stepTarget).toBe(10000);
    expect(server.state().settings.stepTarget).toBe(10000);
    expect(server.state().runs).toHaveLength(1);
  });
});
