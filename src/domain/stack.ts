/* Daily Stack: four habits for a day. Creatine and electrolytes are tapped; protein and steps check
 * themselves from the Fuel log and Apple Health. */
import type { Doc, Health, StackDay } from "../data/types";
import type { Store } from "../data/store";
import { Sync } from "../data/sync";
import { foodOn, proteinFloor, totals } from "./food";

export type Habit = "creatine" | "electrolytes";
export const HABITS: { key: Habit; name: string; sub: string }[] = [
  { key: "creatine", name: "Creatine", sub: "5 g" },
  { key: "electrolytes", name: "Electrolytes", sub: "BPN" },
];
export const STEP_FLOOR = 8000;
export const STEP_CEIL = 12000;

export const stackDay = (db: Doc, k: string): StackDay => db.stack?.[k] || {};

export interface StackStatus {
  creatine: boolean;
  electrolytes: boolean;
  protein: { done: boolean; value: number; floor: number };
  /* value is null when Apple Health has no step count for the day: missing data is not complete */
  steps: { done: boolean; value: number | null; floor: number; ceil: number };
  count: number;
}
export function stackStatus(db: Doc, health: Health, k: string): StackStatus {
  const e = stackDay(db, k);
  const floor = proteinFloor(db), p = totals(foodOn(db, k)).p;
  const stepFloor = db.settings?.stepTarget || STEP_FLOOR; // a step goal he set replaces the default range's low end
  const raw = health?.[k]?.metrics?.steps;
  const steps = typeof raw === "number" && isFinite(raw) ? raw : null;
  const out = {
    creatine: e.creatine === true,
    electrolytes: e.electrolytes === true,
    protein: { done: p >= floor, value: p, floor },
    steps: { done: steps !== null && steps >= stepFloor, value: steps, floor: stepFloor, ceil: Math.max(STEP_CEIL, stepFloor) },
  };
  return { ...out, count: [out.creatine, out.electrolytes, out.protein.done, out.steps.done].filter(Boolean).length };
}

/* Flips one habit for the day. The tap time rides along, so the newest tap wins when devices merge. */
export function toggleHabit(store: Store, k: string, habit: Habit): boolean {
  let now = false;
  store.update((db) => {
    db.stack ||= {};
    const e: StackDay = (db.stack[k] ||= {});
    const at = Sync.stamp(db);
    now = !(e[habit] === true);
    e[habit] = now;
    e[(habit + "Ts") as "creatineTs" | "electrolytesTs"] = at;
    e.ts = Math.max(e.ts || 0, at);
  });
  return now;
}
