/* How an exercise moves over time, one point per day he lifted it: estimated 1RM and best set. Warm-ups are left out. */
import type { Doc, Lift } from "../data/types";
import { gapDays } from "./dates";
import { allItems, liftKey, parseScheme, workingLifts } from "./training";

/* Epley: weight * (1 + reps / 30) */
export const e1rm = (wt: number, reps: number) => wt * (1 + reps / 30);

const readable = (x: Lift) => x.reps > 0 && isFinite(x.reps) && isFinite(x.wt) && x.wt >= 0;
/* the heaviest set; between equal weights, the one with more reps */
const better = (a: Lift, b: Lift) => a.wt > b.wt || (a.wt === b.wt && a.reps > b.reps);

export interface StrengthDay { d: string; best: { wt: number; reps: number }; e1rm: number }
export function strengthDays(db: Doc, name: string): StrengthDay[] {
  const key = liftKey(name), days = new Map<string, Lift[]>();
  for (const x of workingLifts(db)) if (readable(x) && liftKey(x.lift) === key) days.set(x.d, [...(days.get(x.d) || []), x]);
  return [...days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([d, sets]) => {
    const best = sets.reduce((a, b) => (better(b, a) ? b : a));
    return { d, best: { wt: best.wt, reps: best.reps }, e1rm: Math.round(Math.max(...sets.map((x) => e1rm(x.wt, x.reps))) * 10) / 10 };
  });
}

/* every exercise with a working set, the latest first, under the name it was last logged by */
export function liftsLogged(db: Doc): string[] {
  const last = new Map<string, Lift>();
  for (const x of workingLifts(db)) {
    const key = liftKey(x.lift), cur = last.get(key);
    if (readable(x) && (!cur || x.d > cur.d || (x.d === cur.d && (x.ts || 0) >= (cur.ts || 0)))) last.set(key, x);
  }
  return [...last.values()].sort((a, b) => (a.d === b.d ? (b.ts || 0) - (a.ts || 0) : a.d < b.d ? 1 : -1)).map((x) => x.lift);
}

/* a hold (Plank): its reps are seconds, so a 1RM means nothing */
export function isTimed(db: Doc, name: string): boolean {
  const named = (x: { name: string }) => liftKey(x.name) === liftKey(name);
  const scheme = allItems(db).find(named)?.scheme ?? Object.values(db.log).flatMap((e) => e.exercises || []).find(named)?.scheme;
  return !!scheme && parseScheme(scheme).timed;
}

export interface Trend { title: string; unit: string; points: { d: string; v: number; text: string }[] }
/* The two graphs for an exercise. With no weight on any set there is no 1RM to estimate, and the best set is the one
 * with the most reps (or seconds). */
export function strengthTrends(db: Doc, name: string): { e1rm: Trend | null; best: Trend | null } {
  const days = strengthDays(db, name), timed = isTimed(db, name), loaded = days.some((x) => x.best.wt > 0);
  if (!days.length) return { e1rm: null, best: null };
  const reps = (n: number) => n + (timed ? " s" : loaded ? "" : " reps");
  const set = (x: StrengthDay) => (x.best.wt ? x.best.wt + " lb × " : loaded ? "BW × " : "") + reps(x.best.reps);
  const e = timed ? [] : days.filter((x) => x.e1rm > 0);
  return {
    e1rm: e.length ? { title: "Estimated 1RM", unit: "lb", points: e.map((x) => ({ d: x.d, v: x.e1rm, text: Math.round(x.e1rm) + " lb" })) } : null,
    best: { title: "Best set", unit: loaded ? "lb" : timed ? "s" : "reps", points: days.map((x) => ({ d: x.d, v: loaded ? x.best.wt : x.best.reps, text: set(x) })) },
  };
}

/* Where a trend's points go. X is by calendar date, so a week off shows as a gap; one day alone sits in the middle. */
export function trendModel(t: Trend, W = 320, H = 120, pad = { l: 36, r: 10, t: 12, b: 20 }) {
  const v = t.points.map((p) => p.v), first = t.points[0].d, span = gapDays(first, t.points[t.points.length - 1].d);
  let lo = Math.min(...v), hi = Math.max(...v);
  if (hi - lo < 4) { const mid = (hi + lo) / 2; lo = Math.max(0, mid - 2); hi = lo + 4; }
  const x = (d: string) => pad.l + (W - pad.l - pad.r) * (span ? gapDays(first, d) / span : 0.5);
  const y = (n: number) => pad.t + (H - pad.t - pad.b) * (1 - (n - lo) / (hi - lo));
  return { W, H, pad, dots: t.points.map((p) => ({ ...p, x: x(p.d), y: y(p.v) })), ticks: [lo, hi].map((n) => ({ y: y(n), text: String(Math.round(n)) })) };
}
