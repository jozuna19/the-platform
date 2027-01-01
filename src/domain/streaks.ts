/* Which days he lifted and which days he ran, and how many of them in a row. Day keys are America/New_York dates, as
 * everywhere in the app. */
import type { Doc, Health, Strava } from "../data/types";
import { addDays, gapDays } from "./dates";
import { isRunAct } from "./run";

/* A day counts as lifted once a working set is logged on it: a set that isn't a warm-up, or, in older logs, a
 * checked-off set with no weight behind it. A day with only warm-ups doesn't count, and neither does tapping Finish. */
export function liftDaysDone(db: Doc): Set<string> {
  const out = new Set<string>();
  for (const x of db.lifts) if (!x.warm && x.reps > 0) out.add(x.d);
  for (const [d, e] of Object.entries(db.log)) {
    if (e.exercises?.some((x) => x.done > 0) || Object.values(e.sets || {}).some((n) => n > 0)) out.add(d);
  }
  return out;
}
/* A day counts as run with a run logged by hand, or synced from Strava or Apple Health. */
export function runDaysDone(db: Doc, strava: Strava, health: Health): Set<string> {
  const out = new Set<string>(strava.acts.filter(isRunAct).map((a) => a.date));
  for (const x of db.runs) if (x.mi > 0) out.add(x.d);
  for (const [d, h] of Object.entries(health)) if (h.workouts?.some((w) => (w.mi || 0) > 0 && /run|jog/i.test(w.type || ""))) out.add(d);
  return out;
}

export interface Streak { current: number; best: number }
/* Days in a row up to today. Today not being done yet doesn't end the current one; days after today never count. */
export function streakOf(days: Set<string>, today: string): Streak {
  let best = 0, n = 0, prev = "";
  for (const d of [...days].filter((x) => x <= today).sort()) {
    n = prev && gapDays(prev, d) === 1 ? n + 1 : 1;
    best = Math.max(best, n);
    prev = d;
  }
  return { current: prev && prev >= addDays(today, -1) ? n : 0, best };
}

export interface TrainingDays { lifts: Set<string>; runs: Set<string>; lift: Streak; run: Streak; either: Streak }
export function trainingDays(db: Doc, strava: Strava, health: Health, today: string): TrainingDays {
  const lifts = liftDaysDone(db), runs = runDaysDone(db, strava, health);
  return { lifts, runs, lift: streakOf(lifts, today), run: streakOf(runs, today), either: streakOf(new Set([...lifts, ...runs]), today) };
}
