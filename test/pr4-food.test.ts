// PR 4: stable ids on food entries through the real store functions, and the protein-gap suggester.
import { describe, expect, test } from "vitest";
import { Sync } from "../src/data/sync";
import type { Doc, Food } from "../src/data/types";
import {
  addFoods, copyMealFromYesterday, editFood, gapCost, mealFromSlot, moveFood, proteinGap, STAPLES, stapleFood, suggestProtein, applyFoodEdit,
} from "../src/domain/food";
import { clone, doc, food, localStore } from "./pr3-helpers";

const DAY = "2026-12-28", PREV = "2026-12-27";
const PATH = "food." + DAY;

describe("new food entries get a stable id", () => {
  test("every entry addFoods logs has its own id, and an id on the input is never reused", () => {
    const store = localStore();
    addFoods(store, DAY, [stapleFood(STAPLES[0]), { ...food("Rice", "lunch"), id: "copied" } as Food], "staple");
    const [a, b] = store.db.food[DAY];
    expect(a.id).toMatch(/^f[0-9a-z]{6,}$/);
    expect(b.id).toMatch(/^f[0-9a-z]{6,}$/);
    expect(a.id).not.toBe(b.id);
    expect(b.id).not.toBe("copied");
    expect(Sync.keyOf(PATH, a)).toBe("id:" + a.id);
  });
  test("ids stay unique across many quick logs", () => {
    const store = localStore();
    for (let i = 0; i < 40; i++) addFoods(store, DAY, [food("Eggs", "breakfast")], "quick");
    expect(new Set(store.db.food[DAY].map((x) => x.id)).size).toBe(40);
  });
  test("copy yesterday gives the copies new ids (a copy is a new entry, not yesterday's)", () => {
    const store = localStore({ food: { [PREV]: [food("Oats", "breakfast", { id: "y1" }), food("Eggs", "breakfast")] } });
    expect(copyMealFromYesterday(store, DAY, "breakfast")).toBe(2);
    const ids = store.db.food[DAY].map((x) => x.id);
    expect(ids.every((id) => typeof id === "string" && id.startsWith("f"))).toBe(true);
    expect(ids).not.toContain("y1");
    expect(store.db.food[PREV][0].id).toBe("y1"); // yesterday untouched
  });
  test("a saved meal stores no ids, and logging it makes fresh entries with ids", () => {
    const list = [food("Rice", "lunch", { id: "f1" }), food("Chicken", "lunch", { id: "f2" })];
    const meal = mealFromSlot(list, "lunch", "Bowl", 5)!;
    expect(meal.items.some((x) => "id" in x)).toBe(false);
    const store = localStore();
    addFoods(store, DAY, meal.items, "meal");
    expect(store.db.food[DAY].map((x) => x.id).every((id) => id && id !== "f1" && id !== "f2")).toBe(true);
  });
  test("a protein-gap pick is logged with an id", () => {
    const store = localStore({ food: { [DAY]: [food("A", "lunch", { protein: 100, cal: 900 })] } });
    const gap = proteinGap(store.db, DAY, 800)!;
    addFoods(store, DAY, [stapleFood(gap.picks[0].staple)], "gap");
    expect(store.db.food[DAY][1]).toMatchObject({ src: "gap", name: gap.picks[0].staple.n });
    expect(store.db.food[DAY][1].id).toBeTruthy();
  });
});

describe("editing keeps the id", () => {
  test("an edit of an id-bearing entry keeps its id and key, stamps rev, and tombstones only its old legacy key (for older builds)", () => {
    const store = localStore();
    addFoods(store, DAY, [food("Chicken", "lunch", { cal: 280, protein: 52 })], "staple");
    const item = clone(store.db.food[DAY][0]);
    const r = applyFoodEdit(item, { name: "Chicken (big)", meal: "dinner", mode: "servings", servings: "2" });
    expect(r.ok).toBe(true);
    expect(editFood(store, DAY, item, (r as { ok: true; food: Food }).food)).toBe(true);
    const after = store.db.food[DAY][0];
    expect(after).toMatchObject({ id: item.id, ts: item.ts, name: "Chicken (big)", cal: 560, meal: "dinner" });
    expect(after.rev).toBeGreaterThan(item.ts!);
    const legacyKey = JSON.stringify([item.ts, item.name, item.amt, item.cal]);
    expect(Object.keys(store.db.meta.deleted)).toEqual([PATH + "|" + legacyKey + "#0"]);
    expect(store.db.meta.deleted[PATH + "|" + legacyKey + "#0"]).toBeLessThan(after.rev!);
    expect(store.db.food[DAY]).toHaveLength(1);
  });
  test("an id-bearing edit that keeps [ts, name, amt, cal] writes no tombstone at all", () => {
    const store = localStore({ food: { [DAY]: [food("Eggs", "breakfast", { id: "f1" })] } });
    const item = clone(store.db.food[DAY][0]);
    editFood(store, DAY, item, { ...item, protein: 31, meal: "lunch" });
    expect(store.db.food[DAY][0]).toMatchObject({ id: "f1", protein: 31, meal: "lunch" });
    expect(store.db.meta.deleted).toEqual({});
  });
  test("an edit can't swap in a different id", () => {
    const store = localStore({ food: { [DAY]: [food("Eggs", "breakfast", { id: "f1" })] } });
    const item = clone(store.db.food[DAY][0]);
    editFood(store, DAY, item, { ...item, cal: 300, id: "other" });
    expect(store.db.food[DAY][0].id).toBe("f1");
  });
  test("an edit that changes nothing writes nothing new (no newer rev to beat a real edit elsewhere)", () => {
    const store = localStore({ food: { [DAY]: [food("Eggs", "breakfast", { id: "f1" })] } });
    const item = clone(store.db.food[DAY][0]);
    editFood(store, DAY, item, { ...item });
    expect(store.db.food[DAY][0].rev).toBeUndefined();
  });
  test("an edit finds its entry by id even after another device changed it", () => {
    const store = localStore({ food: { [DAY]: [food("Eggs", "breakfast", { id: "f1", cal: 999 })] } });
    const drawn = food("Eggs", "breakfast", { id: "f1", cal: 200 }); // what the sheet had open
    expect(editFood(store, DAY, drawn, { ...drawn, name: "Eggs x2", cal: 400 })).toBe(true);
    expect(store.db.food[DAY]).toHaveLength(1);
    expect(store.db.food[DAY][0]).toMatchObject({ id: "f1", name: "Eggs x2", cal: 400 });
  });
  test("moving an id-bearing entry to another meal keeps the id and stamps rev", () => {
    const store = localStore({ food: { [DAY]: [food("Eggs", "breakfast", { id: "f1" })] } });
    expect(moveFood(store, DAY, clone(store.db.food[DAY][0]), "lunch")).toBe(true);
    expect(store.db.food[DAY][0]).toMatchObject({ id: "f1", meal: "lunch" });
    expect(store.db.food[DAY][0].rev).toBeGreaterThan(0);
  });
  test("moving a legacy entry stays legacy (field merge, no id), exactly as before", () => {
    const store = localStore({ food: { [DAY]: [food("Eggs", "breakfast")] } });
    moveFood(store, DAY, clone(store.db.food[DAY][0]), "lunch");
    expect(store.db.food[DAY][0].meal).toBe("lunch");
    expect("id" in store.db.food[DAY][0]).toBe(false);
    expect("rev" in store.db.food[DAY][0]).toBe(false);
  });
  test("a key-changing edit of a legacy entry tombstones the old key and adopts a derived id", () => {
    const store = localStore({ food: { [DAY]: [food("Eggs", "breakfast")] } });
    const item = clone(store.db.food[DAY][0]);
    const derived = Sync.foodId(store.db.food[DAY], 0);
    const legacyKey = Sync.keyOf(PATH, item);
    editFood(store, DAY, item, { ...item, cal: 300 });
    const after = store.db.food[DAY][0];
    expect(after.id).toBe(derived);
    expect(store.db.meta.deleted[PATH + "|" + legacyKey + "#0"]).toBeLessThan(after.rev!);
  });
  test("a legacy edit that keeps the key stays legacy", () => {
    const store = localStore({ food: { [DAY]: [food("Eggs", "breakfast")] } });
    const item = clone(store.db.food[DAY][0]);
    editFood(store, DAY, item, { ...item, protein: 25, meal: "lunch" });
    expect("id" in store.db.food[DAY][0]).toBe(false);
    expect(store.db.meta.deleted).toEqual({});
  });
});

/* two devices from one synced document */
function twoDevices(initial: Partial<Doc> | Record<string, unknown>) {
  const base = doc({ meta: { updated: 1000 }, ...initial });
  return { base, a: localStore(clone(base)), b: localStore(clone(base)) };
}
const merge = (base: Doc, mine: Doc, theirs: Doc) => Sync.reconcile(base, mine, theirs, null).doc;

describe("two devices, one entry", () => {
  test("concurrent differing edits of the same id resolve to ONE entry, the later edit, on both devices", () => {
    const { base, a, b } = twoDevices({ food: { [DAY]: [food("Chicken", "lunch", { id: "f1", cal: 280 })] } });
    const item = clone(base.food[DAY][0]);
    editFood(a, DAY, item, { ...item, name: "Chicken thighs", cal: 330 });
    b.db.meta.updated = Date.now() + 60_000; // b's clock has seen later saves, so its edit stamps later
    editFood(b, DAY, item, { ...item, amt: "2 × 6 oz", cal: 560 });
    const onA = merge(base, a.db, b.db), onB = merge(base, b.db, a.db);
    expect(onA.food[DAY]).toHaveLength(1);
    expect(onA.food[DAY]).toEqual(onB.food[DAY]);
    expect(onA.food[DAY][0]).toMatchObject({ id: "f1", amt: "2 × 6 oz", cal: 560, name: "Chicken" });
  });
  test("concurrent key-changing edits of the same LEGACY entry also resolve to one entry", () => {
    const { base, a, b } = twoDevices({ food: { [DAY]: [food("Rice", "lunch")] } });
    const item = clone(base.food[DAY][0]);
    editFood(a, DAY, item, { ...item, cal: 250 });
    b.db.meta.updated = Date.now() + 60_000;
    editFood(b, DAY, item, { ...item, name: "Brown rice", cal: 215 });
    const merged = merge(base, a.db, b.db);
    expect(merged.food[DAY]).toHaveLength(1);
    expect(merged.food[DAY][0]).toMatchObject({ name: "Brown rice", cal: 215 });
    expect(merge(base, b.db, a.db).food[DAY]).toEqual(merged.food[DAY]);
  });
  test("a legacy entry edited on one device replaces the untouched legacy copy on the other", () => {
    const { base, a, b } = twoDevices({ food: { [DAY]: [food("Rice", "lunch"), food("Eggs", "breakfast")] } });
    const item = clone(base.food[DAY][0]);
    editFood(a, DAY, item, { ...item, cal: 260 });
    addFoods(b, DAY, [food("Banana", "snack")], "quick");
    const merged = merge(base, b.db, a.db);
    expect(merged.food[DAY].map((x) => x.name + ":" + x.cal).sort()).toEqual(["Banana:200", "Eggs:200", "Rice:260"]);
  });
  test("deleting an id-bearing entry on one device removes it everywhere", () => {
    const { base, a, b } = twoDevices({ food: { [DAY]: [food("Eggs", "breakfast", { id: "f1" }), food("Toast", "breakfast", { id: "f2" })] } });
    expect(a.remove(PATH, (db) => db.food[DAY], a.db.food[DAY][0])).toBe(true);
    addFoods(b, DAY, [food("Coffee", "breakfast")], "quick");
    const merged = merge(base, b.db, a.db);
    expect(merged.food[DAY].map((x) => x.name).sort()).toEqual(["Coffee", "Toast"]);
  });
  test("mixed legacy and id-bearing entries on both devices: nothing lost, nothing doubled", () => {
    const { base, a, b } = twoDevices({ food: { [DAY]: [food("Old eggs", "breakfast"), food("Shake", "snack", { id: "f1", cal: 120 })] } });
    addFoods(a, DAY, [food("Rice", "lunch")], "quick");
    const shake = clone(b.db.food[DAY][1]);
    editFood(b, DAY, shake, { ...shake, cal: 240, amt: "2 scoops" });
    moveFood(b, DAY, clone(b.db.food[DAY][0]), "lunch");
    const merged = merge(base, a.db, b.db);
    expect(merged.food[DAY].map((x) => x.name).sort()).toEqual(["Old eggs", "Rice", "Shake"]);
    expect(merged.food[DAY].find((x) => x.name === "Shake")).toMatchObject({ id: "f1", cal: 240 });
    expect(merged.food[DAY].find((x) => x.name === "Old eggs")!.meal).toBe("lunch");
  });
});

describe("protein-gap suggester", () => {
  test("tight calories: one staple fits, the rest overshoot a lot, and there are still two picks", () => {
    const picks = suggestProtein(60, 125); // only the 120 kcal shake fits; chicken is 155 over
    expect(picks.length).toBeGreaterThanOrEqual(2);
    expect(picks[0]).toMatchObject({ fits: true });
    expect(picks[0].staple.n).toBe("Whey Protein Shake");
    expect(picks[1].fits).toBe(false);
    expect(picks[1].over).toBe(picks[1].cal - 125);
    // the filler is the lowest-calorie option that doesn't fit
    const notFitting = STAPLES.filter((s) => s.per.p / s.per.cal >= 0.12 && s.per.cal > 125).map((s) => s.per.cal);
    expect(picks[1].cal).toBe(Math.min(...notFitting));
  });
  test("fitting options always come first", () => {
    for (const calLeft of [125, 200, 300, 350, 600]) {
      const picks = suggestProtein(50, calLeft);
      const firstMiss = picks.findIndex((p) => !p.fits);
      if (firstMiss >= 0) expect(picks.slice(firstMiss).every((p) => !p.fits), String(calLeft)).toBe(true);
    }
  });
  test("whenever there is a gap there are at least two picks, at any calories left", () => {
    for (let calLeft = -500; calLeft <= 1500; calLeft += 5) {
      expect(suggestProtein(30, calLeft).length, String(calLeft)).toBeGreaterThanOrEqual(2);
      expect(suggestProtein(30, calLeft).length).toBeLessThanOrEqual(3);
    }
    expect(suggestProtein(30, 125, 1).length).toBe(2); // even when asked for fewer
  });
  test("no duplicates, and every pick is one of John's protein staples", () => {
    for (const calLeft of [-100, 0, 125, 280, 1000]) {
      const names = suggestProtein(40, calLeft).map((p) => p.staple.n);
      expect(new Set(names).size).toBe(names.length);
      for (const n of names) expect(STAPLES.map((s) => s.n)).toContain(n);
    }
  });
  test("no gap, no picks", () => {
    expect(suggestProtein(0, 125)).toEqual([]);
    expect(suggestProtein(-5, 125)).toEqual([]);
  });
  test("the card's cost label: blank when it fits, '+N kcal over' when it doesn't", () => {
    const picks = suggestProtein(60, 125);
    expect(gapCost(picks[0])).toBe("");
    expect(gapCost(picks[1])).toBe("+" + picks[1].over + " kcal over");
    expect(gapCost({ fits: false, over: 154.6 })).toBe("+155 kcal over");
  });
  test("proteinGap passes the tight-calorie picks through", () => {
    const db = doc({ food: { [DAY]: [food("Lunch", "lunch", { protein: 130, cal: 2275 })] } });
    const gap = proteinGap(db, DAY, 125)!;
    expect(gap.picks.length).toBeGreaterThanOrEqual(2);
  });
});
