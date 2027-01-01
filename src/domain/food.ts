import type { Doc, Food, Health, Macros, MealSlot, PlannedRun, SavedMeal, Targets } from "../data/types";
import type { Store } from "../data/store";
import { Sync } from "../data/sync";
import { addDays } from "./dates";
import { chosenKind, suggestedKind } from "./training";

export const DEFAULT_TARGETS: { train: Targets; rest: Targets } = {
  train: { cal: 2400, p: 200, c: 240, f: 70, fib: 30 },
  rest: { cal: 2400, p: 200, c: 240, f: 70, fib: 30 },
};
export const STEP_GOAL = 10000;
/* his daily step goal: the one he or the coach set, else 10,000 */
export const stepGoal = (db: Doc): number => { const n = db.settings?.stepTarget; return typeof n === "number" && n > 0 ? n : STEP_GOAL; };
export const MEALS: [MealSlot, string][] = [["breakfast", "Breakfast"], ["lunch", "Lunch"], ["dinner", "Dinner"], ["snack", "Snacks"]];

/* John's everyday staples. `per` is one serving as written in `serving`; one tap logs exactly that. */
export interface Staple { n: string; serving: string; per: { cal: number; p: number; c: number; f: number; fib: number } }
export const STAPLES: Staple[] = [
  { n: "Grilled Chicken Breast", serving: "6 oz cooked", per: { cal: 280, p: 52, c: 0, f: 6, fib: 0 } },
  { n: "Grilled Chicken Thighs", serving: "6 oz cooked", per: { cal: 330, p: 42, c: 0, f: 17, fib: 0 } },
  { n: "93/7 Lean Ground Beef", serving: "6 oz cooked", per: { cal: 280, p: 44, c: 0, f: 11, fib: 0 } },
  { n: "White Rice", serving: "1 cup cooked", per: { cal: 205, p: 4, c: 45, f: 0, fib: 1 } },
  { n: "Black / Pinto Beans", serving: "1/2 cup", per: { cal: 115, p: 8, c: 20, f: 0, fib: 7 } },
  { n: "Marketside Bagged Caesar Salad Kit", serving: "1/2 bag", per: { cal: 260, p: 6, c: 14, f: 20, fib: 2 } },
  { n: "Mission Carb Balance Tortilla", serving: "1 tortilla", per: { cal: 70, p: 5, c: 19, f: 3, fib: 15 } },
  { n: "Quaker Rice Cakes + Honey", serving: "2 cakes + 1 tbsp honey", per: { cal: 130, p: 2, c: 31, f: 0, fib: 0 } },
  { n: "Banana", serving: "1 medium", per: { cal: 105, p: 1, c: 27, f: 0, fib: 3 } },
  { n: "Whey Protein Shake", serving: "1 scoop", per: { cal: 120, p: 24, c: 3, f: 1, fib: 0 } },
  { n: "Regular Pasta", serving: "2 oz dry / 1 cup cooked", per: { cal: 200, p: 7, c: 42, f: 1, fib: 2 } },
  { n: "Low-Carb Chicken Quesadilla", serving: "6 oz chicken + 2 Mission Carb Balance tortillas + 1 oz cheese", per: { cal: 530, p: 69, c: 39, f: 19, fib: 30 } },
];
/* `servings` of a staple: macros stay proportional to the serving */
export const scaleMacros = (per: Staple["per"], servings: number): Macros =>
  ({ cal: per.cal * servings, protein: per.p * servings, carbs: per.c * servings, fat: per.f * servings, fiber: per.fib * servings });
/* a servings count as typed: positive and finite, or null */
export const servingsValue = (raw: string | number): number | null => {
  const n = typeof raw === "number" ? raw : parseFloat(String(raw).trim());
  return isFinite(n) && n > 0 ? n : null;
};
const round1 = (n: number) => Math.round(n * 10) / 10;
/* the food a staple logs: one serving by default */
export function stapleFood(s: Staple, servings = 1): Omit<Food, "ts"> {
  const m = scaleMacros(s.per, servings);
  return { name: s.n, amt: servings === 1 ? s.serving : round1(servings) + " × " + s.serving, cal: m.cal, protein: m.protein, carbs: m.carbs, fat: m.fat, fiber: m.fiber };
}

export function dayType(db: Doc, k: string, planned: PlannedRun | null): "train" | "rest" {
  if (db.dtype[k]) return db.dtype[k];
  const kind = chosenKind(db, k);
  if (kind) return kind === "rest" ? "rest" : "train";
  if (planned) return "train";
  return suggestedKind(db, k) === "rest" ? "rest" : "train"; // the split's rest day
}
export const targetsFor = (db: Doc, type: "train" | "rest"): Targets => db.settings.targets?.[type] ?? DEFAULT_TARGETS[type];

/* a typed target: a whole, non-negative number (negative, blank or junk becomes 0) */
export const targetValue = (raw: string | number) => { const n = typeof raw === "number" ? raw : parseFloat(raw); return isFinite(n) && n > 0 ? Math.round(n) : 0; };
export const cleanTargets = (t: Targets): Targets =>
  ({ cal: targetValue(t.cal), p: targetValue(t.p), c: targetValue(t.c), f: targetValue(t.f), fib: targetValue(t.fib) });

/* Moves one logged food to another meal. Found by value, not object identity: a sync may have replaced
 * the day's list since it was drawn. */
export function moveFood(store: Store, k: string, item: Food, meal: MealSlot): boolean {
  const list = store.db.food[k] || [];
  const i = findFood(list, item);
  if (i < 0) return false;
  if (list[i].meal === meal) return true;
  store.update((db) => {
    const rec: Food = { ...db.food[k][i], meal };
    if (rec.id) rec.rev = Sync.stamp(db); // an id-bearing entry merges whole: the later edit wins (meal isn't in the legacy key)
    db.food[k][i] = rec;
  });
  return true;
}

/* For async work started from a form: only the newest request may write its result. */
export function createLatest() {
  let n = 0;
  return { start: () => ++n, isCurrent: (token: number) => token === n, cancel: () => void ++n };
}

export const foodOn = (db: Doc, k: string): Food[] => db.food[k] || [];
export const totals = (list: Food[]) =>
  list.reduce((a, x) => ({ cal: a.cal + (x.cal || 0), p: a.p + (x.protein || 0), c: a.c + (x.carbs || 0), f: a.f + (x.fat || 0), fib: a.fib + (x.fiber || 0) }), { cal: 0, p: 0, c: 0, f: 0, fib: 0 });

/* John's protein floor: a stored proteinTarget wins, else 190 g. Not the 200 g macro target. */
export const PROTEIN_FLOOR = 190;
export function proteinFloor(db: Doc): number {
  for (const v of [db.settings?.proteinTarget, db.proteinTarget, db.profile?.proteinTarget]) {
    if (typeof v === "number" && isFinite(v) && v > 0) return v;
  }
  return PROTEIN_FLOOR;
}

export interface GapPick { staple: Staple; protein: number; cal: number; fits: boolean; over: number }
/* protein-forward staples only: at least 0.12 g protein per kcal (whey, chicken, beef, the quesadilla) */
const proteinStaples = () => STAPLES.filter((s) => s.per.p / s.per.cal >= 0.12);
/* A mild overshoot (a few bites) is fine when a better fit is also offered; a big one is not. */
const MILD_OVER = 150;
/* the fewest picks offered whenever there is a gap (when at least that many protein staples exist) */
const MIN_PICKS = 2;
/* Two or three one-tap staples that close the gap, mindful of the calories left.
 * Fitting options come first, densest protein first, then mild overshoots. There are always at least two
 * picks: when fewer fit, the lowest-calorie options that don't fit fill in, each labelled with its cost
 * (`over`, the kcal past what is left). When nothing fits (already over), the smallest options are offered. */
export function suggestProtein(left: number, calLeft: number, max = 3): GapPick[] {
  if (!(left > 0)) return [];
  const pick = (s: Staple): GapPick => ({ staple: s, protein: s.per.p, cal: s.per.cal, fits: s.per.cal <= calLeft, over: Math.max(0, s.per.cal - Math.max(0, calLeft)) });
  const all = proteinStaples().map(pick);
  const cheapest = (a: GapPick, b: GapPick) => a.cal - b.cal || b.protein - a.protein;
  const fitting = all.filter((x) => x.fits).sort((a, b) => b.protein / b.cal - a.protein / a.cal || a.cal - b.cal);
  const over = all.filter((x) => !x.fits).sort(cheapest);
  if (!fitting.length) return over.slice(0, Math.max(MIN_PICKS, max));
  const near = over.filter((x) => x.cal - calLeft <= MILD_OVER);
  const out = fitting.concat(near).slice(0, Math.max(MIN_PICKS, max));
  for (const x of over) if (out.length < MIN_PICKS && !out.includes(x)) out.push(x);
  return out;
}
/* what a pick that doesn't fit the calories left costs, in plain words ("" when it fits) */
export const gapCost = (x: { fits: boolean; over: number }) => (x.fits ? "" : "+" + Math.round(x.over) + " kcal over");
/* the protein-gap card's numbers for one day, or null once protein is at or above the floor */
export function proteinGap(db: Doc, k: string, calLeft: number) {
  const floor = proteinFloor(db), eaten = totals(foodOn(db, k)).p;
  const left = Math.ceil(floor - eaten);
  if (eaten >= floor || left <= 0) return null;
  return { floor, eaten, left, picks: suggestProtein(left, calLeft) };
}

export const mealForHour = (h: number): MealSlot => (h < 11 ? "breakfast" : h < 15 ? "lunch" : h < 21 ? "dinner" : "snack");
export const mealOf = (x: Food): MealSlot => x.meal || mealForHour((x.ts ? new Date(x.ts) : new Date()).getHours());

/* A new food entry's id: stable across edits, unique across devices. */
export const newFoodId = () => "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);

/* Every way of logging food comes through here (staples, quick add, AI, recents, saved meals, recipes,
 * copy yesterday, protein-gap picks, the coach), so every new entry gets its own id. An id on an input
 * (a copied or saved entry) is never reused: a copy is a new entry. */
export function addFoods(store: Store, k: string, items: Omit<Food, "ts">[], src: string) {
  store.update((db) => {
    const list = (db.food[k] ||= []);
    const now = Date.now();
    items.forEach((x, i) => list.push({
      name: x.name, amt: x.amt || "", cal: +x.cal || 0, protein: +x.protein || 0, carbs: +(x.carbs ?? 0) || 0,
      fat: +(x.fat ?? 0) || 0, fiber: +(x.fiber ?? 0) || 0, meal: x.meal || mealForHour(new Date(now).getHours()), src, ts: now + i,
      id: newFoodId(),
    }));
  });
}

/* the items logged in one meal slot */
export const mealItems = (list: Food[], slot: MealSlot): Food[] => list.filter((x) => mealOf(x) === slot);

/* Copies yesterday's items in one meal slot into the same slot on `k`. Other slots are left alone.
 * Returns how many were copied (0 when yesterday's slot was empty: nothing is written). */
export function copyMealFromYesterday(store: Store, k: string, slot: MealSlot): number {
  const src = mealItems(foodOn(store.db, addDays(k, -1)), slot);
  if (!src.length) return 0;
  addFoods(store, k, src.map(({ name, amt, cal, protein, carbs, fat, fiber }) => ({ name, amt, cal, protein, carbs, fat, fiber, meal: slot })), "copy");
  return src.length;
}

/* A saved meal from one slot's items, or null when that slot is empty or the name is blank. */
export function mealFromSlot(list: Food[], slot: MealSlot, name: string, ts: number): SavedMeal | null {
  const n = name.trim().slice(0, 40), items = mealItems(list, slot);
  if (!n || !items.length) return null;
  return { ts, name: n, items: items.map(({ name, amt, cal, protein, carbs, fat, fiber }) => ({ name, amt, cal, protein, carbs, fat, fiber })) };
}
export function saveMealFromSlot(store: Store, k: string, slot: MealSlot, name: string): SavedMeal | null {
  const meal = mealFromSlot(foodOn(store.db, k), slot, name, store.stamp());
  if (!meal) return null;
  store.update((db) => { db.meals.push(meal); });
  return meal;
}

/* ---------- editing a logged food ---------- */
export interface FoodEditInput {
  name: string; meal: MealSlot; mode: "servings" | "macros";
  servings?: string; cal?: string; protein?: string; carbs?: string; fat?: string; fiber?: string;
}
const MEAL_SLOTS: MealSlot[] = ["breakfast", "lunch", "dinner", "snack"];
/* a typed macro: blank is 0 only where allowed; negative or junk is an error */
function macroValue(raw: string | undefined, label: string, blankOk: boolean): number | string {
  const t = (raw ?? "").trim();
  if (!t) return blankOk ? 0 : label + " is required.";
  const n = Number(t);
  if (!isFinite(n)) return label + " must be a number.";
  if (n < 0) return label + " can't be negative.";
  return n;
}
/* The entry an edit makes, or the reason it can't be saved. Name required, nothing negative, servings > 0. */
export function applyFoodEdit(item: Food, input: FoodEditInput): { ok: true; food: Food } | { ok: false; error: string } {
  const name = input.name.trim();
  if (!name) return { ok: false, error: "Name is required." };
  if (!MEAL_SLOTS.includes(input.meal)) return { ok: false, error: "Pick a meal." };
  if (input.mode === "servings") {
    const raw = (input.servings ?? "").trim();
    const n = Number(raw);
    if (!raw || !isFinite(n)) return { ok: false, error: "Servings must be a number." };
    if (n <= 0) return { ok: false, error: "Servings must be more than 0." };
    const amt = n === 1 ? item.amt : (item.amt ? round1(n) + " × " + item.amt : round1(n) + " servings");
    return {
      ok: true,
      food: {
        ...item, name, meal: input.meal, amt: amt ?? "",
        cal: (item.cal || 0) * n, protein: (item.protein || 0) * n, carbs: (item.carbs || 0) * n, fat: (item.fat || 0) * n, fiber: (item.fiber || 0) * n,
      },
    };
  }
  const values: Record<string, number> = {};
  for (const [key, label, blankOk] of [["cal", "Calories", false], ["protein", "Protein", false], ["carbs", "Carbs", true], ["fat", "Fat", true], ["fiber", "Fiber", true]] as const) {
    const v = macroValue(input[key], label, blankOk);
    if (typeof v === "string") return { ok: false, error: v };
    values[key] = v;
  }
  return { ok: true, food: { ...item, name, meal: input.meal, cal: values.cal, protein: values.protein, carbs: values.carbs, fat: values.fat, fiber: values.fiber } };
}

/* finds a logged food: by id when it has one (another device may have edited it since it was drawn),
 * else by value, since a sync may have replaced the day's list */
function findFood(list: Food[], item: Food): number {
  if (item.id) return list.findIndex((x) => x.id === item.id);
  const i = list.findIndex((x) => Sync.same(x, item));
  return i >= 0 ? i : list.findIndex((x) => (x.ts || 0) === (item.ts || 0) && x.name === item.name && (x.amt || "") === (item.amt || "") && x.cal === item.cal);
}
/* Saves an edited entry in place, keeping its timestamp and id.
 * An entry with an id keeps its sync key through any edit; the edit stamps rev, so where two devices
 * edited it differently the later edit wins and it stays one entry. When the edit changes its
 * [ts, name, amt, cal], that key also gets a tombstone, for a device still on an older build that keys by it.
 * A legacy entry (no id) is keyed by [ts, name, amt, cal]. When an edit changes that, the entry takes an id
 * derived from its old key (two devices editing it derive the same one), the old key gets a tombstone and
 * the entry a later rev: other devices drop the old copy instead of keeping both. An edit that leaves the
 * key alone keeps the entry legacy, merged field by field as before. */
export function editFood(store: Store, k: string, item: Food, next: Food): boolean {
  const path = "food." + k;
  const list = store.db.food[k] || [];
  const i = findFood(list, item);
  if (i < 0) return false;
  store.update((db) => {
    const day = db.food[k];
    const old = day[i];
    const rec: Food = { ...old, ...next, ts: old.ts };
    if (old.ts === undefined) delete rec.ts;
    if (old.id) rec.id = old.id;
    else delete rec.id;
    if (Sync.same(old, rec)) return; // nothing changed: no newer rev to beat a real edit elsewhere
    if (rec.id) {
      const retired = Sync.retireLegacyKey(db, path, day, i, rec); // an older build on another device drops its version
      rec.rev = Sync.stamp(db) + (retired ? 1 : 0);
    } else if (Sync.keyOf(path, old) !== Sync.keyOf(path, rec)) {
      rec.id = Sync.foodId(day, i);
      Sync.forget(db, path, day, i);
      rec.rev = Sync.stamp(db) + 1;
    }
    day[i] = rec;
  });
  return true;
}

export function foodStreak(db: Doc, today: string) {
  let d = today, n = 0;
  if (!foodOn(db, d).length) d = addDays(d, -1); // today may not be logged yet
  while (foodOn(db, d).length) { n++; d = addDays(d, -1); }
  return n;
}

/* distinct items from recent days, newest first */
export function recentFoods(db: Doc, exclude: string): Food[] {
  const days = Object.keys(db.food).filter((d) => d !== exclude && db.food[d]?.length).sort().reverse();
  const seen = new Set<string>(), out: Food[] = [];
  for (const d of days) {
    for (let j = db.food[d].length - 1; j >= 0 && out.length < 8; j--) {
      const it = db.food[d][j], key = (it.name || "") + "|" + (it.amt || "");
      if (!seen.has(key)) { seen.add(key); out.push(it); }
    }
    if (out.length >= 8) break;
  }
  return out;
}

export const burnedOn = (health: Health, k: string) => Math.round(health[k]?.kcalToday || 0);
