// PR 3: the Daily Stack: state, the 4/4 count, and how the manual toggles sync and import.
import { describe, expect, test } from "vitest";
import { Sync } from "../src/data/sync";
import type { Doc, Health } from "../src/data/types";
import { stackStatus, STEP_FLOOR, toggleHabit } from "../src/domain/stack";
import { clone, doc, food, localStore } from "./pr3-helpers";

const DAY = "2026-12-28", NEXT = "2026-12-29";
const health = (steps?: number): Health => (steps === undefined ? {} : { [DAY]: { metrics: { steps } } });

describe("Daily Stack state", () => {
  test("starts at 0/4", () => {
    const s = stackStatus(doc(), {}, DAY);
    expect(s).toMatchObject({ creatine: false, electrolytes: false, count: 0 });
    expect(s.protein).toEqual({ done: false, value: 0, floor: 190 });
    expect(s.steps.value).toBeNull();
  });
  test("creatine and electrolytes are one-tap toggles stored by date", () => {
    const store = localStore();
    expect(toggleHabit(store, DAY, "creatine")).toBe(true);
    expect(store.db.stack[DAY]).toMatchObject({ creatine: true });
    expect(store.db.stack[DAY].creatineTs).toBeGreaterThan(0);
    expect(stackStatus(store.db, {}, DAY).count).toBe(1);
    expect(stackStatus(store.db, {}, NEXT).count).toBe(0); // per day
    expect(toggleHabit(store, DAY, "creatine")).toBe(false);
    expect(store.db.stack[DAY].creatine).toBe(false); // an uncheck is stored, not deleted
    toggleHabit(store, DAY, "electrolytes");
    expect(stackStatus(store.db, {}, DAY)).toMatchObject({ creatine: false, electrolytes: true, count: 1 });
  });
  test("each tap is stamped later than the last", () => {
    const store = localStore();
    toggleHabit(store, DAY, "creatine");
    const first = store.db.stack[DAY].creatineTs!;
    toggleHabit(store, DAY, "creatine");
    expect(store.db.stack[DAY].creatineTs!).toBeGreaterThan(first);
  });
  test("protein checks itself at 190 g (or a stored proteinTarget) from the Fuel log", () => {
    expect(stackStatus(doc({ food: { [DAY]: [food("A", "lunch", { protein: 189 })] } }), {}, DAY).protein.done).toBe(false);
    expect(stackStatus(doc({ food: { [DAY]: [food("A", "lunch", { protein: 120 }), food("B", "dinner", { protein: 70 })] } }), {}, DAY).protein.done).toBe(true);
    expect(stackStatus(doc({ settings: { proteinTarget: 220 }, food: { [DAY]: [food("A", "lunch", { protein: 200 })] } }), {}, DAY).protein).toMatchObject({ done: false, floor: 220 });
  });
  test("steps check themselves at 8,000 from Apple Health; missing data is not complete", () => {
    expect(STEP_FLOOR).toBe(8000);
    expect(stackStatus(doc(), health(), DAY).steps.done).toBe(false);
    expect(stackStatus(doc(), health(7999), DAY).steps).toMatchObject({ done: false, value: 7999 });
    expect(stackStatus(doc(), health(8000), DAY).steps.done).toBe(true);
    expect(stackStatus(doc(), health(15000), DAY).steps.done).toBe(true);
    expect(stackStatus(doc(), { [DAY]: { metrics: {} } }, DAY).steps.done).toBe(false);
    expect(stackStatus(doc(), { [DAY]: { metrics: { steps: NaN } } }, DAY).steps.value).toBeNull();
  });
  test("all four make 4/4", () => {
    const db = doc({ stack: { [DAY]: { creatine: true, electrolytes: true } }, food: { [DAY]: [food("A", "lunch", { protein: 200 })] } });
    expect(stackStatus(db, health(9000), DAY).count).toBe(4);
  });
});

describe("Daily Stack sync", () => {
  const base = () => doc({ meta: { updated: 1000 }, weights: [{ d: DAY, v: 230 }], stack: { [DAY]: { creatine: false, electrolytes: false, ts: 900 } } });
  const at = (d: Doc, updated: number) => { d.meta.updated = updated; return d; };
  const both = (mine: Doc, theirs: Doc, known: Doc | null = base()) => [
    Sync.reconcile(known, clone(mine), clone(theirs), null).doc,
    Sync.reconcile(known, clone(theirs), clone(mine), null).doc,
  ];

  test("two devices checking different habits on the same date keep both", () => {
    const phone = at(base(), 2000), laptop = at(base(), 3000);
    phone.stack[DAY] = { ...phone.stack[DAY], creatine: true, creatineTs: 1900, ts: 1900 };
    laptop.stack[DAY] = { ...laptop.stack[DAY], electrolytes: true, electrolytesTs: 2900, ts: 2900 };
    for (const merged of both(phone, laptop)) expect(merged.stack[DAY]).toMatchObject({ creatine: true, electrolytes: true, ts: 2900 });
    for (const merged of both(phone, laptop, null)) expect(merged.stack[DAY]).toMatchObject({ creatine: true, electrolytes: true });
  });
  test("different dates merge side by side", () => {
    const phone = at(base(), 2000), laptop = at(base(), 3000);
    phone.stack[NEXT] = { creatine: true, creatineTs: 1950 };
    laptop.stack["2026-12-30"] = { electrolytes: true, electrolytesTs: 2950 };
    for (const merged of both(phone, laptop)) {
      expect(merged.stack[NEXT].creatine).toBe(true);
      expect(merged.stack["2026-12-30"].electrolytes).toBe(true);
      expect(merged.stack[DAY]).toBeTruthy();
    }
  });
  test("an uncheck syncs: a newer false beats an older true", () => {
    const checked = at(base(), 2000);
    checked.stack[DAY] = { creatine: true, creatineTs: 1500, electrolytes: false, ts: 1500 };
    const unchecked = at(clone(checked), 3000);
    unchecked.stack[DAY] = { ...unchecked.stack[DAY], creatine: false, creatineTs: 2500, ts: 2500 };
    for (const known of [checked, null]) {
      for (const merged of both(checked, unchecked, known)) expect(merged.stack[DAY].creatine).toBe(false);
    }
  });
  test("an older true never resurrects over a newer false, even from the device that saved last", () => {
    const stale = at(base(), 9000); // saved last, but its creatine tap is older
    stale.stack[DAY] = { creatine: true, creatineTs: 1200, ts: 1200 };
    const fresh = at(base(), 5000);
    fresh.stack[DAY] = { creatine: false, creatineTs: 4000, ts: 4000 };
    for (const merged of both(stale, fresh, null)) expect(merged.stack[DAY].creatine).toBe(false);
  });
  test("through the store: toggles on two stores merge per habit and uncheck wins", () => {
    const seed = base();
    const phone = localStore(seed), laptop = localStore(seed);
    toggleHabit(phone, DAY, "creatine");
    toggleHabit(laptop, DAY, "electrolytes");
    const merged = Sync.reconcile(seed, clone(phone.db), clone(laptop.db), null).doc;
    expect(merged.stack[DAY]).toMatchObject({ creatine: true, electrolytes: true });
    const again = localStore(merged);
    toggleHabit(again, DAY, "creatine"); // uncheck on one device
    const back = Sync.reconcile(merged, clone(again.db), clone(merged), null).doc;
    expect(back.stack[DAY]).toMatchObject({ creatine: false, electrolytes: true });
  });
  test("a stack change alone makes the device push", () => {
    const seed = base();
    const phone = localStore(seed);
    toggleHabit(phone, DAY, "creatine");
    expect(Sync.reconcile(seed, clone(phone.db), clone(seed), null).push).toBe(true);
  });
});

describe("Daily Stack compatibility", () => {
  test("normalize accepts documents with no stack field", () => {
    const d = Sync.normalize({ meta: { updated: 5 }, weights: [{ d: DAY, v: 230 }] });
    expect(d.stack).toEqual({});
    expect(Sync.normalize({}).stack).toEqual({});
  });
  test("normalize drops unreadable stack entries and fields without crashing", () => {
    const d = Sync.normalize({ stack: { [DAY]: { creatine: "yes", electrolytes: true, creatineTs: "12", electrolytesTs: "x", ts: null }, [NEXT]: "on", "2026-12-30": null } });
    expect(d.stack).toEqual({ [DAY]: { electrolytes: true, creatineTs: 12 } });
    expect(Sync.normalize({ stack: "nope" }).stack).toEqual({});
  });
  test("an older document without stack merges with a newer one that has it", () => {
    const old = Sync.normalize({ meta: { updated: 2000 }, weights: [{ d: DAY, v: 230 }] }) as unknown as Record<string, unknown>;
    delete old.stack; // as an older build stored it
    const newer = doc({ meta: { updated: 3000 }, weights: [{ d: DAY, v: 230 }], stack: { [DAY]: { creatine: true, creatineTs: 2900 } } });
    for (const merged of [Sync.reconcile(null, clone(old) as never, clone(newer), null).doc, Sync.reconcile(null, clone(newer), clone(old), null).doc]) {
      expect(merged.stack[DAY].creatine).toBe(true);
    }
  });
  const OLD_BACKUP = {
    log: {}, weights: [{ d: "2026-11-01", v: 240 }], waist: [], lifts: [{ lift: "Bench", wt: 185, reps: 5, d: "2026-11-02" }], runs: [], food: {}, dtype: {},
    meta: { updated: 1_700_000_000_000 }, settings: { eatBack: false }, meals: [], chat: [], memory: [], recipes: [],
  };
  test("isBackup accepts older backups with no stack field", () => {
    expect(Sync.isBackup(clone(OLD_BACKUP))).toBe(true);
    expect(Sync.isBackup({ weights: [{ d: DAY, v: 231 }] })).toBe(true);
  });
  test("isBackup still rejects a stack of the wrong shape, and junk", () => {
    expect(Sync.isBackup({ ...clone(OLD_BACKUP), stack: [] })).toBe(false);
    expect(Sync.isBackup({ ...clone(OLD_BACKUP), stack: "x" })).toBe(false);
    expect(Sync.isBackup({ stack: {} })).toBe(false); // nothing worth restoring
    expect(Sync.isBackup(null)).toBe(false);
  });
  test("importing an older backup keeps today's stack checks", () => {
    const store = localStore({ meta: { updated: 5000 } });
    toggleHabit(store, DAY, "creatine");
    expect(store.importBackup(JSON.stringify(OLD_BACKUP))).toBe(true);
    expect(store.db.stack[DAY].creatine).toBe(true);
    expect(store.db.lifts).toHaveLength(1);
  });
  test("importing a backup with stack data adds its days and keeps the newer tap per habit", () => {
    const store = localStore({ meta: { updated: 5000 } });
    toggleHabit(store, DAY, "creatine"); // now
    const file = { ...clone(OLD_BACKUP), stack: { [DAY]: { creatine: false, creatineTs: 10, electrolytes: true, electrolytesTs: 10 }, [NEXT]: { creatine: true, creatineTs: 10 } } };
    expect(store.importBackup(JSON.stringify(file))).toBe(true);
    expect(store.db.stack[DAY]).toMatchObject({ creatine: true, electrolytes: true });
    expect(store.db.stack[NEXT].creatine).toBe(true);
  });
});
