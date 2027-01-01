// QA on release 63: two tabs of the app share one copy on the device, and neither may overwrite what the other saved.
import { afterEach, describe, expect, test, vi } from "vitest";
import { BASEKEY, createStore, KEY, PENDING, SETTLE_MS, type Store } from "../src/data/store";
import { logWeight } from "../src/domain/coach";
import { deleteSet, logSet } from "../src/domain/training";
// @ts-expect-error untyped test harness
import { API, backend } from "./app-harness.mjs";
import { doc, food } from "./pr3-helpers";

const TUE = "2026-12-29";
function tabs(server: any = null) {
  const data = new Map<string, string>(), state = { full: false, down: false, room: Infinity };
  /* step: called before each thing the tab does to the storage, which is where another tab can come in between */
  const open = (step: (what: string, key?: string) => void = () => {}): Store => createStore({
    storage: {
      getItem: (k) => { const v = data.get(k) ?? null; step("read", k); return v; },
      setItem: (k, v) => {
        step("write", k);
        const used = [...data].reduce((a, [q, x]) => a + (q === k ? 0 : q.length + x.length), 0);
        if (state.full || used + k.length + v.length > state.room) throw new Error("QuotaExceededError");
        data.set(k, v);
      },
      removeItem: (k) => { step("remove", k); data.delete(k); },
      get length() { return data.size; },
      key: (i) => [...data.keys()][i] ?? null,
    },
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

describe("two tabs that save at the same moment", () => {
  afterEach(() => void vi.useRealTimers());
  const waiting = (data: Map<string, string>) => [...data.keys()].filter((k) => k.startsWith(PENDING));
  /* Runs `first` in tab A, and `second` in tab B in the middle of it, once for each step A takes on the storage. */
  function everywhere(start: (s: Store) => void, first: (a: Store) => void, second: (b: Store) => void, check: (again: Store, at: string, t: ReturnType<typeof tabs> & { a: Store; b: Store }) => void) {
    let steps = 1;
    for (let n = 0; n < steps; n++) {
      const t = tabs();
      start(t.open());
      let i = -1, at = "";
      const a = t.open((what, key) => { if (i < 0) return; if (i++ === n) { at = "B saved at A's step " + n + " (" + what + " " + key + ")"; const was = i; i = -1; second(b); i = was; } }), b = t.open();
      i = 0;
      first(a);
      steps = i;
      i = -1;
      check(t.open(), at, { ...t, a, b });
    }
    expect(steps).toBeGreaterThanOrEqual(3); // at least: read the copy, write its own key, write the copy
  }
  test("A reads, B saves a run, A writes a weigh-in: both are there after a reopen", () => {
    const { open } = tabs();
    open().update((db) => { db.settings.stepTarget = 9000; });
    let reading = false;
    const b = open(), a = open((what, key) => { if (reading && what === "read" && key === KEY) { reading = false; addRun(b, 3); } });
    reading = true;
    logWeight(a, TUE, 238);
    expect(reading).toBe(false);
    expect(a.db.runs).toEqual([]); // A had read the copy before B's run was in it
    const again = open();
    expect(again.db.weights).toEqual([{ d: TUE, v: 238 }]);
    expect(again.db.runs.map((x) => x.mi)).toEqual([3]);
  });
  test("wherever B's save falls in A's, nothing is lost, and the next save in either tab has it all", () => {
    everywhere(() => {}, (a) => logWeight(a, TUE, 238), (b) => addRun(b, 3), (again, at, { a, b, open }) => {
      expect([again.db.weights.length, again.db.runs.length], at).toEqual([1, 1]);
      a.update((db) => { db.memory.push("x"); });
      expect([a.db.weights.length, a.db.runs.length], at).toEqual([1, 1]);
      b.update((db) => { db.memory.push("y"); });
      expect([b.db.weights.length, b.db.runs.length, b.db.memory.length], at).toEqual([1, 1, 2]);
      expect(open().db.runs, at).toHaveLength(1);
    });
  });
  test("several saves of B inside one of A, with both tabs closed after", () => {
    everywhere((s) => addRun(s, 1), (a) => logWeight(a, TUE, 238), (b) => { addRun(b, 3); b.update((db) => { db.settings.coachTone = "direct"; }); addRun(b, 4); }, (again, at) => {
      expect(again.db.runs.map((x) => x.mi).sort(), at).toEqual([1, 3, 4]);
      expect(again.db.settings.coachTone, at).toBe("direct"); // A's older value isn't an edit
      expect(again.db.weights, at).toHaveLength(1);
    });
  });
  test("sets on one card from both tabs, and the card's count", () => {
    everywhere((s) => void logSet(s, TUE, "Bench", 185, 6, 10_000), (a) => void logSet(a, TUE, "Bench", 185, 5, 20_000), (b) => void logSet(b, TUE, "Bench", 190, 4, 30_000), (again, at) => {
      expect(again.db.lifts.map((x) => x.reps).sort(), at).toEqual([4, 5, 6]);
      expect(again.db.log[TUE].exercises!.find((x) => x.name === "Bench")!.done, at).toBe(3);
    });
  });
  test("a delete in B stays a delete", () => {
    everywhere((s) => { logSet(s, TUE, "Bench", 185, 6, 10_000); logSet(s, TUE, "Bench", 185, 5, 20_000); }, (a) => logWeight(a, TUE, 238), (b) => void deleteSet(b, b.db.lifts[0]), (again, at) => {
      expect(again.db.lifts.map((x) => x.reps), at).toEqual([5]);
      expect(again.db.log[TUE].exercises!.find((x) => x.name === "Bench")!.done, at).toBe(1);
    });
  });
  test("a value changed back later stays changed back", () => {
    const { open } = tabs(), a = open();
    a.update((db) => { db.settings.stepTarget = 8000; });
    const b = open();
    b.update((db) => { db.settings.stepTarget = 9000; });
    a.cache(() => {}); // A has 9000 now
    a.update((db) => { db.settings.stepTarget = 8000; });
    expect(open().db.settings.stepTarget).toBe(8000);
    addRun(b, 3);
    expect(open().db.settings.stepTarget).toBe(8000);
  });
  test("what waits next to the copy is cleared up, never goes to a backup, and a tab keeps one at a time", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-29T12:00:00Z") });
    const { open, data } = tabs(), a = open(), b = open();
    addRun(a, 3);
    addRun(a, 4);
    addRun(b, 5);
    expect(waiting(data)).toHaveLength(2);
    expect(a.exportBackup()).not.toContain("\"tabs\"");
    vi.setSystemTime(Date.now() + SETTLE_MS + 1000);
    const c = open();
    addRun(c, 6);
    expect(waiting(data)).toHaveLength(1);
    expect(open().db.runs).toHaveLength(4);
  });
  test("one that was written over long ago is still merged in before it is cleared up", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-29T12:00:00Z") });
    everywhere(() => {}, (a) => logWeight(a, TUE, 238), (b) => addRun(b, 3), (_, at, { open, data }) => {
      for (const mi of [4, 5, 6]) { vi.setSystemTime(Date.now() + 2 * SETTLE_MS); addRun(open(), mi); }
      expect(waiting(data), at).toHaveLength(1);
      expect(open().db.runs.map((x) => x.mi).sort(), at).toEqual([3, 4, 5, 6]);
      expect(open().db.weights, at).toHaveLength(1);
    });
  });
  test("a device that slept between A's read and its write reads again first", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-29T12:00:00Z") });
    const { open } = tabs(), b = open();
    addRun(b, 1);
    let asleep = false;
    const a = open((what, key) => {
      if (!asleep || what !== "read" || key !== KEY) return;
      asleep = false;
      addRun(b, 3);
      vi.setSystemTime(Date.now() + 10 * SETTLE_MS);
      addRun(b, 4); // and B's first save is no longer waiting next to the copy
    });
    asleep = true;
    logWeight(a, TUE, 238);
    expect(a.db.runs.map((x) => x.mi)).toEqual([1, 3, 4]);
    expect(open().db.runs).toHaveLength(3);
    expect(open().db.weights).toHaveLength(1);
  });
  test("with no room for the extra copy the log itself is still saved", () => {
    const { open, data, state } = tabs(), a = open();
    addRun(a, 3);
    for (const k of waiting(data)) data.delete(k);
    state.room = [...data].reduce((n, [k, v]) => n + k.length + v.length, 0) + 300;
    addRun(a, 4);
    expect(a.storageError).toBeNull();
    expect(open().db.runs).toHaveLength(2);
  });
  test("Reset clears what other tabs left waiting too", () => {
    everywhere(() => {}, (a) => logWeight(a, TUE, 238), (b) => addRun(b, 3), (_, at, { a, open, data }) => {
      a.reset();
      expect(waiting(data), at).toEqual([]);
      expect([open().db.runs, open().db.weights], at).toEqual([[], []]);
    });
  });
});

describe("two tabs with sync", () => {
  test("the cloud gets a run that was written over on this device", async () => {
    const server = backend(doc({ meta: { updated: 1000, deleted: {} } })), { open } = tabs(server);
    let reading = false;
    const b = open();
    await b.connect(API, "test-token");
    const a = open((what, key) => { if (reading && what === "read" && key === KEY) { reading = false; addRun(b, 3); } });
    reading = true;
    logWeight(a, TUE, 238);
    await a.syncNow();
    expect(server.state().runs).toHaveLength(1);
    expect(server.state().weights).toHaveLength(1);
    expect(server.state().tabs).toBeUndefined();
  });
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
