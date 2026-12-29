/* The Publix Atlanta Marathon card on the Run tab: the countdown and a 10-week build snapshot from synced
 * Strava runs and runs logged by hand. Pure: dates are "YYYY-MM-DD" day keys in local time. */
import type { Activity, ManualRun, Strava } from "../data/types";
import { addDays, gapDays, mondayOf } from "./dates";
import { actType, isRunAct, MARATHON_DAY } from "./run";

export const MARATHON_TITLE = "Publix Atlanta Marathon";
export const BUILD_WEEKS = 10;
/* the race-day course profile */
export const RACE_MI = 26.2;
export const RACE_GAIN_FT = 1398;
export const RACE_FT_PER_MI = 53.4;
/* the hill average looks at the last four weeks of runs: recent enough to say what his routes are like now */
export const HILL_WINDOW_DAYS = 28;

/* span: the days left as weeks and days ("9 wk 5 d"), "" on and after race day */
export interface Countdown { state: "before" | "race" | "after"; days: number; weeks: number; rest: number; span: string; text: string }
/* Whole days from `today` to race day, by calendar day (noon-anchored, so DST never moves it a day). */
export function countdown(today: string, race = MARATHON_DAY): Countdown {
  const days = gapDays(today, race);
  if (days === 0) return { state: "race", days: 0, weeks: 0, rest: 0, span: "", text: "Race day" };
  if (days < 0) {
    const ago = -days;
    return { state: "after", days, weeks: 0, rest: 0, span: "", text: "Race day was " + ago + " day" + (ago === 1 ? "" : "s") + " ago" };
  }
  const weeks = Math.floor(days / 7), rest = days % 7;
  const span = weeks ? weeks + " wk" + (rest ? " " + rest + " d" : "") : rest + " d";
  return { state: "before", days, weeks, rest, span, text: days + " day" + (days === 1 ? "" : "s") + " · " + span };
}

/* The build is the ten Monday-to-Sunday weeks ending on race week. Before it starts, the last ten weeks
 * up to today stand in (the base he is building from), so the snapshot is never empty for a date reason.
 * start/end: the window the stats cover. buildStart: the Monday the real build begins, whatever the window. */
export interface BuildWindow { start: string; end: string; buildStart: string; inBuild: boolean; started: boolean; week: number | null }
export function buildWindow(today: string, race = MARATHON_DAY): BuildWindow {
  const buildStart = addDays(mondayOf(race), -7 * (BUILD_WEEKS - 1));
  if (today < buildStart) return { start: addDays(today, -7 * BUILD_WEEKS + 1), end: today, buildStart, inBuild: false, started: false, week: null };
  const end = today < race ? today : race;
  const week = today <= race ? Math.floor(gapDays(buildStart, today) / 7) + 1 : null;
  return { start: buildStart, end, buildStart, inBuild: today <= race, started: true, week };
}

/* "Build week N of 10" for a day inside the Atlanta Marathon build (Dec 28, 2026 to Mar 7, 2027), else null.
 * The run plan's own week count starts back at the hand-built September weeks, so labels use this instead
 * whenever the build is on, and the plan and the marathon card name the same week. */
export function buildWeekText(day: string, race = MARATHON_DAY): string | null {
  const w = buildWindow(day, race);
  return w.inBuild && w.week ? "Build week " + w.week + " of " + BUILD_WEEKS : null;
}

export interface RunEntry { d: string; mi: number; elevFt: number | null; src: "strava" | "manual"; name?: string }
/* Elevation Strava measured. A treadmill (virtual) run reports none, and a hand-logged run has none. */
const elevOf = (a: Activity): number | null =>
  actType(a) === "virtualrun" || typeof a.elevFt !== "number" || !isFinite(a.elevFt) || a.elevFt < 0 ? null : a.elevFt;
/* Every run once: Strava runs, plus hand-logged runs that aren't a Strava run already (the Run log rule:
 * same day, within 0.3 mi, is the same run). */
export function allRuns(strava: Strava, manual: ManualRun[]): RunEntry[] {
  const synced: RunEntry[] = (strava?.acts || []).filter(isRunAct).map((a) => ({ d: a.date, mi: a.mi, elevFt: elevOf(a), src: "strava", name: a.name }));
  const typed: RunEntry[] = (manual || [])
    .filter((m) => m && typeof m.d === "string" && typeof m.mi === "number" && isFinite(m.mi) && m.mi > 0)
    .filter((m) => !synced.some((s) => s.d === m.d && Math.abs(s.mi - m.mi) < 0.3))
    .map((m) => ({ d: m.d, mi: m.mi, elevFt: null, src: "manual" }));
  return [...synced, ...typed].sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0));
}

const r1 = (n: number) => Math.round(n * 10) / 10;

export interface Hills { ftPerMi: number; runs: number; mi: number; ft: number; atRaceGrade: boolean; text: string }
/* Gain per mile across recent runs that have elevation: total feet over total miles, so a long hilly run
 * counts for its miles and a short one doesn't swing the average. Null when no recent run has elevation. */
export function hillAverage(runs: RunEntry[], today: string): Hills | null {
  const from = addDays(today, -(HILL_WINDOW_DAYS - 1));
  const withElev = runs.filter((r) => r.elevFt !== null && r.d >= from && r.d <= today && r.mi > 0);
  const mi = withElev.reduce((s, r) => s + r.mi, 0);
  if (!withElev.length || !(mi > 0)) return null;
  const ft = withElev.reduce((s, r) => s + (r.elevFt as number), 0);
  const ftPerMi = r1(ft / mi);
  const atRaceGrade = ftPerMi >= RACE_FT_PER_MI;
  const text = atRaceGrade
    ? "At or above race-day grade: your runs climb as much as the course. Keep the hills in."
    : "Below race-day grade: your runs are flatter than the course. Work in hillier routes.";
  return { ftPerMi, runs: withElev.length, mi: r1(mi), ft: Math.round(ft), atRaceGrade, text };
}

export interface MarathonSnapshot {
  countdown: Countdown;
  window: BuildWindow;
  empty: boolean;
  weekMi: number;
  weekRuns: number;
  longest: RunEntry | null;
  hills: Hills | null;
}
/* Everything the card shows for `today`. This week is Monday to Sunday, the same weeks as Weekly miles. */
export function marathonSnapshot(strava: Strava, manual: ManualRun[], today: string, race = MARATHON_DAY): MarathonSnapshot {
  const runs = allRuns(strava, manual);
  const monday = mondayOf(today), sunday = addDays(monday, 6);
  const week = runs.filter((r) => r.d >= monday && r.d <= sunday && r.d <= today);
  const window = buildWindow(today, race);
  const inWindow = runs.filter((r) => r.d >= window.start && r.d <= window.end);
  const longest = inWindow.reduce<RunEntry | null>((best, r) => (!best || r.mi > best.mi ? r : best), null);
  return {
    countdown: countdown(today, race),
    window,
    empty: !runs.length,
    weekMi: r1(week.reduce((s, r) => s + r.mi, 0)),
    weekRuns: week.length,
    longest,
    hills: hillAverage(runs, today),
  };
}
