// The rebuilt app's store and actions against the real Worker code with in-memory KV.
// `classic` is the v52 app, for devices that have not picked up the new build yet.
import { describe, expect, test } from "vitest";
import { createStore, KEY, CFGKEY, type Store } from "../src/data/store";
import type { Doc } from "../src/data/types";
import { logWeight } from "../src/domain/coach";
import { addFoods } from "../src/domain/food";
import { logSet, removeExercise, sessionFor, undoSet } from "../src/domain/training";
// @ts-expect-error untyped test harness
import { API, backend, count, device as classicDevice, history } from "./app-harness.mjs";

const TOKEN = "test-token";
const DAY = "2026-12-28"; // a Monday: Lower
const FULL: Record<string, number> = count(history());

type Server = any;

function device(server: Server, storage = new Map<string, string>()) {
  const timers = new Map<number, () => void>();
  let next = 1, inFlight = 0, online = true;
  const store = createStore({
    storage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => void storage.set(k, v),
      removeItem: (k) => void storage.delete(k),
    },
    fetch: (async (url: string, init?: RequestInit) => {
      inFlight++;
      try {
        if (!online) throw new TypeError("offline");
        return await server.request(String(url), init);
      } finally { inFlight--; }
    }) as typeof fetch,
    setTimeout: (fn, ms) => { const id = next++; if (ms <= 1000) timers.set(id, fn); return id; },
    clearTimeout: (id) => timers.delete(id),
  });
  /* fires the save debounce and waits for the requests it starts */
  async function settle() {
    for (let idle = 0; idle < 5; ) {
      await new Promise((r) => setImmediate(r));
      const due = [...timers.values()];
      timers.clear();
      due.forEach((fn) => fn());
      idle = due.length || inFlight ? 0 : idle + 1;
    }
  }
  return {
    store, storage, settle,
    async open() { await store.syncNow(); await settle(); },
    goOffline() { online = false; },
    async reconnect() { online = true; await store.syncNow(); await settle(); },
  };
}

async function synced(server: Server) {
  const d = device(server);
  await d.store.connect(API, TOKEN);
  await d.settle();
  return d;
}

async function lift(d: ReturnType<typeof device>, name: string, wt: number, reps: number) {
  d.store.update((db) => { db.lifts.push({ lift: name, wt, reps, d: DAY, ts: d.store.stamp() }); });
  await d.settle();
}
async function eat(d: ReturnType<typeof device>, name: string, cal: number) {
  addFoods(d.store, DAY, [{ name, cal, protein: 20 }], "quick");
  await d.settle();
}

const has = (doc: Doc, name: string) => doc.lifts.some((x) => x.lift === name);
const foods = (doc: Doc) => Object.values(doc.food).flat().map((x) => x.name);
function expectHistory(doc: Doc) {
  const c = count(doc);
  for (const k of Object.keys(FULL)) expect(c[k], k).toBeGreaterThanOrEqual(FULL[k]);
}
const removeLift = (store: Store, i: number) => store.remove("lifts", (db) => db.lifts, store.db.lifts[i]);

describe("merge before write", () => {
  test("a new device only adds to the cloud, before and after connecting", async () => {
    const server = backend(history());
    const fresh = device(server);
    await lift(fresh, "Deadlift", 315, 3);
    await fresh.store.connect(API, TOKEN);
    await eat(fresh, "Eggs", 140);
    const cloud = server.state();
    expectHistory(cloud);
    expect(has(cloud, "Deadlift") && foods(cloud).includes("Eggs")).toBe(true);
    expect(cloud.settings.eatBack).toBe(true);
    expect(cloud.settings.targets.train.cal).toBe(2000);
    expectHistory(fresh.store.db);
  });

  test("connecting, and looking at today, writes nothing", async () => {
    const server = backend(history());
    const fresh = await synced(server);
    expect(sessionFor(fresh.store.db, DAY).draft).toBe(true);
    await fresh.settle();
    expect(server.puts).toBe(0);
    expectHistory(fresh.store.db);
  });

  test("logs made before the first pull finished are merged in", async () => {
    const server = backend(history());
    const d = device(server, new Map([[CFGKEY, JSON.stringify({ url: API, tok: TOKEN })]]));
    d.goOffline();
    await eat(d, "Rice", 200);
    await d.reconnect();
    expectHistory(server.state());
    expect(foods(server.state())).toContain("Rice");
  });

  test("a stale phone does not overwrite the desktop", async () => {
    const server = backend(history());
    const phone = await synced(server), desktop = await synced(server);
    await lift(desktop, "Press", 135, 5);
    await eat(phone, "Yogurt", 90);
    expect(has(server.state(), "Press")).toBe(true);
    expect(foods(server.state())).toContain("Yogurt");
    expect(has(phone.store.db, "Press")).toBe(true);
  });

  test("reset clears the device only, and the data comes back on reopen", async () => {
    const server = backend(history());
    const phone = await synced(server);
    phone.store.reset();
    expect(phone.store.db.lifts).toHaveLength(0);
    await eat(phone, "Banana", 100);
    expectHistory(server.state());
    const reopened = device(server, phone.storage);
    await reopened.open();
    expectHistory(reopened.store.db);
    expect(foods(server.state())).toContain("Banana");
  });

  test("offline logs on both sides merge, even across a reopen", async () => {
    const server = backend(history());
    const phone = await synced(server), desktop = await synced(server);
    phone.goOffline();
    await lift(phone, "Curl", 35, 12);
    logWeight(phone.store, DAY, 231.4);
    await phone.settle();
    await lift(desktop, "Dip", 45, 10);
    const reopened = device(server, phone.storage);
    await reopened.open();
    const cloud = server.state();
    expect(has(cloud, "Curl") && has(cloud, "Dip")).toBe(true);
    expect(cloud.weights.some((x: any) => x.v === 231.4)).toBe(true);
    expectHistory(cloud);
  });

  test("a lagging KV read does not undo a save", async () => {
    const server = backend(history());
    const phone = await synced(server);
    const before = JSON.stringify(server.state());
    await lift(phone, "Press", 135, 5);
    server.staleReads.push(before, "{}");
    await phone.open();
    await phone.open();
    expect(has(phone.store.db, "Press")).toBe(true);
    expect(has(server.state(), "Press")).toBe(true);
    expectHistory(server.state());
  });

  test("an overwritten cloud copy is repaired by the next sync", async () => {
    const server = backend(history());
    const phone = await synced(server);
    await lift(phone, "Press", 135, 5);
    await server.put({ log: {}, weights: [], waist: [], lifts: [], runs: [], food: {}, dtype: {}, meta: { updated: Date.now() + 5000 } });
    await phone.open();
    expectHistory(server.state());
    expect(has(server.state(), "Press")).toBe(true);
  });

  test("a deleted lift stays deleted on every device", async () => {
    const server = backend(history());
    const phone = await synced(server), desktop = await synced(server);
    const before = server.state().lifts.length;
    removeLift(phone.store, 0);
    await phone.settle();
    await eat(desktop, "Toast", 80);
    await phone.open();
    for (const doc of [server.state(), phone.store.db, desktop.store.db] as Doc[]) {
      expect(doc.lifts).toHaveLength(before - 1);
      expect(doc.lifts.some((x) => x.wt === 185)).toBe(false);
    }
  });

  test("importing a backup adds and restores, never removes", async () => {
    const server = backend(history());
    const phone = await synced(server);
    for (const empty of ["{}", "[]", JSON.stringify({ log: {}, lifts: [], food: {} })]) phone.store.importBackup(empty);
    await phone.settle();
    expectHistory(server.state());
    const backup = phone.store.exportBackup();
    removeLift(phone.store, 0);
    await phone.settle();
    expect(phone.store.importBackup(backup)).toBe(true);
    await phone.settle();
    await phone.open();
    expect(server.state().lifts.some((x: any) => x.wt === 185)).toBe(true);
    expectHistory(server.state());
  });

  test("Health Auto Export keeps its own store, and the app still reads it", async () => {
    const server = backend(history());
    const phone = await synced(server);
    const push = { data: { metrics: [{ name: "step_count", units: "count", data: [{ date: `${DAY} 00:00:00 -0500`, qty: 6400 }] }] } };
    expect((await server.pushHealth(push)).status).toBe(200);
    const health = JSON.stringify(server.healthDoc());
    await lift(phone, "Press", 135, 5);
    await phone.store.pullHealth();
    phone.store.reset();
    await phone.open();
    expect(JSON.stringify(server.healthDoc())).toBe(health);
    expect(server.state().health).toBeUndefined();
    expect(phone.store.health[DAY]?.metrics?.steps).toBe(6400);
  });
});

describe("per-set logging", () => {
  test("logging a set writes the lift and the day's session, and undo removes one of two identical sets", async () => {
    const server = backend(history());
    const phone = await synced(server);
    const t = Date.now();
    logSet(phone.store, DAY, "Back Squat", 275, 6, t);
    logSet(phone.store, DAY, "Back Squat", 275, 6, t + 90_000); // a real second set, after rest
    await phone.settle();
    const squats = () => (server.state() as Doc).lifts.filter((x) => x.lift === "Back Squat");
    expect(squats()).toHaveLength(2);
    expect(server.state().log[DAY].kind).toBe("legs");
    expect(server.state().log[DAY].exercises.find((x: any) => x.name === "Back Squat").done).toBe(2);
    undoSet(phone.store, DAY, "Back Squat");
    await phone.settle();
    await phone.open();
    expect(squats()).toHaveLength(1);
    expectHistory(server.state());
  });

  test("a removed exercise does not come back from another device", async () => {
    const server = backend(history());
    const phone = await synced(server);
    logSet(phone.store, DAY, "Back Squat", 275, 6);
    await phone.settle();
    const desktop = await synced(server);
    removeExercise(phone.store, DAY, "Plank");
    await phone.settle();
    logSet(desktop.store, DAY, "Heavy DB RDL", 75, 8);
    await desktop.settle();
    const names = server.state().log[DAY].exercises.map((x: any) => x.name);
    expect(names).not.toContain("Plank");
    expect((server.state() as Doc).lifts.map((x) => x.lift)).toEqual(expect.arrayContaining(["Back Squat", "Heavy DB RDL"]));
  });
});

describe("alongside the v52 app", () => {
  async function classic(server: Server) {
    const d = await classicDevice(server).open();
    await d.connect();
    return d;
  }

  test("both apps' logs survive, and the data shape is shared", async () => {
    const server = backend(history());
    const old = await classic(server), rebuilt = await synced(server);
    await old.logLift("Row", 155, 8);
    logSet(rebuilt.store, DAY, "Back Squat", 275, 6);
    await rebuilt.settle();
    await old.foreground();
    for (const doc of [server.state(), old.local(), rebuilt.store.db] as Doc[]) {
      expect(has(doc, "Row") && has(doc, "Back Squat")).toBe(true);
      expect(doc.log[DAY].exercises?.find((x) => x.name === "Back Squat")?.done).toBe(1);
      expectHistory(doc);
    }
    expect(old.errors).toEqual([]);
  });

  test("a delete in the rebuilt app is not undone by the old one", async () => {
    const server = backend(history());
    const old = await classic(server), rebuilt = await synced(server);
    const before = server.state().lifts.length;
    removeLift(rebuilt.store, 0);
    await rebuilt.settle();
    await old.logFood("Toast", 80);
    await old.foreground();
    expect(server.state().lifts).toHaveLength(before - 1);
    expect(old.local().lifts).toHaveLength(before - 1);
  });

  test("an upgraded phone keeps its offline edits and the newer cloud edits", async () => {
    const stale = history(1000), cloud = history(2000);
    stale.runs.push({ mi: 2, t: "22:00", d: "2026-11-04" });
    cloud.lifts.push({ lift: "Press", wt: 135, reps: 5, d: "2026-11-04" });
    const server = backend(cloud);
    const phone = device(server, new Map([[KEY, JSON.stringify(stale)], [CFGKEY, JSON.stringify({ url: API, tok: TOKEN })]]));
    await phone.open();
    expect(has(phone.store.db, "Press")).toBe(true);
    expect(server.state().runs).toHaveLength(2);
    expectHistory(server.state());
  });
});
