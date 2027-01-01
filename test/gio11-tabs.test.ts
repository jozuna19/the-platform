// QA on release 63: two tabs of the app share one copy on the device, and neither may overwrite what the other saved.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { BASEKEY, createStore, KEY, PENDING, type Store } from "../src/data/store";
import type { Change } from "../src/data/types";
import { applyChanges } from "../src/domain/changes";
import { logWeight } from "../src/domain/coach";
import { planFor, rebuildRunPlan } from "../src/domain/run";
import { deleteSet, logSet } from "../src/domain/training";
// @ts-expect-error untyped test harness
import { API, backend } from "./app-harness.mjs";
import { profile } from "./plan-helpers";
import { doc, food } from "./pr3-helpers";

const TUE = "2026-12-29";
/* locks: the browser has navigator.locks. One holder at a time; the others wait until it is done. */
function tabs(server: any = null, locks = true) {
  const data = new Map<string, string>(), state = { full: false, down: false, room: Infinity, busy: false }, queue: (() => void)[] = [];
  let held = false;
  const grant = () => { while (!held && !state.busy && queue.length) { held = true; try { queue.shift()!(); } finally { held = false; } } };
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
    locks: locks ? { request: (_name, fn) => { queue.push(fn); grant(); return Promise.resolve(); } } : undefined,
    fetch: (async (url: string, init?: RequestInit) => {
      if (!server || state.down) throw new TypeError("offline");
      return server.request(String(url), { ...init, signal: undefined });
    }) as typeof fetch,
    setTimeout: () => 0, clearTimeout: () => {},
  });
  return { open, data, state, queue, grant };
}
const addRun = (s: Store, mi: number) => s.update((db) => { db.runs.push({ d: TUE, mi, t: "30:00", ts: s.stamp() }); });
const remember = (s: Store, what: string) => s.update((db) => { db.memory.push(what); });
const steps = (s: Store, n: number) => s.update((db) => { db.settings.stepTarget = n; });
const waiting = (data: Map<string, string>) => [...data.keys()].filter((k) => k.startsWith(PENDING));
const used = (data: Map<string, string>) => [...data].reduce((n, [k, v]) => n + k.length + v.length, 0);

describe.each([["with locks", true], ["in a browser without locks", false]])("two tabs, offline, %s", (_, locks) => {
  test("a weight in one and a run in the other are both there after a reopen", () => {
    const { open } = tabs(null, locks), a = open(), b = open();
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
    const { open } = tabs(null, locks), a = open();
    logSet(a, TUE, "Bench", 185, 6, 10_000);
    const b = open();
    logSet(a, TUE, "Bench", 185, 5, 20_000);
    logSet(b, TUE, "Bench", 190, 4, 30_000);
    const db = open().db;
    expect(db.lifts.map((x) => x.reps).sort()).toEqual([4, 5, 6]);
    expect(db.log[TUE].exercises!.find((x) => x.name === "Bench")!.done).toBe(3);
  });
  test("a delete in one tab isn't undone by a save in the other", () => {
    const { open } = tabs(null, locks), a = open();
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
    const { open } = tabs(null, locks), a = open();
    a.update((db) => { db.settings.coachTone = "direct"; });
    const b = open();
    a.update((db) => { db.settings.coachTone = "encouraging"; });
    addRun(b, 3);
    expect(open().db.settings.coachTone).toBe("encouraging");
  });
  test("Reset clears this device, whatever another tab saved last", () => {
    const { open } = tabs(null, locks), a = open(), b = open();
    addRun(b, 3);
    a.reset();
    expect(open().db.runs).toEqual([]);
  });
  test("storage another program broke or cleared doesn't take the tab's data with it", () => {
    const { open, data } = tabs(null, locks), a = open();
    addRun(a, 3);
    data.set(KEY, "{not json");
    addRun(a, 4);
    expect(open().db.runs).toHaveLength(2);
    data.delete(KEY);
    addRun(a, 5);
    expect(open().db.runs).toHaveLength(3);
    data.clear();
    addRun(a, 6);
    expect(open().db.runs).toHaveLength(4);
  });
  test("with full storage the other tab's logs are still read, and written once there is room", () => {
    const { open, state } = tabs(null, locks), a = open(), b = open();
    addRun(b, 3);
    state.full = true;
    addRun(a, 4);
    expect(a.db.runs).toHaveLength(2);
    expect(a.storageError).toBeTruthy();
    state.full = false;
    addRun(a, 5);
    expect(a.storageError).toBeNull();
    expect(open().db.runs).toHaveLength(3);
  });
});

describe.each([["with locks", true], ["in a browser without locks", false]])("two tabs that save at the same moment, %s", (_, locks) => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-29T12:00:00Z") }));
  afterEach(() => void vi.useRealTimers());
  const wait = () => void vi.setSystemTime(Date.now() + 2 * 60000);
  /* Runs `first` in tab A, and `second` in tab B in the middle of it, once for each step A takes on the storage. A is as
   * good as suspended there: it goes on only when B is done, with whatever it had read or was about to write. */
  function everywhere(
    start: (s: Store) => void, first: (a: Store) => void, second: (b: Store) => void,
    check: (again: Store, at: string, t: ReturnType<typeof tabs> & { a: Store; b: Store }) => void, before: (b: Store) => void = () => {},
  ) {
    let steps = 1;
    const at: string[] = [];
    for (let n = 0; n < steps; n++) {
      const t = tabs(null, locks);
      start(t.open());
      let i = -1;
      const a = t.open((what, key) => { if (i < 0) return; if (i++ === n) { at[n] = "B saved at A's step " + n + " (" + what + " " + key + ")"; const was = i; i = -1; second(b); i = was; } }), b = t.open();
      before(b);
      i = 0;
      first(a);
      steps = i;
      i = -1;
      check(t.open(), at[n], { ...t, a, b });
    }
    // one of them was right before A wrote the copy, and one before it wrote its own key
    expect(at.some((x) => x.includes("(write " + KEY + ")"))).toBe(true);
    expect(at.some((x) => x.includes("(write " + PENDING))).toBe(true);
  }
  test("B saves a run while A is writing a weigh-in: both are there after a reopen", () => {
    const { open } = tabs(null, locks);
    steps(open(), 9000);
    let writing = false;
    const b = open(), a = open((what, key) => { if (writing && what === "write" && key!.startsWith(PENDING)) { writing = false; addRun(b, 3); } });
    writing = true;
    logWeight(a, TUE, 238);
    expect(writing).toBe(false);
    expect(a.db.runs).toEqual([]); // A had read the copy before B's run was in it
    const again = open();
    expect(again.db.weights).toEqual([{ d: TUE, v: 238 }]);
    expect(again.db.runs.map((x) => x.mi)).toEqual([3]);
  });
  test("wherever B's save falls in A's, nothing is lost, and the next save in either tab has it all", () => {
    everywhere(() => {}, (a) => logWeight(a, TUE, 238), (b) => addRun(b, 3), (again, at, { a, b, open }) => {
      expect([again.db.weights.length, again.db.runs.length], at).toEqual([1, 1]);
      remember(a, "x");
      expect([a.db.weights.length, a.db.runs.length], at).toEqual([1, 1]);
      remember(b, "y");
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

  /* Codex's second re-review, P1 */
  test("A is suspended for minutes, right before any write, while B goes on saving: nothing of B's is lost", () => {
    everywhere(() => {}, (a) => logWeight(a, TUE, 238), (b) => { addRun(b, 3); wait(); remember(b, "x"); wait(); steps(b, 9000); wait(); }, (again, at, { open }) => {
      for (const s of [again, open()]) {
        expect(s.db.weights, at).toEqual([{ d: TUE, v: 238 }]);
        expect(s.db.runs.map((x) => x.mi), at).toEqual([3]);
        expect(s.db.memory, at).toEqual(["x"]);
        expect(s.db.settings.stepTarget, at).toBe(9000);
      }
    });
  });
  test("a set B deleted while A was suspended doesn't come back, though B's later saves were only Coach cards", () => {
    const card = (s: Store, d: string) => s.cache((db) => { db.coachToday[d] = { headline: d, why: "", call: "go", ts: Date.now() }; });
    everywhere((s) => void logSet(s, TUE, "Bench", 185, 6, 10_000), (a) => logWeight(a, TUE, 238), (b) => { deleteSet(b, b.db.lifts[0]); wait(); card(b, "2026-12-28"); wait(); card(b, TUE); wait(); }, (again, at, { a, open }) => {
      addRun(a, 3); // nor with the next save of the tab that was suspended
      for (const s of [again, a, open()]) {
        expect(s.db.lifts, at).toEqual([]);
        expect(Object.keys(s.db.meta.deleted).some((k) => k.startsWith("lifts|")), at).toBe(true);
        expect(Object.keys(s.db.coachToday).sort(), at).toEqual(["2026-12-28", TUE]);
        expect(s.db.weights, at).toHaveLength(1);
      }
    });
  });
  test("new tabs that open, save and close while A is suspended don't clear up what A can still write over", () => {
    let open: () => Store;
    const t = tabs(null, locks);
    open = t.open;
    addRun(open(), 1);
    let asleep = false;
    const a = t.open((what, key) => { if (asleep && what === "write" && key === KEY) { asleep = false; for (const mi of [2, 3, 4]) { addRun(open(), mi); wait(); } } });
    asleep = true;
    logWeight(a, TUE, 238);
    expect(asleep).toBe(false);
    for (let i = 0; i < 2; i++) {
      expect(open().db.runs.map((x) => x.mi).sort()).toEqual([1, 2, 3, 4]);
      expect(open().db.weights).toHaveLength(1);
    }
  });

  /* Codex's second re-review, P2 */
  test("a value B puts back to what it was stays put back, though A had read the one in between", () => {
    everywhere((s) => steps(s, 8000), (a) => remember(a, "x"), (b) => steps(b, 8000), (again, at, { open }) => {
      expect(again.db.settings.stepTarget, at).toBe(8000);
      expect(again.db.memory, at).toEqual(["x"]);
      expect(open().db.settings.stepTarget, at).toBe(8000);
    }, (b) => steps(b, 9000));
  });
  test("so does a switch turned off again, and a value set three times", () => {
    everywhere((s) => s.update((db) => { db.settings.eatBack = false; }), (a) => remember(a, "x"), (b) => { b.update((db) => { db.settings.eatBack = false; }); for (const n of [7000, 9000, 7000]) steps(b, n); }, (again, at) => {
      expect(again.db.settings.eatBack, at).toBe(false);
      expect(again.db.settings.stepTarget, at).toBe(7000);
    }, (b) => { b.update((db) => { db.settings.eatBack = true; }); steps(b, 9000); });
  });
  test("a race moved and moved back is on its first day, in the calendar and in the plan", () => {
    const RACE = "Atlanta Marathon Weekend", FIRST = "2027-03-07", NEXT = "2027-03-14";
    const move = (s: Store, d: string) => {
      const change: Change = { op: "race", name: RACE, change: { d } }, r = applyChanges(s, "2027-01-25", [change], "Move the race");
      if (!r.ok) throw new Error(r.error);
    };
    everywhere((s) => {
      s.update((db) => { db.runProfile = profile({ created: "2026-12-28" }); db.races[RACE] = { ...db.races[RACE], d: FIRST }; });
      rebuildRunPlan(s, "2026-12-28");
    }, (a) => remember(a, "x"), (b) => move(b, FIRST), (again, at) => {
      expect(again.db.races[RACE]!.d, at).toBe(FIRST);
      expect(planFor(again.db, FIRST)?.type, at).toBe("race");
      expect(planFor(again.db, NEXT)?.type, at).not.toBe("race");
      expect(again.db.memory, at).toEqual(["x"]);
    }, (b) => { move(b, NEXT); expect(planFor(b.db, NEXT)?.type).toBe("race"); });
  });
  test("the later of two explicit values wins, whichever tab wrote the copy last", () => {
    everywhere((s) => steps(s, 8000), (a) => remember(a, "x"), (b) => { steps(b, 8000); wait(); steps(b, 10000); }, (again, at) => {
      expect(again.db.settings.stepTarget, at).toBe(10000);
    }, (b) => steps(b, 9000));
  });
  test("a value changed back later stays changed back", () => {
    const { open } = tabs(null, locks), a = open();
    steps(a, 8000);
    const b = open();
    steps(b, 9000);
    a.cache(() => {}); // A has 9000 now
    steps(a, 8000);
    expect(open().db.settings.stepTarget).toBe(8000);
    addRun(b, 3);
    expect(open().db.settings.stepTarget).toBe(8000);
  });

  test("with no room for a key of its own the log itself is still saved", () => {
    const { open, data, state } = tabs(null, locks), a = open();
    addRun(a, 3);
    for (const k of waiting(data)) data.delete(k);
    state.room = used(data) + 300;
    addRun(a, 4);
    expect(a.storageError).toBeNull();
    expect(open().db.runs).toHaveLength(2);
  });
  test("what waits next to the copy never goes to a backup, and makes way when the room is needed", () => {
    const { open, data, state } = tabs(null, locks), a = open();
    for (const mi of [1, 2, 3, 4]) addRun(a, mi);
    expect(a.exportBackup()).not.toContain("\"tabs\"");
    state.room = used(data) + 200;
    for (const mi of [5, 6, 7]) { addRun(a, mi); expect(a.storageError).toBeNull(); }
    expect(used(data)).toBeLessThanOrEqual(state.room);
    expect(open().db.runs.map((x) => x.mi)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
  test("a reset isn't undone by a tab that was suspended with the older copy in hand", () => {
    everywhere((s) => addRun(s, 1), (a) => a.cache((db) => { db.coachToday[TUE] = { headline: "x", why: "", call: "go" }; }), (b) => { addRun(b, 3); b.reset(); wait(); }, (again, at, { data }) => {
      if (at.includes("(write " + KEY + ")")) expect(again.db.runs, at).toEqual([]);
      if (locks) expect(waiting(data).length, at).toBeLessThanOrEqual(2);
    });
  });
});

describe("the lock", () => {
  test("a save is on the device before the tab gets the lock, so closing the tab loses nothing", () => {
    const { open, data, state, queue } = tabs(), a = open();
    steps(a, 8000);
    const copy = data.get(KEY);
    state.busy = true;
    steps(a, 9000);
    addRun(a, 3);
    steps(a, 8000);
    expect(a.saved).toBe(true);
    expect(data.get(KEY)).toBe(copy); // not written without the lock
    queue.length = 0; // the tab is closed
    state.busy = false;
    const db = open().db;
    expect(db.runs).toHaveLength(1);
    expect(db.settings.stepTarget).toBe(8000);
  });
  test("the very first log too, with no copy on the device yet", () => {
    const { open, data, state } = tabs();
    state.busy = true;
    addRun(open(), 3);
    expect(data.has(KEY)).toBe(false);
    expect(open().db.runs).toHaveLength(1);
  });
  test("only its holder writes the copy or clears up, and saves don't pile up", () => {
    const { open, data, state, grant } = tabs(), a = open(), b = open();
    state.busy = true;
    for (const mi of [1, 2, 3]) { addRun(a, mi); addRun(b, mi + 10); }
    expect(waiting(data)).toHaveLength(6);
    state.busy = false;
    grant();
    expect(waiting(data).length).toBeLessThan(6);
    for (const mi of [4, 5, 6]) addRun(a, mi);
    expect(waiting(data)).toHaveLength(1);
    expect(open().db.runs).toHaveLength(9);
  });
  test("with no room a log that has to wait for the lock doesn't count as saved until it is written", () => {
    const { open, data, state, grant } = tabs(), a = open();
    addRun(a, 3);
    for (const k of waiting(data)) data.delete(k);
    state.room = used(data) + 300;
    state.busy = true;
    addRun(a, 4);
    expect(a.saved).toBe(false);
    state.busy = false;
    grant();
    expect(a.saved).toBe(true);
    expect(open().db.runs).toHaveLength(2);
  });
  test("the copy forgets tabs that closed long ago, and nothing they saved", () => {
    const { open, data } = tabs();
    for (let mi = 1; mi <= 70; mi++) addRun(open(), mi);
    expect(Object.keys(JSON.parse(data.get(KEY)!).tabs).length).toBeLessThanOrEqual(50);
    expect(open().db.runs).toHaveLength(70);
  });
});

describe.each([["with locks", true], ["in a browser without locks", false]])("two tabs with sync, %s", (_, locks) => {
  test("the cloud gets a run that was saved in the middle of this tab's save", async () => {
    const server = backend(doc({ meta: { updated: 1000, deleted: {} } })), { open } = tabs(server, locks);
    let writing = false;
    const b = open();
    await b.connect(API, "test-token");
    const a = open((what, key) => { if (writing && what === "write" && key === KEY) { writing = false; addRun(b, 3); } });
    writing = true;
    logWeight(a, TUE, 238);
    expect(writing).toBe(false);
    await a.syncNow();
    expect(server.state().runs).toHaveLength(1);
    expect(server.state().weights).toHaveLength(1);
    expect(server.state().tabs).toBeUndefined();
  });
  test("a tab that syncs sends the other tab's logs too, and shows them", async () => {
    const server = backend(doc({ meta: { updated: 1000, deleted: {} } })), { open } = tabs(server, locks), a = open();
    await a.connect(API, "test-token");
    const b = open();
    addRun(a, 3);
    await b.syncNow();
    expect(server.state().runs).toHaveLength(1);
    expect(b.db.runs).toHaveLength(1);
  });
  test("a tab that was idle doesn't put back a value the cloud has moved on from", async () => {
    const server = backend(doc({ settings: { stepTarget: 8000 }, meta: { updated: 1000, deleted: {} } })), { open, data } = tabs(server, locks), a = open();
    await a.connect(API, "test-token");
    const b = open(), phone = tabs(server, locks).open();
    await phone.connect(API, "test-token");
    steps(phone, 9000);
    await phone.syncNow();
    await b.syncNow(); // b saw 9000, and wrote it down for this device
    expect(JSON.parse(data.get(BASEKEY)!).doc.settings.stepTarget).toBe(9000);
    steps(phone, 10000);
    await phone.syncNow();
    addRun(a, 3);
    await a.syncNow();
    expect(a.db.settings.stepTarget).toBe(10000);
    expect(server.state().settings.stepTarget).toBe(10000);
    expect(server.state().runs).toHaveLength(1);
  });
});
