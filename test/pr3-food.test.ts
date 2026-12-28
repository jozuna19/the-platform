// PR 3: John's real staples, meal-slot Copy yesterday / Save as meal, editing a logged food, and the protein gap.
import { describe, expect, test } from "vitest";
import { Sync } from "../src/data/sync";
import {
  applyFoodEdit, copyMealFromYesterday, DEFAULT_TARGETS, editFood, mealFromSlot, mealItems, PROTEIN_FLOOR, proteinFloor, proteinGap,
  saveMealFromSlot, scaleMacros, servingsValue, STAPLES, stapleFood, suggestProtein, totals, type FoodEditInput,
} from "../src/domain/food";
import { clone, doc, food, localStore } from "./pr3-helpers";

const DAY = "2026-12-28", YESTERDAY = "2026-12-27";

describe("staples library", () => {
  const REJECTED = [/greek yogurt/i, /yogurt/i, /bagel/i, /string cheese/i, /popcorn/i, /protein pasta/i, /bolthouse/i];
  test("has none of the rejected foods", () => {
    for (const s of STAPLES) for (const re of REJECTED) expect(s.n + " " + s.serving, s.n).not.toMatch(re);
  });

  const EXPECTED: [string, string, number, number, number, number][] = [
    ["Grilled Chicken Breast", "6 oz cooked", 280, 52, 0, 6],
    ["Grilled Chicken Thighs", "6 oz cooked", 330, 42, 0, 17],
    ["93/7 Lean Ground Beef", "6 oz cooked", 280, 44, 0, 11],
    ["White Rice", "1 cup cooked", 205, 4, 45, 0],
    ["Black / Pinto Beans", "1/2 cup", 115, 8, 20, 0],
    ["Marketside Bagged Caesar Salad Kit", "1/2 bag", 260, 6, 14, 20],
    ["Mission Carb Balance Tortilla", "1 tortilla", 70, 5, 19, 3],
    ["Quaker Rice Cakes + Honey", "2 cakes + 1 tbsp honey", 130, 2, 31, 0],
    ["Banana", "1 medium", 105, 1, 27, 0],
    ["Whey Protein Shake", "1 scoop", 120, 24, 3, 1],
    ["Regular Pasta", "2 oz dry / 1 cup cooked", 200, 7, 42, 1],
    ["Low-Carb Chicken Quesadilla", "6 oz chicken + 2 Mission Carb Balance tortillas + 1 oz cheese", 530, 69, 39, 19],
  ];
  test("is exactly John's 12 everyday staples", () => {
    expect(STAPLES.map((s) => s.n)).toEqual(EXPECTED.map((x) => x[0]));
  });
  test.each(EXPECTED)("%s: %s is %i kcal, %i P, %i C, %i F", (name, serving, cal, p, c, f) => {
    const s = STAPLES.find((x) => x.n === name)!;
    expect(s.serving).toBe(serving);
    expect([s.per.cal, s.per.p, s.per.c, s.per.f]).toEqual([cal, p, c, f]);
    expect(s.per.fib).toBeGreaterThanOrEqual(0);
  });
  test("one tap logs exactly one serving with those macros", () => {
    const s = STAPLES.find((x) => x.n === "Grilled Chicken Breast")!;
    expect(stapleFood(s)).toEqual({ name: "Grilled Chicken Breast", amt: "6 oz cooked", cal: 280, protein: 52, carbs: 0, fat: 6, fiber: 0 });
  });
  test("servings scale every macro proportionally", () => {
    const s = STAPLES.find((x) => x.n === "White Rice")!;
    expect(scaleMacros(s.per, 1.5)).toEqual({ cal: 307.5, protein: 6, carbs: 67.5, fat: 0, fiber: 1.5 });
    const two = stapleFood(STAPLES.find((x) => x.n === "Whey Protein Shake")!, 2);
    expect(two).toMatchObject({ amt: "2 × 1 scoop", cal: 240, protein: 48, carbs: 6, fat: 2 });
  });
  test("a servings count must be positive and finite", () => {
    expect(servingsValue("1")).toBe(1);
    expect(servingsValue(" 0.5 ")).toBe(0.5);
    for (const bad of ["0", "-1", "", "abc", "Infinity"]) expect(servingsValue(bad), bad).toBeNull();
  });
  test("a staple logged from the store lands on the day with its serving macros", async () => {
    const store = localStore();
    const { addFoods } = await import("../src/domain/food");
    addFoods(store, DAY, [stapleFood(STAPLES.find((x) => x.n === "93/7 Lean Ground Beef")!)], "staple");
    expect(store.db.food[DAY]).toHaveLength(1);
    expect(store.db.food[DAY][0]).toMatchObject({ name: "93/7 Lean Ground Beef", amt: "6 oz cooked", cal: 280, protein: 44, fat: 11 });
  });
});

describe("Copy yesterday copies one meal slot", () => {
  const seeded = () => localStore({
    food: {
      [YESTERDAY]: [food("Eggs", "breakfast"), food("Chicken bowl", "lunch", { ts: 1 }), food("Rice", "lunch", { ts: 2, cal: 205 }), food("Steak", "dinner")],
      [DAY]: [food("Coffee", "breakfast", { ts: 9 })],
    },
  });
  test("yesterday's Lunch goes into today's Lunch, and Breakfast is not copied", () => {
    const store = seeded();
    expect(copyMealFromYesterday(store, DAY, "lunch")).toBe(2);
    const today = store.db.food[DAY];
    expect(today.map((x) => x.name)).toEqual(["Coffee", "Chicken bowl", "Rice"]);
    expect(mealItems(today, "lunch").map((x) => x.name)).toEqual(["Chicken bowl", "Rice"]);
    expect(mealItems(today, "breakfast").map((x) => x.name)).toEqual(["Coffee"]);
    expect(mealItems(today, "dinner")).toEqual([]);
  });
  test("the copies keep their slot, whatever the clock says", () => {
    const store = seeded();
    copyMealFromYesterday(store, DAY, "dinner");
    const steak = store.db.food[DAY].find((x) => x.name === "Steak")!;
    expect(steak.meal).toBe("dinner");
  });
  test("an empty slot today can still pull yesterday's", () => {
    const store = seeded();
    expect(mealItems(store.db.food[DAY], "lunch")).toEqual([]);
    expect(copyMealFromYesterday(store, DAY, "lunch")).toBe(2);
  });
  test("nothing in yesterday's slot copies nothing, and leaves every other slot alone", () => {
    const store = seeded();
    const before = clone(store.db.food);
    const updated = store.db.meta.updated;
    expect(copyMealFromYesterday(store, DAY, "snack")).toBe(0);
    expect(store.db.food).toEqual(before);
    expect(store.db.meta.updated).toBe(updated); // no save at all
  });
  test("copies get fresh timestamps, so they are new records, not the old ones", () => {
    const store = seeded();
    copyMealFromYesterday(store, DAY, "lunch");
    const copied = mealItems(store.db.food[DAY], "lunch");
    expect(new Set(copied.map((x) => x.ts)).size).toBe(2);
    expect(copied.every((x) => (x.ts || 0) > 1000)).toBe(true);
    expect(copied.every((x) => x.src === "copy")).toBe(true);
  });
});

describe("Save as meal saves one meal slot", () => {
  const list = [food("Eggs", "breakfast"), food("Chicken bowl", "lunch"), food("Rice", "lunch", { cal: 205 }), food("Steak", "dinner")];
  test("only the chosen slot's items", () => {
    const meal = mealFromSlot(list, "lunch", "Lunch bowl", 5)!;
    expect(meal.name).toBe("Lunch bowl");
    expect(meal.items.map((x) => x.name)).toEqual(["Chicken bowl", "Rice"]);
    expect(meal.items[0]).not.toHaveProperty("meal"); // a saved meal can be logged into any slot
  });
  test("an empty slot saves nothing", () => {
    expect(mealFromSlot(list, "snack", "Snacks", 5)).toBeNull();
  });
  test("a blank name saves nothing", () => {
    expect(mealFromSlot(list, "lunch", "   ", 5)).toBeNull();
  });
  test("through the store: one meal with the slot's items, never the rest of the day", () => {
    const store = localStore({ food: { [DAY]: list } });
    expect(saveMealFromSlot(store, DAY, "breakfast", "Breakfast")!.items.map((x) => x.name)).toEqual(["Eggs"]);
    expect(store.db.meals).toHaveLength(1);
    expect(saveMealFromSlot(store, DAY, "snack", "Snacks")).toBeNull();
    expect(store.db.meals).toHaveLength(1);
  });
});

describe("editing a logged food", () => {
  const item = food("Chicken", "lunch", { amt: "6 oz", cal: 280, protein: 52, carbs: 0, fat: 6, fiber: 0, ts: 1_700_000_000_123 });
  const input = (extra: Partial<FoodEditInput>): FoodEditInput =>
    ({ name: "Chicken", meal: "lunch", mode: "macros", cal: "280", protein: "52", carbs: "0", fat: "6", fiber: "0", ...extra });

  test("direct macros replace the numbers", () => {
    const r = applyFoodEdit(item, input({ name: " Chicken thighs ", cal: "330", protein: "42", fat: "17", meal: "dinner" }));
    expect(r.ok && r.food).toMatchObject({ name: "Chicken thighs", meal: "dinner", cal: 330, protein: 42, fat: 17, ts: item.ts });
  });
  test("a servings multiplier scales every macro", () => {
    const r = applyFoodEdit(item, { name: "Chicken", meal: "lunch", mode: "servings", servings: "1.5" });
    expect(r.ok && r.food).toMatchObject({ cal: 420, protein: 78, fat: 9, amt: "1.5 × 6 oz" });
  });
  test.each([
    ["negative calories", input({ cal: "-5" }), /negative/],
    ["negative protein", input({ protein: "-1" }), /negative/],
    ["negative carbs", input({ carbs: "-0.5" }), /negative/],
    ["negative fat", input({ fat: "-2" }), /negative/],
    ["negative fiber", input({ fiber: "-3" }), /negative/],
    ["a blank name", input({ name: "  " }), /Name is required/],
    ["junk calories", input({ cal: "lots" }), /number/],
    ["blank calories", input({ cal: "" }), /required/],
    ["zero servings", { name: "Chicken", meal: "lunch", mode: "servings", servings: "0" } as FoodEditInput, /more than 0/],
    ["negative servings", { name: "Chicken", meal: "lunch", mode: "servings", servings: "-2" } as FoodEditInput, /more than 0/],
    ["blank servings", { name: "Chicken", meal: "lunch", mode: "servings", servings: "" } as FoodEditInput, /number/],
    ["an unknown meal", input({ meal: "brunch" as never }), /meal/],
  ])("rejects %s", (_label, edit, message) => {
    const r = applyFoodEdit(item, edit);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(message);
  });
  test("a rejected edit writes nothing", () => {
    const store = localStore({ food: { [DAY]: [item] } });
    const before = clone(store.db);
    const r = applyFoodEdit(item, input({ cal: "-100" }));
    if (r.ok) editFood(store, DAY, item, r.food);
    expect(store.db).toEqual(before);
  });

  test("saves in place, keeping the entry's position and timestamp", () => {
    const other = food("Rice", "lunch", { ts: 5 });
    const store = localStore({ food: { [DAY]: [item, other] } });
    const r = applyFoodEdit(item, input({ protein: "50", meal: "dinner" }));
    expect(r.ok && editFood(store, DAY, item, r.food)).toBe(true);
    expect(store.db.food[DAY]).toHaveLength(2);
    expect(store.db.food[DAY][0]).toMatchObject({ name: "Chicken", protein: 50, meal: "dinner", ts: item.ts });
    expect(store.db.food[DAY][1]).toEqual(other);
  });
  test("an edit to a field outside the sync key needs no tombstone", () => {
    const store = localStore({ food: { [DAY]: [item] } });
    const r = applyFoodEdit(item, input({ protein: "50" }));
    if (r.ok) editFood(store, DAY, item, r.food);
    expect(Object.keys(store.db.meta.deleted)).toEqual([]);
    expect(store.db.food[DAY][0].rev).toBeUndefined();
  });
  test("an item that changed elsewhere is reported, not guessed at", () => {
    const store = localStore({ food: { [DAY]: [item] } });
    expect(editFood(store, DAY, { ...item, name: "Gone", ts: 1 }, item)).toBe(false);
  });

  /* two devices that both hold the original entry; the phone edits it, the laptop doesn't */
  test("after a sync the old record does not come back as a duplicate", () => {
    const base = doc({ meta: { updated: 1000 }, food: { [DAY]: [item] } });
    const phone = localStore(base);
    const r = applyFoodEdit(item, input({ name: "Chicken thighs", cal: "330", protein: "42", fat: "17" }));
    expect(r.ok && editFood(phone, DAY, item, r.food)).toBe(true);
    const laptop = clone(base);
    laptop.meta.updated = 1500;
    for (const [mine, theirs] of [[phone.db, laptop], [laptop, phone.db]] as const) {
      const merged = Sync.reconcile(base, clone(mine), clone(theirs), null).doc;
      expect(merged.food[DAY].map((x) => x.name)).toEqual(["Chicken thighs"]);
      expect(merged.food[DAY][0]).toMatchObject({ cal: 330, protein: 42, ts: item.ts });
    }
    // even a device that never saw the base (a fresh merge with no shared history marker) drops the old copy
    const fresh = Sync.reconcile(null, clone(laptop), clone(phone.db), null).doc;
    expect(fresh.food[DAY].map((x) => x.name)).toEqual(["Chicken thighs"]);
  });
  test("editing back to the original values survives the earlier tombstone", () => {
    const store = localStore({ food: { [DAY]: [item] } });
    const a = applyFoodEdit(item, input({ cal: "300" }));
    if (a.ok) editFood(store, DAY, item, a.food);
    const edited = store.db.food[DAY][0];
    const b = applyFoodEdit(edited, input({ cal: "280" }));
    if (b.ok) editFood(store, DAY, edited, b.food);
    const merged = Sync.reconcile(null, clone(store.db), doc({ meta: { updated: 1 }, food: { [DAY]: [item] } }), null).doc;
    expect(merged.food[DAY]).toHaveLength(1);
    expect(merged.food[DAY][0].cal).toBe(280);
  });
});

describe("Close the protein gap", () => {
  test("the floor is 190 g, not the 200 g macro target", () => {
    expect(PROTEIN_FLOOR).toBe(190);
    expect(DEFAULT_TARGETS.train.p).toBe(200);
    expect(proteinFloor(doc())).toBe(190);
  });
  test("a stored, finite proteinTarget wins", () => {
    expect(proteinFloor(doc({ settings: { proteinTarget: 180 } }))).toBe(180);
    expect(proteinFloor(doc({ proteinTarget: 210 }))).toBe(210);
    expect(proteinFloor(doc({ profile: { proteinTarget: 175 } }))).toBe(175);
    for (const bad of [NaN, -5, 0, "200", null]) expect(proteinFloor(doc({ settings: { proteinTarget: bad as never } })), String(bad)).toBe(190);
  });
  test("shows the exact grams left", () => {
    const db = doc({ food: { [DAY]: [food("Chicken", "lunch", { protein: 142, cal: 900 })] } });
    expect(proteinGap(db, DAY, 1500)).toMatchObject({ floor: 190, left: 48 });
  });
  test("hides once protein is at or above the floor", () => {
    expect(proteinGap(doc({ food: { [DAY]: [food("A", "lunch", { protein: 190 })] } }), DAY, 500)).toBeNull();
    expect(proteinGap(doc({ food: { [DAY]: [food("A", "lunch", { protein: 230 })] } }), DAY, 500)).toBeNull();
    expect(proteinGap(doc({ settings: { proteinTarget: 150 }, food: { [DAY]: [food("A", "lunch", { protein: 160 })] } }), DAY, 500)).toBeNull();
  });
  test("suggests 2–3 of John's real staples only", () => {
    const picks = suggestProtein(48, 1000);
    expect(picks.length).toBeGreaterThanOrEqual(2);
    expect(picks.length).toBeLessThanOrEqual(3);
    for (const p of picks) expect(STAPLES).toContain(p.staple);
    expect(picks.map((p) => p.staple.n)).toEqual(["Whey Protein Shake", "Grilled Chicken Breast", "93/7 Lean Ground Beef"]);
    expect(picks.map((p) => p.protein)).toEqual([24, 52, 44]);
  });
  test("prefers what fits the calories left, never a big overshoot when something smaller fits", () => {
    const picks = suggestProtein(60, 200); // only the shake fits
    expect(picks[0].staple.n).toBe("Whey Protein Shake");
    expect(picks[0].fits).toBe(true);
    expect(picks.map((p) => p.staple.n)).not.toContain("Low-Carb Chicken Quesadilla");
    expect(picks.every((p) => p.fits || p.cal - 200 <= 150)).toBe(true);
  });
  test("with calories already over, offers the smallest protein options and labels the cost", () => {
    const picks = suggestProtein(40, -150);
    expect(picks.map((p) => p.staple.n)).toEqual(["Whey Protein Shake", "Grilled Chicken Breast", "93/7 Lean Ground Beef"]);
    expect(picks.every((p) => !p.fits)).toBe(true);
    expect(picks[0].over).toBe(120);
  });
  test("no gap, no suggestions", () => {
    expect(suggestProtein(0, 500)).toEqual([]);
  });
  test("tapping a suggestion logs that staple's default serving on the viewed day", async () => {
    const { addFoods } = await import("../src/domain/food");
    const store = localStore({ food: { [DAY]: [food("A", "lunch", { protein: 150, cal: 1000 })] } });
    const gap = proteinGap(store.db, DAY, 1400)!;
    addFoods(store, DAY, [stapleFood(gap.picks[0].staple)], "gap");
    expect(totals(store.db.food[DAY]).p).toBe(174);
    expect(proteinGap(store.db, DAY, 1280)!.left).toBe(16);
    addFoods(store, DAY, [stapleFood(gap.picks[1].staple)], "gap");
    expect(proteinGap(store.db, DAY, 1000)).toBeNull();
  });
});
