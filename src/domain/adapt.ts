/* The adaptive plan engine: fixed rules, no model. It reads what happened (missed runs, Strava effort, field
 * sports, heavy legs, how he feels, hand-moved runs) and works out suggested changes for the coming days.
 * It never changes anything itself: each suggestion is a card he accepts or dismisses.
 *
 * Suggestions are worked out again from the synced data every time, so two devices show the same cards without
 * storing them. Each has a fingerprint naming what triggered it ("missed:2027-01-06"). Answering a card stores
 * that fingerprint in doc.resolved, so the same trigger never asks twice on any device. */
import type { Activity, Change, Doc, Health, PlannedRun, StoredSuggestion, Strava } from "../data/types";
import type { Store } from "../data/store";
import { addDays, dowOf, gapDays, iso, mondayOf, niceDate } from "./dates";
import { planChanges, type Line } from "./changes";
import { musclesFor } from "./muscles";
import { actType, curZones, goalRace, healthWallTime, isRunAct, planDone, planFor, planLabel, runsOn, wallTime, type Zones } from "./run";
import { isLiftKind, kindInfo, lastSets, plannedKind, progressionCue, progressionStep, sessionFor, splitDay } from "./training";

export interface Suggestion { id: string; src: "plan" | "coach"; title: string; reason: string; changes: Change[]; lines: Line[] }
interface Draft { id: string; title: string; reason: string; changes: Change[] }

/* ---------- the numbers the rules use ---------- */
export const SPORT_GAP_H = 36; // a hard run or heavy legs this soon after a field sport is too soon
export const LEGS_GAP_H = 30; // a quality run this soon after heavy legs is too soon
export const WEEK_CAP = 1.1; // a week grows at most 10% over the recent base (or 2 miles, whichever is more)
const WEEK_ROOM = 2;
const RUN_HOUR = 7; // planned sessions are assumed to start at 7 am
const HEAVY_SETS = 5; // this many leg sets makes a day heavy
const TAPER_DAYS = 21; // no adding work this close to the goal race

const round05 = (x: number) => Math.round(x * 2) / 2;
const isHard = (p: PlannedRun | null) => !!p && (p.type === "tempo" || p.type === "interval" || p.type === "long" || p.type === "race");
const isQuality = (p: PlannedRun | null) => !!p && (p.type === "tempo" || p.type === "interval");
const short = (k: string) => niceDate(k, { weekday: "short", month: "short", day: "numeric" });
/* hours from a wall-clock time to a planned session on day k */
const hoursUntil = (from: number, k: string) => (wallTime(k + "T" + String(RUN_HOUR).padStart(2, "0") + ":00") - from) / 3600000;

interface World { db: Doc; strava: Strava; health: Health; today: string; zones: Zones | null; base: number | null }

/* Strava has loaded and is connected: only then does a missing run mean he didn't run */
const sees = (s: Strava) => s.connected === true && s.fetchedAt > 0;
const ran = (w: World, k: string) => runsOn(w.strava, k).reduce((a, r) => a + r.mi, 0) || w.db.runs.filter((r) => r.d === k).reduce((a, r) => a + r.mi, 0);
const finished = (w: World, p: PlannedRun) => !!planDone(w.strava, p) || ran(w, p.d) >= p.mi * 0.7;
/* a planned run still ahead of him */
const ahead = (w: World, k: string) => { const p = planFor(w.db, k); return p && k >= w.today && p.type !== "race" && !(k === w.today && finished(w, p)) ? p : null; };
const nextDays = (w: World, n: number, from = 0) => Array.from({ length: n }, (_, i) => addDays(w.today, i + from));

/* the most miles of the last three finished weeks: a cutback week doesn't lower what he is used to */
function baseMiles(strava: Strava, today: string): number | null {
  if (!sees(strava)) return null;
  const monday = mondayOf(today);
  const weeks = [1, 2, 3].map((n) => {
    const start = addDays(monday, -7 * n), end = addDays(start, 7);
    return strava.acts.filter((a) => isRunAct(a) && a.date >= start && a.date < end).reduce((s, a) => s + a.mi, 0);
  });
  return weeks.filter((m) => m > 0).length >= 2 ? Math.max(...weeks) : null;
}
export const weekCap = (base: number) => Math.max(base * WEEK_CAP, base + WEEK_ROOM);
/* the week's miles: run so far, plus what is still planned */
function weekTotal(w: World, k: string) {
  const monday = mondayOf(k);
  let total = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDays(monday, i), p = planFor(w.db, d);
    total += d < w.today ? ran(w, d) : Math.max(ran(w, d), p?.mi || 0);
  }
  return total;
}
/* how many miles the week of k can still take under the cap */
const room = (w: World, k: string) => (w.base === null ? 1 : Math.max(0, weekCap(w.base) - weekTotal(w, k)));

/* ---------- legs and field sports ---------- */
const LEG = new Set(["quads", "hamstrings", "glutes"]);
const legLift = (name: string) => musclesFor(name).primary.some((m) => LEG.has(m));
/* leg sets logged on a day: it's the work that counts, whatever the day is called */
export const legSetsDone = (db: Doc, k: string) => Math.max(
  db.lifts.filter((x) => x.d === k && x.reps > 0 && legLift(x.lift)).length,
  (db.log[k]?.exercises || []).filter((x) => legLift(x.name)).reduce((a, x) => a + (x.done || 0), 0),
);
const legSetsPlanned = (db: Doc, k: string) => sessionFor(db, k).exercises.filter((x) => legLift(x.name)).reduce((a, x) => a + x.target, 0);
const heavyLegs = (w: World, k: string) => (k < w.today ? legSetsDone(w.db, k) : Math.max(legSetsDone(w.db, k), legSetsPlanned(w.db, k))) >= HEAVY_SETS;

const FIELD_SPORT = /soccer|football|futbol|fútbol|futsal/i;
/* Every field-sport session of a day, from Strava, Apple Watch or a conditioning day marked done: when it ended. */
function sportEnds(w: World, k: string): number[] {
  const out: number[] = [];
  const end = (t: number, min: number) => { out.push((isNaN(t) ? wallTime(k + "T18:00") : t) + min * 60000); };
  for (const a of w.strava.acts) if (a.date === k && (FIELD_SPORT.test(a.type) || (!/run/.test(actType(a)) && FIELD_SPORT.test(a.name || "")))) end(wallTime(a.start), a.min || 60);
  for (const x of w.health[k]?.workouts || []) if (FIELD_SPORT.test(x.type || "")) end(healthWallTime(x.start), x.min || 60);
  if (!out.length && w.db.log[k]?.kind === "soccer" && w.db.log[k]?.done) end(NaN, 60);
  return out;
}

/* ---------- moving a hard run ---------- */
/* May a hard run sit on day k? Nothing hard the day before or after, no heavy legs the day before or that
 * day, no field sport in the last day and a half, and never on a race day or the day before one.
 * `moving` is the day the run comes from, which no longer counts. */
function hardFits(w: World, k: string, moving: string): boolean {
  const at = (d: string) => (d === moving ? null : planFor(w.db, d));
  const here = at(k);
  if (k < w.today || (k === w.today && ran(w, k) > 0) || isHard(here)) return false;
  if (isHard(at(addDays(k, -1))) || isHard(at(addDays(k, 1)))) return false;
  if (heavyLegs(w, k) || heavyLegs(w, addDays(k, -1))) return false;
  return ![-2, -1, 0].some((n) => sportEnds(w, addDays(k, n)).some((t) => hoursUntil(t, k) < SPORT_GAP_H));
}
/* The best day this week for a hard run: a day he already runs first, then a lift day, a rest day last. */
function slotFor(w: World, from: string, latest = addDays(mondayOf(from), 6)): string | null {
  const days: string[] = [];
  for (let d = w.today; d <= latest; d = addDays(d, 1)) if (d !== from && hardFits(w, d, from)) days.push(d);
  const cost = (d: string) => Math.abs(gapDays(from, d)) + (splitDay(w.db, dowOf(d)).lift === "rest" ? 3 : 0) + (planFor(w.db, d) ? 0 : 1);
  return days.sort((a, b) => cost(a) - cost(b) || (a < b ? -1 : 1))[0] ?? null;
}
const copyOf = (p: PlannedRun) => ({ type: p.type, mi: p.mi, note: p.note, steps: p.steps?.length ? p.steps.map((s) => ({ ...s })) : null });
/* Takes the hard run off its day: moved to a day that suits it (trading places with an easy run there), else
 * run easy. Either way the week's miles don't grow. */
function ease(w: World, p: PlannedRun): { changes: Change[]; to: string | null } {
  const to = slotFor(w, p.d), there = to ? planFor(w.db, to) : null;
  if (!to) return { to: null, changes: [{ op: "run", date: p.d, edit: { type: "easy", mi: Math.min(p.mi, 4), note: "eased back", steps: null } }] };
  if (!there) return { to, changes: [{ op: "run", date: p.d, moveTo: to }] };
  return { to, changes: [{ op: "run", date: p.d, edit: copyOf(there) }, { op: "run", date: to, edit: copyOf(p) }] };
}
const easedText = (to: string | null) => (to ? "moves to " + short(to) : "becomes an easy run");
/* lighter legs on day k: one set less of each exercise. Nothing when the session has started. */
function lighterLift(w: World, k: string): Change[] {
  const s = sessionFor(w.db, k);
  return s.draft && s.exercises.length && !w.db.log[k]?.kind && !w.db.liftPlan[k]?.drop ? [{ op: "lift", date: k, drop: 1 }] : [];
}
/* Takes `cut` miles out of the runs on these days, longest first, keeping every run at 3 miles or more. */
function trim(runs: PlannedRun[], cut: number): Change[] {
  const mi = new Map(runs.map((p) => [p.d, p.mi]));
  const open = runs.filter((p) => !isQuality(p)); // a workout's distance is its structure
  for (let left = round05(cut); left > 0; left -= 0.5) {
    const p = open.filter((x) => mi.get(x.d)! - 0.5 >= Math.max(3, x.mi * 0.6)).sort((a, b) => mi.get(b.d)! / b.mi - mi.get(a.d)! / a.mi || b.mi - a.mi)[0];
    if (!p) break;
    mi.set(p.d, mi.get(p.d)! - 0.5);
  }
  return open.filter((p) => mi.get(p.d) !== p.mi).map((p) => ({ op: "run", date: p.d, edit: { mi: round05(mi.get(p.d)!) } }));
}

/* ---------- the rules ---------- */
/* A field sport, then a quality run or heavy legs within a day and a half. */
function afterSport(w: World): Draft | null {
  for (const d of [w.today, addDays(w.today, -1)]) {
    const ends = sportEnds(w, d);
    if (!ends.length) continue;
    const end = Math.max(...ends), soon = nextDays(w, 3).filter((k) => k > d && hoursUntil(end, k) < SPORT_GAP_H);
    const changes: Change[] = [], why: string[] = [];
    for (const k of soon) {
      const p = ahead(w, k);
      if (isQuality(p)) { const e = ease(w, p!); changes.push(...e.changes); why.push(planLabel(p!) + " " + easedText(e.to)); }
      if (legSetsPlanned(w.db, k) >= HEAVY_SETS && !legSetsDone(w.db, k)) {
        const lift = lighterLift(w, k);
        if (lift.length) { changes.push(...lift); why.push(kindInfo(w.db, plannedKind(w.db, k)!).name + " drops a set per exercise"); }
      }
    }
    if (changes.length) return { id: "sport:" + d, title: "Give your legs a day", reason: "You played on " + short(d) + ". Hard running or heavy legs within " + SPORT_GAP_H + " hours of a game raises your injury risk, so " + why.join(" and ") + ".", changes };
  }
  return null;
}
/* Heavy legs logged, then a quality run within about a day. */
function afterLegs(w: World): Draft | null {
  for (const d of [w.today, addDays(w.today, -1)]) {
    if (legSetsDone(w.db, d) < HEAVY_SETS) continue;
    const at = new Date(Math.max(0, ...w.db.lifts.filter((x) => x.d === d && legLift(x.lift)).map((x) => x.ts || 0)));
    // when the last leg set went in, or the evening when it was logged on another day
    const end = wallTime(d + "T" + (iso(at) === d ? String(at.getHours()).padStart(2, "0") + ":" + String(at.getMinutes()).padStart(2, "0") : "18:00"));
    for (const k of nextDays(w, 2)) {
      const p = ahead(w, k);
      if (k <= d || !isQuality(p) || hoursUntil(end, k) >= LEGS_GAP_H) continue;
      const e = ease(w, p!);
      return { id: "legs:" + d + ":" + k, title: "Keep legs and speed apart", reason: "You logged " + legSetsDone(w.db, d) + " heavy leg sets on " + short(d) + ". " + planLabel(p!) + " on " + short(k) + " is too soon after, so it " + easedText(e.to) + ".", changes: e.changes };
    }
  }
  return null;
}
/* He feels worn down today: the next hard thing gets easier. Or great: a small step up, inside the cap. */
function fromFeel(w: World, easing: boolean): Draft | null {
  const f = w.db.feel[w.today];
  if (!f) return null;
  const sore = f.tags?.includes("sore legs"), low = f.mood === "wrecked" || f.mood === "tired";
  if (low || sore) {
    const words = [low ? f.mood : "", sore ? "sore legs" : ""].filter(Boolean).join(" with ");
    const changes: Change[] = [];
    const p = nextDays(w, 2).map((k) => ahead(w, k)).find(Boolean);
    if (p && isQuality(p)) changes.push({ op: "run", date: p.d, edit: { type: "easy", mi: Math.min(p.mi, 4), note: "eased back", steps: null } });
    else if (p && p.mi > 3) changes.push({ op: "run", date: p.d, edit: { mi: Math.max(3, round05(p.mi * (f.mood === "wrecked" ? 0.7 : 0.8))) } });
    for (const k of nextDays(w, 2)) {
      if (!isLiftKind(w.db, plannedKind(w.db, k)) || (sore && !low && legSetsPlanned(w.db, k) < HEAVY_SETS)) continue;
      const lift = lighterLift(w, k);
      if (lift.length) { changes.push(...lift); break; }
    }
    return changes.length ? { id: "feel:" + w.today + ":back", title: "Back off a little", reason: "You checked in as " + words + ". An easier day now costs nothing and keeps the week on track.", changes } : null;
  }
  if (f.mood !== "great" || easing) return null;
  const goal = goalRace(w.db, w.today);
  if (goal && gapDays(w.today, goal.d) <= TAPER_DAYS) return null;
  const changes: Change[] = [];
  const p = nextDays(w, 3).map((k) => ahead(w, k)).find((x) => x && !isQuality(x) && !x.steps?.length);
  const add = p ? Math.min(p.type === "long" ? 1 : 0.5, Math.floor(room(w, p.d) * 2) / 2) : 0;
  if (p && add >= 0.5) changes.push({ op: "run", date: p.d, edit: { mi: p.mi + add } });
  const k = nextDays(w, 2).find((d) => { const s = sessionFor(w.db, d); return s.draft && s.exercises.length > 0 && !w.db.log[d]?.kind && !w.db.liftPlan[d]; });
  if (k) {
    const wt: Record<string, number> = {};
    for (const x of sessionFor(w.db, k).exercises) {
      if (Object.keys(wt).length >= 2 || progressionCue(w.db, x, k)?.kind !== "progress") continue; // only lifts that earned it
      const top = Math.max(0, ...(lastSets(w.db, x.name, k)?.sets || []).map((s) => s.wt));
      if (top > 0) wt[x.name] = top + progressionStep(x.name);
    }
    if (Object.keys(wt).length) changes.push({ op: "lift", date: k, wt });
  }
  return changes.length ? { id: "feel:" + w.today + ":up", title: "Room to push", reason: "You feel great today, and your recent work supports a small step up. Weekly miles stay inside the 10% limit.", changes } : null;
}
/* Two hard runs on back-to-back days after he (or the coach) moved one. The split's own layout is his call. */
function stacked(w: World): Draft | null {
  for (const k of nextDays(w, 8)) {
    const a = planFor(w.db, k), b = planFor(w.db, addDays(k, 1));
    if (!isHard(a) || !isHard(b) || !(a!.edited || b!.edited) || (k === w.today && finished(w, a!))) continue;
    const p = isQuality(b) ? b! : isQuality(a) ? a! : a!.type !== "race" ? a! : b!;
    if (p.type === "race") continue;
    const e = ease(w, p);
    return { id: "stack:" + a!.d + ":" + b!.d, title: "Two hard days in a row", reason: planLabel(a!) + " on " + short(a!.d) + " and " + planLabel(b!) + " on " + short(b!.d) + " are back to back. " + planLabel(p) + " " + easedText(e.to) + " so you recover between them.", changes: e.changes };
  }
  return null;
}
/* the cards of one kind he has accepted or dismissed */
const answered = (db: Doc, prefix: string) => Object.entries(db.resolved).filter(([id, r]) => id.startsWith(prefix) && r.status !== "open");
/* Planned runs of the last few days with no run to match, near their day either. */
function missedRuns(w: World): PlannedRun[] {
  const out: PlannedRun[] = [], used = new Set<string>();
  for (let n = 9; n >= 1; n--) {
    const k = addDays(w.today, -n), o = w.db.runPlan[k];
    const skipped = !!o && o.removed === true && !!o.skipped;
    const p = planFor(w.db, k) ?? (skipped ? w.db.genPlan?.find((x) => x.d === k) ?? null : null);
    if (!p || p.type === "race" || p.type === "shake" || (!skipped && !sees(w.strava)) || finished(w, p)) continue;
    // run a day or two off its date still counts, once
    const moved = [1, -1, 2, -2].map((i) => addDays(k, i)).find((d) => d <= w.today && !used.has(d) && !planFor(w.db, d) && ran(w, d) >= p.mi * 0.7);
    if (moved) { used.add(moved); continue; }
    out.push(p);
  }
  return out;
}
function afterMissed(w: World): Draft | null {
  const missed = missedRuns(w), last = missed[missed.length - 1];
  if (!last || gapDays(last.d, w.today) > 4) return null;
  // already asked about: an older miss leaving the window must not bring this one back under a new name
  if (answered(w.db, "missed:").some(([id]) => id.includes(last.d))) return null;
  const coming = nextDays(w, 7).map((k) => ahead(w, k)).filter((p): p is PlannedRun => !!p);
  if (missed.length >= 2) {
    const changes = trim(coming, coming.reduce((a, p) => a + p.mi, 0) * 0.15);
    return changes.length ? { id: "missed:" + missed.map((p) => p.d).join(","), title: "Ease back in", reason: "You missed " + missed.length + " runs (" + missed.map((p) => short(p.d)).join(", ") + "). Making them up would stack too much at once, so the next week comes down about 15% instead.", changes } : null;
  }
  const id = "missed:" + last.d, label = planLabel(last) + " on " + short(last.d);
  if (isHard(last)) {
    const to = slotFor(w, last.d, last.type === "long" ? addDays(last.d, 3) : undefined);
    if (to && sameWeekLoadOk(w, to, last)) {
      const mi = last.type === "long" ? Math.max(4, round05(last.mi * 0.85)) : last.mi, had = planFor(w.db, to);
      return {
        id, title: "Missed " + (last.type === "long" ? "long run" : "workout"), reason: label + " didn't happen. " + short(to) + " still has room for it, with easy days on both sides" + (had ? ", in place of " + planLabel(had) : "") + ".",
        changes: [{ op: "run", date: to, edit: { ...copyOf(last), mi, ...(mi !== last.mi ? { steps: null } : {}) } }], // shorter: the old steps no longer add up
      };
    }
  }
  // no day takes the whole run: spread a little of it over the next easy runs, inside the cap
  const easy = coming.filter((p) => p.type === "easy" && !p.steps?.length).slice(0, 2);
  const changes: Change[] = [], added = new Map<string, number>(); // by week: both runs may share one cap
  let left = Math.min(2, last.mi / 2);
  for (const p of easy) {
    const week = mondayOf(p.d), had = added.get(week) || 0;
    const add = Math.floor(Math.min(1, left, room(w, p.d) - had) * 2) / 2;
    if (add < 0.5) continue;
    changes.push({ op: "run", date: p.d, edit: { mi: p.mi + add } });
    added.set(week, had + add);
    left -= add;
  }
  return changes.length ? { id, title: "Missed run", reason: label + " didn't happen. There is no good day to fit it in whole, so a little of it goes onto your next easy run" + (changes.length > 1 ? "s" : "") + ". The rest is gone, and that's fine.", changes } : null;
}
/* the made-up run replaces what is on that day, and the week stays under the cap */
function sameWeekLoadOk(w: World, to: string, p: PlannedRun) {
  return w.base === null || weekTotal(w, to) - (planFor(w.db, to)?.mi || 0) + p.mi <= weekCap(w.base) + 0.01;
}
/* seconds per mile the hills cost: about 10 for every 53 ft of climb a mile */
const hillCost = (a: Activity) => (a.mi > 0 ? Math.max(0, a.elevFt || 0) / a.mi * 0.2 : 0);
/* +1 the run cost more than it should have, -1 it came easy, 0 about right */
function effortOf(w: World, p: PlannedRun, a: Activity, maxHr: number | null): number {
  const z = w.zones;
  if (!z || !(a.paceSec > 0)) return 0;
  const pace = a.paceSec - hillCost(a), hr = a.hr && maxHr ? a.hr / maxHr : null, strain = a.suffer && a.min ? a.suffer / a.min : 0;
  if (p.type === "easy" || p.type === "long") {
    const [fast, slow] = z[p.type === "long" ? "L" : "E"];
    if ((hr !== null && hr >= 0.82) || strain >= 1.8 || (pace > slow * 1.05 && (hr === null || hr >= 0.76))) return 1;
    return pace <= (fast + slow) / 2 && (hr === null ? false : hr <= 0.75) ? -1 : 0;
  }
  const rep = p.steps?.find((s) => s.k === "rep"), zone = rep?.z ? z[rep.z] : undefined;
  if (!rep || !zone || Math.abs(a.mi - p.mi) > p.mi * 0.25) return 0;
  // the whole run's pace if every part was on target: easy miles at easy pace, the work at its own
  const target = (zone[0] + zone[1]) / 2, easy = (z.E[0] + z.E[1]) / 2;
  const work = Math.min(a.mi, rep.dist ? ((rep.n || 1) * rep.dist) / 1609.34 : ((rep.n || 1) * (rep.min || 0) * 60) / target);
  const expected = (work * target + (a.mi - work) * easy) / a.mi;
  if (pace > expected * 1.05 || (hr !== null && hr >= 0.92)) return 1;
  return pace < expected * 0.97 && (hr === null || hr < 0.88) ? -1 : 0;
}
function fromEffort(w: World, easing: boolean): Draft | null {
  if (!w.zones || !sees(w.strava)) return null;
  const seen = w.strava.acts.filter(isRunAct), maxHr = Math.max(0, ...seen.map((a) => a.maxHr || 0)) || null;
  const scores: number[] = [];
  // runs from before his last answer have been asked about; only new ones count
  const since = Math.max(0, ...answered(w.db, "effort:").map(([, r]) => r.ts)), from = since ? iso(new Date(since)) : "";
  for (let n = 10; n >= 0; n--) {
    const d = addDays(w.today, -n);
    if (d <= from) continue;
    const p = planFor(w.db, d), done = p && p.type !== "race" && p.type !== "shake" ? planDone(w.strava, p) : null;
    if (p && done) scores.push(effortOf(w, p, done.runs.reduce((a, b) => (b.mi > a.mi ? b : a)), maxHr));
  }
  const hard = scores.filter((s) => s > 0).length, good = scores.filter((s) => s < 0).length;
  const week = mondayOf(w.today), coming = nextDays(w, 7).map((k) => ahead(w, k)).filter((p): p is PlannedRun => !!p);
  if (hard >= 2 && hard > good) {
    const changes: Change[] = [{ op: "pace", s: 10 }, ...trim(coming, coming.reduce((a, p) => a + p.mi, 0) * 0.1)];
    return { id: "effort:" + week + ":back", title: "Ease the paces", reason: hard + " of your last " + scores.length + " planned runs were slower or harder on your heart than they should be. Training paces slow by 10 seconds a mile and the next 7 days come down about 10%.", changes };
  }
  const goal = goalRace(w.db, w.today);
  if (good < 3 || hard || easing || (goal && gapDays(w.today, goal.d) <= TAPER_DAYS)) return null;
  const changes: Change[] = [{ op: "pace", s: -5 }];
  const p = coming.find((x) => x.type === "easy" && !x.steps?.length);
  if (p && room(w, p.d) >= 0.5) changes.push({ op: "run", date: p.d, edit: { mi: p.mi + 0.5 } });
  return { id: "effort:" + week + ":up", title: "You're ahead of your paces", reason: good + " of your last " + scores.length + " planned runs came easier than planned. Training paces drop by 5 seconds a mile. Goal pace stays the same.", changes };
}
/* A week planned well past what he has been running. */
function tooMuch(w: World): Draft | null {
  if (w.base === null) return null;
  const k = addDays(w.today, 1), monday = mondayOf(k), days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  if (days.some((d) => planFor(w.db, d)?.type === "race")) return null;
  const total = weekTotal(w, k), cap = weekCap(w.base);
  if (total <= Math.max(w.base * 1.2, w.base + 4)) return null;
  const changes = trim(days.map((d) => ahead(w, d)).filter((p): p is PlannedRun => !!p), total - cap);
  return changes.length ? { id: "load:" + monday, title: "A big jump in miles", reason: "The week of " + short(monday) + " comes to " + round05(total) + " miles. Your biggest recent week was " + round05(w.base) + ". Growing about 10% a week is the safer limit, so the runs come down toward " + round05(cap) + ".", changes } : null;
}

const touched = (d: Draft) => d.changes.flatMap((c) => (c.op === "run" ? [c.date, c.moveTo || ""] : c.op === "lift" ? [c.date + "L"] : c.op === "pace" ? ["pace"] : [])).filter(Boolean);

/* every rule, most urgent first. Two cards never change the same day: the later one waits its turn. */
function engine(w: World): Draft[] {
  const out: Draft[] = [], days = new Set<string>();
  const take = (d: Draft | null) => {
    if (!d) return;
    const answer = w.db.resolved[d.id]?.status;
    if (answer === "accepted" || answer === "dismissed" || touched(d).some((x) => days.has(x))) return;
    touched(d).forEach((x) => days.add(x));
    out.push(d);
  };
  const sport = afterSport(w), legs = afterLegs(w), stack = stacked(w), missed = afterMissed(w), load = tooMuch(w);
  const feel = fromFeel(w, !!(sport || legs || missed || load));
  [sport, legs, feel, stack, missed, fromEffort(w, !!(sport || legs || missed || load || feel)), load].forEach(take);
  return out;
}

/* ---------- what the cards show ---------- */
const pendingCoach = (db: Doc): [string, StoredSuggestion][] =>
  Object.entries(db.suggestions).filter(([, s]) => s.status === "pending").sort((a, b) => b[1].ts - a[1].ts || (a[0] < b[0] ? -1 : 1));

let memo: { rev: number; today: string; store: Store; out: Suggestion[] } | null = null;
/* Every suggestion waiting for an answer: what the Coach proposed, then the plan engine's. One that no longer
 * applies (its dates have passed, or the plan already looks like that) isn't shown. */
export function suggestionsFor(store: Store, today: string): Suggestion[] {
  if (memo && memo.rev === store.rev && memo.today === today && memo.store === store) return memo.out;
  const { db, strava, health } = store;
  const drafts: (Draft & { src: Suggestion["src"] })[] = [
    ...pendingCoach(db).map(([id, s]) => ({ id, src: "coach" as const, title: s.title, reason: s.reason, changes: s.changes })),
    // an old copy of the document must never be judged: wait for the first sync when there is one to wait for
    ...(store.connected() && !store.synced ? [] : engine({ db, strava, health, today, zones: curZones(db, strava, today), base: baseMiles(strava, today) })).map((d) => ({ ...d, src: "plan" as const })),
  ];
  const out = drafts.flatMap((d) => { const p = planChanges(db, strava, today, d.changes); return p.ok ? [{ ...d, lines: p.lines }] : []; });
  memo = { rev: store.rev, today, store, out };
  return out;
}
