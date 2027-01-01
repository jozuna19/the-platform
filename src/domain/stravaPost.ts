/* What goes to Strava when posting is on (settings.stravaPost): which sessions are complete and not yet on Strava, and
 * the summary each one gets. Pure; src/data/stravaPoster.ts sends them.
 *
 * Posted: a lift workout he tapped Finish on, or whose planned sets are all in; and a planned run he logged by hand.
 * Not posted: runs that came from Strava in the first place. */
import type { Doc, Lift, Strava } from "../data/types";
import { addDays, clockTime, dayKey } from "./dates";
import { fmtPace, parseRunTime, planFor, planLabel, runsOn } from "./run";
import { isTimed } from "./strength";
import { chosenKind, fmtSession, isDayDone, isLiftKind, kindInfo, liftKey } from "./training";

/* Without a Finish tap, wait this long after the last set, in case he adds more. A hand-logged run waits too, so the
 * watch's own upload can arrive first. */
export const SETTLE_MS = 30 * 60000;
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

/* "Push", its working sets by exercise, and the weight moved. Warm-ups and holds add nothing to the volume. */
export function liftSummary(db: Doc, k: string): { name: string; description: string; sets: number; volume: number } {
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
  return { name: (kind ? kindInfo(db, kind).name : "Lift") + " workout", description: [head, "", ...lines, "", signature].join("\n"), sets: work.length, volume };
}

function liftPost(db: Doc, k: string, since: number, now: number): StravaPost | null {
  const day = db.log[k];
  if (!day || !isLiftKind(db, chosenKind(db, k))) return null;
  const times = db.lifts.filter((x) => x.d === k && x.ts).map((x) => x.ts!).sort((a, b) => a - b);
  const summary = liftSummary(db, k), last = times[times.length - 1];
  // a session typed in on another day has no start time to give, so it isn't posted
  if (!summary.sets || !times.length || dayKey(times[0]) !== k) return null;
  const at = day.finished ? day.finishedAt ?? last : isDayDone(db, k) && now - last >= SETTLE_MS ? last : null;
  if (at === null || at < since) return null;
  let end = times[0];
  for (const t of times) { if (t - end > GAP_MS) break; end = t; }
  return { key: "lift:" + k, sport: "WeightTraining", name: summary.name, description: summary.description, start: wall(times[0]), elapsed: Math.max(60, Math.round((end - times[0]) / 1000)) };
}

function runPost(db: Doc, strava: Strava, k: string, since: number): StravaPost | null {
  const plan = planFor(db, k);
  if (!plan || runsOn(strava, k).length) return null;
  const run = db.runs.find((x) => x.d === k && (plan.type === "race" || x.mi >= plan.mi * 0.7)); // as planDone counts it
  const sec = run && parseRunTime(run.t);
  // only once Strava was checked well after he logged it, and only when it was logged on the day
  if (!run || !sec || !run.ts || run.ts < since || strava.fetchedAt < run.ts + SETTLE_MS || dayKey(run.ts - sec * 1000) !== k) return null;
  return {
    key: "run:" + k, sport: "Run", name: planLabel(plan), start: wall(run.ts - sec * 1000), elapsed: sec, meters: Math.round(run.mi * 1609.34),
    description: [run.mi + " mi · " + fmtPace(sec / run.mi) + "/mi", "", signature].join("\n"),
  };
}

export const postingOn = (db: Doc) => db.settings.stravaPost?.on === true;

/* The sessions to post now. None while the setting is off, or for one completed before he turned it on. */
export function sessionsToPost(db: Doc, strava: Strava, today: string, now: number): StravaPost[] {
  if (!postingOn(db)) return [];
  const since = db.settings.stravaPost!.ts;
  return Array.from({ length: POST_DAYS + 1 }, (_, i) => addDays(today, -i))
    .flatMap((k) => [liftPost(db, k, since, now), runPost(db, strava, k, since)])
    .filter((x): x is StravaPost => !!x);
}
