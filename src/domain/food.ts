import type { Doc, Food, Health, Macros, MealSlot, PlannedRun, Targets } from "../data/types";
import type { Store } from "../data/store";
import { Sync } from "../data/sync";
import { addDays, dowOf } from "./dates";
import { chosenKind, DAY_KINDS } from "./training";

export const DEFAULT_TARGETS: { train: Targets; rest: Targets } = {
  train: { cal: 2400, p: 200, c: 240, f: 70, fib: 30 },
  rest: { cal: 2400, p: 200, c: 240, f: 70, fib: 30 },
};
export const STEP_GOAL = 10000;
export const MEALS: [MealSlot, string][] = [["breakfast", "Breakfast"], ["lunch", "Lunch"], ["dinner", "Dinner"], ["snack", "Snacks"]];

export interface Staple { n: string; note: string; u: "g" | "scoop" | "egg" | "tbsp"; g?: number; per: { cal: number; p: number; c: number; f: number; fib: number } }
/* per 100 g */
export const STAPLES: Staple[] = [
  { n: "Chicken breast", note: "raw", u: "g", per: { cal: 120, p: 22.5, c: 0, f: 2.6, fib: 0 } },
  { n: "93/7 beef", note: "raw", u: "g", per: { cal: 152, p: 18.6, c: 0, f: 8.2, fib: 0 } },
  { n: "White rice", note: "cooked", u: "g", per: { cal: 130, p: 2.7, c: 28, f: 0.3, fib: 0.4 } },
  { n: "Potato", note: "raw", u: "g", per: { cal: 77, p: 2, c: 17, f: 0.1, fib: 2.2 } },
  { n: "Corn", note: "cooked", u: "g", per: { cal: 96, p: 3.4, c: 21, f: 1.5, fib: 2.4 } },
  { n: "Black beans", note: "cooked", u: "g", per: { cal: 132, p: 8.9, c: 24, f: 0.5, fib: 8.7 } },
  { n: "Greek yogurt", note: "nonfat", u: "g", per: { cal: 59, p: 10.3, c: 3.6, f: 0.4, fib: 0 } },
  { n: "Whey isolate", note: "1 scoop=30g", u: "scoop", g: 30, per: { cal: 370, p: 83, c: 8, f: 3, fib: 0 } },
  { n: "Egg", note: "1 large=50g", u: "egg", g: 50, per: { cal: 143, p: 12.6, c: 0.7, f: 9.5, fib: 0 } },
  { n: "Avocado oil", note: "1 tbsp=14g", u: "tbsp", g: 14, per: { cal: 884, p: 0, c: 0, f: 100, fib: 0 } },
];
export const scaleMacros = (per: Staple["per"], grams: number): Macros => {
  const f = grams / 100;
  return { cal: per.cal * f, protein: per.p * f, carbs: per.c * f, fat: per.f * f, fiber: per.fib * f };
};

export function dayType(db: Doc, k: string, planned: PlannedRun | null): "train" | "rest" {
  if (db.dtype[k]) return db.dtype[k];
  const kind = chosenKind(db, k);
  if (kind) return DAY_KINDS[kind].rest ? "rest" : "train";
  if (planned) return "train";
  return dowOf(k) === 0 ? "rest" : "train";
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
  let i = list.findIndex((x) => Sync.same(x, item));
  if (i < 0) i = list.findIndex((x) => (x.ts || 0) === (item.ts || 0) && x.name === item.name && (x.amt || "") === (item.amt || "") && x.cal === item.cal);
  if (i < 0) return false;
  if (list[i].meal === meal) return true;
  store.update((db) => { db.food[k][i] = { ...db.food[k][i], meal }; });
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

export const mealForHour = (h: number): MealSlot => (h < 11 ? "breakfast" : h < 15 ? "lunch" : h < 21 ? "dinner" : "snack");
export const mealOf = (x: Food): MealSlot => x.meal || mealForHour((x.ts ? new Date(x.ts) : new Date()).getHours());

export function addFoods(store: Store, k: string, items: Omit<Food, "ts">[], src: string) {
  store.update((db) => {
    const list = (db.food[k] ||= []);
    const now = Date.now();
    items.forEach((x, i) => list.push({
      name: x.name, amt: x.amt || "", cal: +x.cal || 0, protein: +x.protein || 0, carbs: +(x.carbs ?? 0) || 0,
      fat: +(x.fat ?? 0) || 0, fiber: +(x.fiber ?? 0) || 0, meal: x.meal || mealForHour(new Date(now).getHours()), src, ts: now + i,
    }));
  });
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
