/* The three daily pillars the orbit rings show: Lift · Fuel · Move. */
import type { Store } from "../data/store";
import { dayType, foodOn, stepGoal, targetsFor, totals } from "./food";
import { planDone, planFor, runsOn, splitRun } from "./run";
import { isDayDone, kindInfo, plannedKind, setsSummary } from "./training";

export interface Pillar { key: "lift" | "fuel" | "move"; label: string; progress: number; value: string; detail: string; off?: boolean }

const clamp = (x: number) => Math.max(0, Math.min(1, x || 0));

export function liftPillar(store: Store, k: string): Pillar {
  const db = store.db, kind = plannedKind(db, k), p = planFor(db, k);
  const base = { key: "lift" as const, label: "Lift" };
  const info = kind ? kindInfo(db, kind) : null;
  if (info?.cardio) {
    const done = !!db.log[k]?.done;
    return { ...base, progress: done ? 1 : 0, value: done ? "Done" : "0/1", detail: info.name };
  }
  if (info && !info.rest) {
    const { done, total } = setsSummary(db, k);
    const complete = isDayDone(db, k);
    return { ...base, progress: complete ? 1 : total ? clamp(done / total) : 0, value: done + "/" + total, detail: info.name + " · sets" };
  }
  if (!kind && p) {
    const miles = runsOn(store.strava, k).reduce((a, r) => a + r.mi, 0);
    const done = planDone(store.strava, p);
    return { ...base, label: "Run", progress: done ? 1 : clamp(miles / p.mi), value: (Math.round(miles * 10) / 10) + "/" + p.mi, detail: "run day · miles" };
  }
  if (splitRun(db, k)) {
    const miles = runsOn(store.strava, k).reduce((a, r) => a + r.mi, 0);
    return { ...base, label: "Run", progress: miles ? 1 : 0, value: (Math.round(miles * 10) / 10) + " mi", detail: "run day" };
  }
  return { ...base, progress: 0, value: "Rest", detail: "recovery day", off: true };
}

export function fuelPillar(store: Store, k: string): Pillar {
  const db = store.db;
  const t = targetsFor(db, dayType(db, k, planFor(db, k))), eaten = totals(foodOn(db, k));
  return {
    key: "fuel", label: "Fuel",
    progress: (clamp(eaten.p / t.p) + clamp(eaten.cal / t.cal)) / 2,
    value: Math.round(eaten.p) + "g",
    detail: Math.round(eaten.cal).toLocaleString("en-US") + " / " + t.cal.toLocaleString("en-US") + " kcal",
  };
}

export function movePillar(store: Store, k: string): Pillar {
  const steps = store.health[k]?.metrics?.steps;
  if (steps == null) return { key: "move", label: "Move", progress: 0, value: "—", detail: "no step data yet", off: true };
  const goal = stepGoal(store.db);
  return { key: "move", label: "Move", progress: clamp(steps / goal), value: Math.round(steps).toLocaleString("en-US"), detail: "of " + goal.toLocaleString("en-US") + " steps" };
}

export const pillars = (store: Store, k: string): Pillar[] => [liftPillar(store, k), fuelPillar(store, k), movePillar(store, k)];
