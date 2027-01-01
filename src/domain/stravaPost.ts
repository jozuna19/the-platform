/* What goes to Strava when posting is on (settings.stravaPost): which sessions are complete and not yet on Strava, and
 * the summary each one gets. Pure; src/data/stravaPoster.ts sends them.
 *
 * Posted: a lift workout he tapped Finish on, or whose planned sets are all in; and a planned run he logged by hand.
 * Not posted: runs that came from Strava in the first place, and a lift on a day Strava already has one. */
import type { Activity, Doc, Health, Lift, ManualRun, Strava } from "../data/types";
import { addDays, clockTime, dayKey } from "./dates";
import { actType, fmtPace, healthWallTime, parseRunTime, planFor, planLabel, runsOn } from "./run";
import { isTimed } from "./strength";
import { chosenKind, fmtSession, isDayDone, isLiftKind, kindInfo, liftKey } from "./training";

/* Without a Finish tap, wait this long after the last set, in case he adds more. A hand-logged run waits too, so the
 * watch's own upload can arrive first. */
export const SETTLE_MS = 30 * 60000;
/* After Finish, wait this long: a post can't be corrected later, so reopening in time cancels it, and a watch's own
 * upload of the lift can arrive first. */
export const HOLD_MS = 10 * 60000;
/* how many days back a session is still sent, for a phone that was offline */
export const POST_DAYS = 2;
/* a set logged this long after the one before it is an afterthought, not part of the workout's time */
const GAP_MS = 90 * 60000;

export interface StravaPost {
  /* one per workout, the same on every device: the Worker posts a key once */
  key: string;
  sport: "WeightTraining" | "Run";
  name: string;
  description: string;
  /* New York clock time, "2027-01-05T18:04:00" */
  start: string;
  elapsed: number;
  meters?: number;
}

const wall = (at: number) => dayKey(at) + "T" + clockTime(at) + ":00";
const signature = "Logged with The Platform";

export interface LiftSummary { name: string; description: string; exercises: number; sets: number; volume: number; lines: string[] }
/* "Push", its working sets by exercise, and the weight moved. Warm-ups and holds add nothing to the volume. */
export function liftSummary(db: Doc, k: string): LiftSummary {
  const work = db.lifts.filter((x) => x.d === k && !x.warm && x.reps > 0).sort((a, b) => (a.ts || 0) - (b.ts || 0));
  const groups = new Map<string, Lift[]>();
  for (const x of work) groups.set(liftKey(x.lift), [...(groups.get(liftKey(x.lift)) || []), x]);
  let volume = 0;
  const lines = [...groups.values()].map((sets) => {
    const name = sets[0].lift, timed = isTimed(db, name);
    if (!timed) volume += sets.reduce((a, x) => a + x.wt * x.reps, 0);
    return name + ": " + fmtSession(sets) + (timed ? " s" : "");
  });
  volume = Math.round(volume);
  const count = (n: number, what: string) => n + " " + what + (n === 1 ? "" : "s");
  const head = [count(groups.size, "exercise"), count(work.length, "set"), ...(volume ? [volume.toLocaleString("en-US") + " lb total"] : [])].join(" · ");
  const kind = chosenKind(db, k);
  return {
    name: (kind ? kindInfo(db, kind).name : "Lift") + " workout", description: [head, "", ...lines, "", signature].join("\n"),
    exercises: groups.size, sets: work.length, volume, lines,
  };
}

/* a strength session on Strava, whoever put it there (the Worker makes the same test, worker/src/strava.js) */
export const isStrengthAct = (a: Activity) => actType(a) === "weighttraining" || (actType(a) === "workout" && /strength|weight|lift/i.test(a.name || ""));
const liftOnStrava = (strava: Strava, k: string) => strava.acts.some((a) => a.date === k && isStrengthAct(a));

const setTimes = (db: Doc, k: string) => db.lifts.filter((x) => x.d === k && x.ts).map((x) => x.ts!).sort((a, b) => a - b);
/* When the lift workout on a day was completed: his Finish tap, or the last set once the plan is done and nothing came
 * after it for a while. One he reopened isn't complete again until he adds to it or taps Finish. */
function completedAt(db: Doc, k: string, now: number): number | null {
  const day = db.log[k], times = setTimes(db, k), last = times[times.length - 1];
  if (!day || !times.length || !isLiftKind(db, chosenKind(db, k))) return null;
  if (day.finished) return day.finishedAt ?? last;
  return isDayDone(db, k) && now - last >= SETTLE_MS && last > (day.finishedAt || 0) ? last : null;
}

/* the lift to post for a day, and whether its wait is over */
function liftPost(db: Doc, k: string, now: number): { post: StravaPost; ready: boolean } | null {
  const at = completedAt(db, k, now), times = setTimes(db, k), summary = liftSummary(db, k);
  // a session typed in on another day has no start time to give, so it isn't posted
  if (at === null || at < db.settings.stravaPost!.ts || !summary.sets || dayKey(times[0]) !== k) return null;
  let end = times[0];
  for (const t of times) { if (t - end > GAP_MS) break; end = t; }
  return {
    post: { key: "lift:" + k, sport: "WeightTraining", name: summary.name, description: summary.description, start: wall(times[0]), elapsed: Math.max(60, Math.round((end - times[0]) / 1000)) },
    ready: now >= Math.max(at, times[times.length - 1]) + HOLD_MS,
  };
}

/* When a run he typed in really started, if Apple Health recorded it: a run that day of about the same length, begun
 * before he logged it. New York clock time, or null. */
function recordedStart(health: Health, run: ManualRun, sec: number): string | null {
  const near = (a: number, b: number) => Math.abs(a - b) <= b * 0.15;
  const logged = healthWallTime(new Date(run.ts!).toISOString());
  const starts = (health[run.d]?.workouts || [])
    .filter((w) => /run|jog/i.test(w.type || "") && (w.mi ? near(w.mi, run.mi) : near((w.min || 0) * 60, sec)))
    .map((w) => healthWallTime(w.start)).filter((at) => at <= logged)
    .map((at) => new Date(at).toISOString().slice(0, 19)).filter((s) => s.slice(0, 10) === run.d);
  return starts.sort().pop() || null;
}

function runPost(db: Doc, strava: Strava, health: Health, k: string): StravaPost | null {
  const plan = planFor(db, k);
  if (!plan || runsOn(strava, k).length) return null;
  const run = db.runs.find((x) => x.d === k && (plan.type === "race" || x.mi >= plan.mi * 0.7)); // as planDone counts it
  const sec = run && parseRunTime(run.t);
  // only once Strava was checked well after he logged it, and only when it was logged on the day
  if (!run || !sec || !run.ts || run.ts < db.settings.stravaPost!.ts || strava.fetchedAt < run.ts + SETTLE_MS || dayKey(run.ts - sec * 1000) !== k) return null;
  /* When he typed it in says nothing about when he ran. Strava must have a start, so without a recorded one it gets
   * midnight, which nobody reads as a real time, and the description says so. */
  const start = recordedStart(health, run, sec);
  return {
    key: "run:" + k, sport: "Run", name: planLabel(plan), start: start || k + "T00:00:00", elapsed: sec, meters: Math.round(run.mi * 1609.34),
    description: [run.mi + " mi · " + fmtPace(sec / run.mi) + "/mi", ...(start ? [] : ["Start time is approximate: it wasn't recorded, so 12:00 AM is a placeholder."]), "", signature].join("\n"),
  };
}

export const postingOn = (db: Doc) => db.settings.stravaPost?.on === true;

/* The sessions to post now. None while the setting is off, or for one completed before he turned it on. */
export function sessionsToPost(db: Doc, strava: Strava, today: string, now: number, health: Health = {}): StravaPost[] {
  if (!postingOn(db)) return [];
  return Array.from({ length: POST_DAYS + 1 }, (_, i) => addDays(today, -i)).flatMap((k) => {
    const lift = liftOnStrava(strava, k) ? null : liftPost(db, k, now);
    return [lift?.ready ? lift.post : null, runPost(db, strava, health, k)];
  }).filter((x): x is StravaPost => !!x);
}

/* The summary card for a finished lift workout: on Strava already, about to be posted, or waiting out HOLD_MS. Null when
 * the workout isn't finished, or is neither on Strava nor going there. */
export function liftCard(db: Doc, strava: Strava, k: string, today: string, now: number): { state: "posted" | "held" | "ready"; summary: LiftSummary } | null {
  const summary = liftSummary(db, k);
  if (!summary.sets || completedAt(db, k, now) === null) return null;
  if (liftOnStrava(strava, k)) return { state: "posted", summary };
  const lift = postingOn(db) && k >= addDays(today, -POST_DAYS) ? liftPost(db, k, now) : null;
  return lift && { state: lift.ready ? "ready" : "held", summary };
}
