/* Changing the plan. The plan engine, the Coach and the Settings split editor all describe what they want as a
 * list of changes; this file checks them, works out exactly what would be different, saves it, and can undo it.
 *
 * planChanges works on a copy: either every change is valid and the whole list applies, or nothing does.
 * The before/after lines come from comparing the two documents, so what the card says is what gets saved. */
import type { Change, DayKind, Doc, PlannedRun, ProgramEdit, ProgramItem, Race, RunRole, Strava, Targets } from "../data/types";
import type { Store } from "../data/store";
import { Sync } from "../data/sync";
import { addDays, fromIso, niceDate } from "./dates";
import { stepGoal, targetsFor } from "./food";
import { DOW_NAMES, findDay, findRemovedDay, isActiveDay, kindInfo, liftDays, splitDay, WEEK_ORDER } from "./program";
import {
  allPlan, changedRace, clearedRun, curZones, DIST_M, distMi, fitBasis, followRaces, goalRace, hms, isDist, keepPastRuns, migrateRunPlanToSplit, parseRaceTime, planFor, planLabel, racesAll, raceTimeHint, regenerate, resultDate,
  RUN_TYPE, runFitness, setRun, shiftRun, stepTxt, zoneTxt,
} from "./run";
import { allItems, liftEdit, liftKey, plannedKind, prefill, prefillText, PRIORITY, schemeTarget, sessionFor } from "./training";

const clone = <T>(x: T): T => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
export const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(fromIso(s).getTime());

/* what a change can touch: whole fields, or one key of a map */
const MAPS = ["split", "programs", "runPlan", "liftPlan", "races", "readyApplied"] as const;
const SETTINGS = ["targets", "proteinTarget", "stepTarget"] as const;
const WHOLE = ["runProfile", "genPlan"] as const;

export type Area = "run" | "lift" | "week" | "targets";
export interface Line { area: Area; label: string; from: string; to: string }
interface Patch { field: string; key?: string; before: unknown; after: unknown }
export interface Planned { ok: true; next: Doc; patch: Patch[]; lines: Line[] }
export type PlanResult = Planned | { ok: false; error: string };

/* stops the whole list: the message says what was wrong, in words the Coach can pass on */
class Refused extends Error {}
const refuse: (why: string) => never = (why) => { throw new Refused(why); };

/* ---------- checking and applying ---------- */
const ROLES: RunRole[] = ["quality", "easy", "long", "none"];
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const dayList = (db: Doc) => liftDays(db).map((k) => db.programs[k].name + " (" + k + ")").join(", ");

/* "3x8", "3 × 8-10", "3 x 45-60s" as the programs write it, or null */
export function cleanScheme(raw: unknown): string | null {
  const m = String(raw ?? "").trim().match(/^(\d{1,2})\s*[×x*]\s*(\d{1,3})(?:\s*[–-]\s*(\d{1,3}))?\s*(s|sec|seconds)?(?:\s*reps?)?$/i);
  if (!m || +m[1] < 1 || +m[1] > 12 || +m[2] < 1) return null;
  return m[1] + " × " + m[2] + (m[3] ? "–" + m[3] : "") + (m[4] ? "s" : "");
}
const weight = (x: unknown, name: string): number => {
  const n = Number(x);
  return isFinite(n) && n >= 0 && n <= 1500 ? Math.round(n * 100) / 100 : refuse("The weight for " + name + " has to be between 0 and 1500 lb.");
};
const exerciseName = (x: unknown): string => String(x ?? "").trim().slice(0, 60) || refuse("An exercise needs a name.");

function newItem(db: Doc, x: { name: unknown; scheme?: unknown; wt?: unknown; muscles?: ProgramItem["muscles"] }, ts: number): ProgramItem {
  const name = exerciseName(x.name), known = allItems(db).find((y) => liftKey(y.name) === liftKey(name));
  const scheme = x.scheme == null || x.scheme === "" ? known?.scheme || "3 × 10" : cleanScheme(x.scheme) ?? refuse("\"" + x.scheme + "\" isn't sets × reps. Write it like 3 × 8 or 3 × 8-10.");
  const item: ProgramItem = { name, scheme, wt: x.wt == null ? known?.wt ?? 0 : weight(x.wt, name) };
  if (x.wt != null) item.wtAt = ts;
  else if (!known || known.est) item.est = true; // no weight given and none set before: a guess until a set is logged
  const muscles = x.muscles?.length ? x.muscles : known?.muscles;
  if (muscles?.length) item.muscles = muscles.slice();
  return item;
}

function editProgram(db: Doc, id: string, edits: ProgramEdit[], ts: number) {
  if (!isActiveDay(db, id)) refuse("There is no lift day called \"" + id + "\". The days are " + dayList(db) + ".");
  if (!edits.length) refuse("No program changes were given.");
  const day = db.programs[id], items = day.items.map((x) => ({ ...x }));
  const at = (name: string) => items.findIndex((x) => liftKey(x.name) === liftKey(name));
  for (const e of edits) {
    const name = exerciseName(e.exercise), i = at(name);
    if (e.action === "add") {
      if (i >= 0) refuse(items[i].name + " is already in " + day.name + ".");
      items.push(newItem(db, { name, scheme: e.scheme, wt: e.wt, muscles: e.muscles }, ts));
      continue;
    }
    if (i < 0) refuse(name + " isn't in " + day.name + ". It has " + items.map((x) => x.name).join(", ") + ".");
    if (e.action === "remove") items.splice(i, 1);
    else if (e.action === "swap") {
      const next = exerciseName(e.with);
      if (at(next) >= 0) refuse(next + " is already in " + day.name + ".");
      items[i] = newItem(db, { name: next, scheme: e.scheme ?? items[i].scheme, wt: e.wt, muscles: e.muscles }, ts);
    } else if (e.action === "set") {
      if (e.scheme == null && e.wt == null && !e.muscles) refuse("Say what to change for " + items[i].name + ": sets, reps or weight.");
      const scheme = e.scheme == null ? items[i].scheme : cleanScheme(e.scheme) ?? refuse("\"" + e.scheme + "\" isn't sets × reps. Write it like 3 × 8 or 3 × 8-10.");
      if (scheme !== items[i].scheme) { items[i].scheme = scheme; items[i].schemeAt = ts; }
      if (e.wt != null) { items[i].wt = weight(e.wt, items[i].name); items[i].wtAt = ts; delete items[i].est; }
      if (e.muscles) items[i].muscles = e.muscles.slice();
    } else refuse("\"" + e.action + "\" isn't a program change. Use add, remove, swap or set.");
  }
  if (!items.length) refuse(day.name + " needs at least one exercise. Remove the whole day instead.");
  db.programs[id] = { ...day, items, ts };
}

function dayName(db: Doc, raw: unknown, except?: string): string {
  const name = String(raw ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
  if (!name) refuse("A lift day needs a name.");
  const clash = liftDays(db).find((k) => k !== except && db.programs[k].name.toLowerCase() === name.toLowerCase());
  return clash ? refuse("There is already a lift day called " + db.programs[clash].name + ".") : name;
}
function setSplit(db: Doc, dow: number, next: { lift?: DayKind | null; run?: RunRole }, ts: number) {
  if (!Number.isInteger(dow) || dow < 0 || dow > 6) refuse("That isn't a day of the week.");
  const cur = db.split[dow], run = next.run ?? cur.run;
  if (!ROLES.includes(run)) refuse("A run day is quality, easy, long or none.");
  let lift = next.lift === undefined ? cur.lift : next.lift;
  if (next.lift && next.lift !== "rest" && !isActiveDay(db, next.lift)) refuse("There is no lift day called \"" + next.lift + "\". The days are " + dayList(db) + ".");
  if (lift === "rest" && run !== "none") lift = null; // a run day isn't a rest day
  if (!lift && run === "none") lift = "rest";
  db.split[dow] = { lift, run, ts };
}
/* After a list of split changes: each new quality day notes the others it now shares the week with, so a second
 * one he chose can be told from a second one that two devices made between them. */
function noteQualityDays(a: Doc, b: Doc, ts: number) {
  const days = WEEK_ORDER.filter((d) => b.split[d].run === "quality");
  for (const d of days) {
    const quality = a.split[d].run === "quality" ? a.split[d].quality : { ts, with: days.filter((x) => x !== d) };
    if (quality) b.split[d].quality = quality;
  }
}
/* A new lift day, or one he had removed, back with its own exercises (or the ones given). A day he has is never
 * overwritten: it can only be put on a weekday. */
function addDay(db: Doc, c: Extract<Change, { op: "addDay" }>, ts: number): string {
  if (!Sync.LIFT_ID.test(c.id) || c.id === "rest" || c.id === "soccer") refuse("That lift day can't be created.");
  const active = isActiveDay(db, c.id) ? c.id : findDay(db, c.name);
  if (active) return c.items.length ? refuse(haveDay(db, active)) : active;
  const id = findRemovedDay(db, c.name) ?? c.id, old = has(db.programs, id) ? db.programs[id] : undefined;
  const name = dayName(db, old?.name ?? c.name, id), items = c.items.length ? c.items.map((x) => newItem(db, x, ts)) : old?.items || [];
  if (!items.length) refuse(name + " needs at least one exercise.");
  if (new Set(items.map((x) => liftKey(x.name))).size < items.length) refuse(name + " lists the same exercise twice.");
  db.programs[id] = { name, items, ...(old?.focus ? { focus: old.focus } : {}), ts };
  return id;
}
export const haveDay = (db: Doc, id: string) => "Already have " + db.programs[id].name + ". Use edit_program, or pick a different name.";

const LIMITS: Record<keyof Targets, [string, number, number]> = {
  cal: ["Calories", 1200, 6000], p: ["Protein", 50, 400], c: ["Carbs", 0, 900], f: ["Fat", 15, 300], fib: ["Fiber", 0, 120],
};
function setTargets(db: Doc, c: Extract<Change, { op: "targets" }>) {
  let any = false;
  for (const type of ["train", "rest"] as const) {
    const edit = c[type];
    if (!edit || !Object.values(edit).some((v) => v != null)) continue;
    const next = { ...targetsFor(db, type) };
    for (const key of Object.keys(LIMITS) as (keyof Targets)[]) {
      const v = edit[key];
      if (v == null) continue;
      const [label, lo, hi] = LIMITS[key], n = Number(v);
      if (!isFinite(n) || n < lo || n > hi) refuse(label + " has to be between " + lo + " and " + hi.toLocaleString("en-US") + ".");
      next[key] = Math.round(n);
      any = true;
    }
    db.settings.targets = { ...(db.settings.targets || {}), [type]: next };
    if (edit.p != null) db.settings.proteinTarget = next.p; // the Daily Stack and the protein-gap card follow it
  }
  if (c.steps != null) {
    const n = Number(c.steps);
    if (!isFinite(n) || n < 1000 || n > 50000) refuse("Steps have to be between 1,000 and 50,000.");
    db.settings.stepTarget = Math.round(n);
    any = true;
  }
  if (!any) refuse("No targets were given.");
}

const upcoming = (d: unknown, today: string, what = "That date"): string =>
  !isDate(d) ? refuse("Dates have to look like 2027-01-08.") : d < today ? refuse(what + " (" + d + ") is in the past.") : d;
function editRun(db: Doc, c: Extract<Change, { op: "run" }>, today: string) {
  const d = upcoming(c.date, today), cur = planFor(db, d);
  if (cur?.type === "race") refuse(niceDate(d) + " is a race (" + planLabel(cur) + "). Change the race instead.");
  const e = c.edit || {};
  if (e.type && (!has(RUN_TYPE, e.type) || e.type === "race")) refuse("\"" + e.type + "\" isn't a run type. Use easy, tempo, interval, long or shake.");
  if (e.mi != null && !(Number(e.mi) >= 0.5 && Number(e.mi) <= 40)) refuse("Miles have to be between 0.5 and 40.");
  if (c.skip || c.moveTo) {
    if (!cur) return refuse("There is no run planned on " + niceDate(d) + ".");
    if (c.skip) { setRun(db, d, { removed: true, skipped: true }); return; }
    const to = upcoming(c.moveTo, today);
    if (to === d) refuse("The run is already on " + niceDate(d) + ".");
    if (planFor(db, to)?.type === "race") refuse(niceDate(to) + " is race day.");
    shiftRun(db, d, to, { type: e.type, mi: e.mi, note: e.note });
    return;
  }
  if (e.type == null && e.mi == null && e.note == null && e.steps === undefined) refuse("Say what to change about the run on " + niceDate(d) + ".");
  if (!cur && e.mi == null) refuse("A new run on " + niceDate(d) + " needs miles.");
  // another kind of run, or another length, no longer fits the old workout's steps
  const reshaped = (e.type && e.type !== cur?.type) || (e.mi != null && e.mi !== cur?.mi);
  setRun(db, d, { ...e, mi: e.mi == null ? undefined : Number(e.mi), steps: e.steps !== undefined ? e.steps : reshaped ? null : cur?.steps ?? null });
}
function editLift(db: Doc, c: Extract<Change, { op: "lift" }>, today: string, ts: number) {
  const d = upcoming(c.date, today);
  if (db.log[d]?.exercises?.length || db.log[d]?.kind || db.log[d]?.finished) refuse("The session on " + niceDate(d) + " is already started.");
  if (c.kind && c.kind !== "rest" && !isActiveDay(db, c.kind)) refuse("There is no lift day called \"" + c.kind + "\". The days are " + dayList(db) + ".");
  const edit = { ...(liftEdit(db, d) || {}), ts };
  if (c.kind) edit.kind = c.kind;
  if (c.drop) edit.drop = Math.min(3, Math.max(1, Math.round(c.drop)));
  if (c.wt) edit.wt = { ...(edit.wt || {}), ...c.wt };
  db.liftPlan[d] = edit;
}
function rebuild(db: Doc, c: Extract<Change, { op: "rebuild" }>, strava: Strava, today: string) {
  const p = db.runProfile, x = c.input;
  if (!p) return refuse("There is no run plan to rebuild yet. He builds the first one with Build my plan on the Run tab.");
  const goalMi = distMi(goalRace(db, today, p.goalRace)?.dist || "26.2 mi");
  if (x.goalTime === "best") p.goalSec = null;
  else if (x.goalTime) p.goalSec = parseRaceTime(String(x.goalTime), goalMi) ?? refuse("\"" + x.goalTime + "\" isn't a goal time. Write it like " + raceTimeHint(goalMi) + ".");
  if (x.weeklyMi != null) p.weeklyMi = Number(x.weeklyMi) >= 3 && Number(x.weeklyMi) <= 100 ? Number(x.weeklyMi) : refuse("Weekly miles have to be between 3 and 100.");
  if (x.longMi != null) p.longMi = Number(x.longMi) >= 2 && Number(x.longMi) <= 26 ? Number(x.longMi) : refuse("The long run has to be between 2 and 26 miles.");
  if (x.push != null) p.push = !!x.push;
  if (x.resultDist || x.resultTime) {
    const m = DIST_M[String(x.resultDist)], sec = m ? parseRaceTime(String(x.resultTime), m / 1609.34) : null;
    if (!m || !sec) return refuse("A new result needs a distance (" + Object.keys(DIST_M).join(", ") + ") and a time.");
    p.ref = { m, sec, label: x.resultDist + " in " + x.resultTime, dist: x.resultDist, manual: true, date: resultDate(p, String(x.resultDist), sec, today) };
  }
  if (!regenerate(db, strava, today, { weeklyMi: x.weeklyMi != null, longMi: x.longMi != null })) refuse("There is no race ahead to build a plan to.");
}

/* The changes, applied to a copy of the document. Nothing is saved. */
export function planChanges(db: Doc, strava: Strava, today: string, changes: Change[]): PlanResult {
  const next = { ...db } as Doc;
  for (const f of [...MAPS, ...WHOLE, "settings"] as const) (next as any)[f] = clone(db[f]);
  const ts = Sync.stamp(db);
  let week = false, rebuilt = false, races = false;
  const splitChanges = () => {
    if (week) return;
    week = true;
    keepPastRuns(next, today);
    // two devices can each have set a long run: the one that already runs easy is written down as easy
    for (const d of WEEK_ORDER) if (db.split[d].run === "long" && splitDay(db, d).role !== "long") next.split[d] = { ...next.split[d], run: "easy", ts };
  };
  try {
    if (!changes.length) refuse("No changes were given.");
    for (const c of changes) {
      switch (c.op) {
        case "split": splitChanges(); setSplit(next, c.dow, c, ts); break;
        case "addDay": {
          const id = addDay(next, c, ts);
          if (c.dow != null) { splitChanges(); setSplit(next, c.dow, { lift: id }, ts); }
          break;
        }
        case "removeDay": {
          if (!isActiveDay(next, c.id)) refuse("There is no lift day called \"" + c.id + "\". The days are " + dayList(next) + ".");
          splitChanges();
          for (const d of WEEK_ORDER) if (next.split[d].lift === c.id) setSplit(next, d, { lift: null }, ts);
          for (const d of Object.keys(next.liftPlan)) if (d >= today && next.liftPlan[d]?.kind === c.id) next.liftPlan[d] = { cleared: true, ts };
          next.programs[c.id] = { ...next.programs[c.id], removed: true, ts };
          break;
        }
        case "renameDay":
          if (!isActiveDay(next, c.id)) refuse("There is no lift day called \"" + c.id + "\". The days are " + dayList(next) + ".");
          next.programs[c.id] = { ...next.programs[c.id], name: dayName(next, c.name, c.id), ts };
          break;
        case "program": editProgram(next, c.id, c.edits, ts); break;
        case "targets": setTargets(next, c); break;
        case "run": editRun(next, c, today); break;
        case "lift": editLift(next, c, today, ts); break;
        case "pace": {
          const fit = runFitness(next, strava), p = next.runProfile;
          if (!fit || !p) return refuse("There are no paces to adjust until the run plan is built.");
          const basis = fitBasis(fit), cur = p.paceAdj?.basis === basis ? p.paceAdj.s : 0;
          p.paceAdj = { s: Math.max(-20, Math.min(45, cur + c.s)), basis };
          break;
        }
        case "rebuild": rebuild(next, c, strava, today); rebuilt = true; break;
        case "race": {
          const known = racesAll(next).find((r) => r.name === c.name);
          if (!known && !c.change?.d) refuse("There is no race called \"" + c.name + "\". A new race needs a date.");
          if (c.change?.d !== undefined && !isDate(c.change.d)) refuse("Dates have to look like 2027-01-08.");
          if (c.change?.dist !== undefined && c.change.dist !== known?.dist && !isDist(c.change.dist)) refuse("A distance has to look like 10K, 13.1 mi or half marathon.");
          next.races[c.name] = changedRace(next, c.name, c.change);
          races = true;
          break;
        }
        default: refuse("That change isn't supported.");
      }
    }
    if (races && !rebuilt) followRaces(next, strava, today, goalRace(db, today)); // the race days in the plan move with the calendar
    if (week) {
      const long = WEEK_ORDER.filter((d) => next.split[d].run === "long");
      if (long.length > 1) refuse("The week can hold one long run. " + long.map((d) => DOW_NAMES[d]).join(" and ") + " are both set to long, so change one of them too.");
      noteQualityDays(db, next, ts);
      if (!rebuilt) migrateRunPlanToSplit(next, today, strava); // coming runs move to their new days
    }
  } catch (e) {
    if (e instanceof Refused) return { ok: false, error: e.message };
    throw e;
  }
  const patch = diff(db, next);
  const lines = describe(db, next, strava, today);
  if (!lines.length && !patch.some((p) => matters(db, next, p))) return { ok: false, error: "The plan already looks like that, so there is nothing to change." };
  return { ok: true, next, patch, lines: lines.length ? lines : [{ area: "week", label: "Plan details", from: "", to: "Updated" }] };
}
/* Does this part of the patch change anything he would see or that later steps read? Edit times and other
 * bookkeeping don't count, nor does writing down a run or a lift day the plan already has on that date. */
const BOOKKEEPING = new Set(["ts", "wtAt", "schemeAt", "builtAt", "kept", "roles", "quality", "edited"]);
const bare = (x: unknown) => JSON.parse(JSON.stringify(x ?? null, (k, v) => (BOOKKEEPING.has(k) ? undefined : v)));
function matters(a: Doc, b: Doc, p: Patch): boolean {
  const differ = (x: unknown, y: unknown) => !Sync.same(bare(x), bare(y));
  const run = (db: Doc) => { const r = planFor(db, p.key!); return r && [r.type, r.mi, r.note || "", r.steps?.length ? r.steps : null]; };
  if (p.field === "runPlan") return differ(run(a), run(b));
  if (p.field === "liftPlan") return differ(sessionFor(a, p.key!), sessionFor(b, p.key!));
  if (p.field === "split") return differ(splitDay(a, +p.key!), splitDay(b, +p.key!));
  return p.field !== "readyApplied" && differ(p.before, p.after);
}

function diff(a: Doc, b: Doc): Patch[] {
  const out: Patch[] = [], at = (o: any, k: string) => (o && has(o, k) ? o[k] : undefined);
  const add = (field: string, key: string | undefined, before: unknown, after: unknown) => { if (!Sync.same(clone(before), clone(after))) out.push({ field, key, before: clone(before), after: clone(after) }); };
  for (const f of MAPS) for (const k of new Set([...Object.keys(a[f] || {}), ...Object.keys(b[f] || {})])) add(f, k, at(a[f], k), at(b[f], k));
  for (const k of SETTINGS) add("settings", k, at(a.settings, k), at(b.settings, k));
  for (const f of WHOLE) add(f, undefined, a[f], b[f]);
  return out;
}

/* ---------- before and after, in plain words ---------- */
const itemText = (x: ProgramItem) => x.scheme + (x.wt ? " @ " + x.wt + " lb" : "");
const musclesText = (x: ProgramItem) => x.muscles?.map((m) => PRIORITY.find((p) => p.key === m)?.name ?? m).join(", ") || "Decided by its name";
const runText = (p: PlannedRun | null | undefined) => (p ? planLabel(p) : "No run");
const SHOWN_RUNS = 6;

export function describe(a: Doc, b: Doc, strava: Strava, today: string): Line[] {
  const out: Line[] = [];
  const line = (area: Area, label: string, from: string, to: string) => { if (from !== to) out.push({ area, label, from, to }); };
  for (const id of Object.keys(b.programs)) {
    const was = has(a.programs, id) && !a.programs[id].removed ? a.programs[id] : null, is = b.programs[id];
    if (!was && is.removed) continue;
    if (!was) { line("lift", (has(a.programs, id) ? "Lift day back: " : "New lift day: ") + is.name, "—", is.items.map((x) => x.name + " " + itemText(x)).join(", ")); continue; }
    if (is.removed) { line("lift", was.name + " day", "In your program", "Removed"); continue; }
    line("lift", "Lift day name", was.name, is.name);
    const left = was.items.filter((x) => !is.items.some((y) => liftKey(y.name) === liftKey(x.name)));
    for (const [i, y] of is.items.entries()) {
      const x = was.items.find((z) => liftKey(z.name) === liftKey(y.name));
      if (x) {
        const label = is.name + " · " + y.name, [from, to] = [itemText(x), itemText(y)];
        line("lift", label, from, to);
        line("lift", label + " counts toward", musclesText(x), musclesText(y));
        if (from !== to || y.wtAt === x.wtAt) continue;
        // the number in the program is the same, but the next session starts at it again instead of at his last sets
        const soon = (db: Doc, z: ProgramItem) => prefillText(db, { name: z.name, scheme: z.scheme, target: schemeTarget(z.scheme), done: 0 }, addDays(today, 1), id);
        const [now, then] = [soon(a, x), soon(b, y)];
        if (now !== then) line("lift", label + ", next session", now, then);
        else if (x.est && !y.est) line("lift", label, from + " (a guess)", to);
        continue;
      }
      // a swap keeps the place in the list, so it reads as one line
      const swapped = left.find((z) => was.items.indexOf(z) === i);
      if (swapped) left.splice(left.indexOf(swapped), 1);
      line("lift", is.name, swapped ? swapped.name + " " + itemText(swapped) : "—", y.name + " " + itemText(y));
    }
    for (const x of left) line("lift", is.name, x.name + " " + itemText(x), "Removed");
  }
  for (const d of WEEK_ORDER) line("week", "Every " + DOW_NAMES[d], splitDay(a, d).text, splitDay(b, d).text);

  const byDate = (db: Doc) => new Map(allPlan(db).filter((p) => p.d >= today).map((p) => [p.d, p]));
  const was = byDate(a), is = byDate(b), za = curZones(a, strava, today), zb = curZones(b, strava, today);
  const runLine = (d: string): Line => {
    const p = was.get(d), q = is.get(d), at = { area: "run" as const, label: niceDate(d) }, [from, to] = [runText(p), runText(q)];
    if (from !== to || !p || !q || Sync.same(clone(a.runPlan[d] ?? null), clone(b.runPlan[d] ?? null))) return { ...at, from, to };
    // an edit that keeps the type and miles: say what it does change
    if ((p.note || "") !== (q.note || "")) return { ...at, label: at.label + " note", from: p.note || "None", to: q.note || "None" };
    const steps = (x: PlannedRun, z: typeof za) => (x.steps?.length ? x.steps.map((s) => stepTxt(s, z)).join(", ") : "No set workout");
    return { ...at, label: at.label + " workout", from: steps(p, za), to: steps(q, zb) };
  };
  const runs: Line[] = [...new Set([...was.keys(), ...is.keys()])].sort().map(runLine).filter((x) => x.from !== x.to);
  out.push(...runs.slice(0, SHOWN_RUNS));
  if (runs.length > SHOWN_RUNS) out.push({ area: "run", label: "Later", from: "", to: (runs.length - SHOWN_RUNS) + " more runs change through " + runs[runs.length - 1].label });

  for (const d of Object.keys(b.liftPlan).filter((k) => !Sync.same(clone(a.liftPlan[k] ?? null), clone(b.liftPlan[k]))).sort()) {
    const ka = plannedKind(a, d), kb = plannedKind(b, d), name = (db: Doc, k: DayKind | null) => (k ? kindInfo(db, k).name : "No lifting");
    if (ka !== kb) { line("lift", niceDate(d), name(a, ka), name(b, kb)); continue; }
    const before = sessionFor(a, d).exercises;
    for (const x of sessionFor(b, d).exercises) {
      const y = before.find((z) => z.name === x.name);
      const load = (db: Doc, e: typeof x) => { const w = prefill(db, e, d, 0).wt; return e.scheme + (w ? " @ " + w + " lb" : ""); };
      if (y) line("lift", niceDate(d) + " · " + x.name, load(a, y), load(b, x));
    }
  }
  line("run", "Easy pace", zoneTxt("E", za), zoneTxt("E", zb));
  line("run", "Threshold pace", zoneTxt("T", za), zoneTxt("T", zb));
  if (a.runProfile && b.runProfile) {
    const [p, q] = [a.runProfile, b.runProfile], goal = (x: typeof p) => (x.goalSec ? hms(x.goalSec) : "Best effort");
    line("run", "Goal time", goal(p), goal(q));
    line("run", "Current weekly miles", p.weeklyMi + " mi", q.weeklyMi + " mi");
    line("run", "Longest recent run", p.longMi + " mi", q.longMi + " mi");
    line("run", "Build", p.push ? "Push" : "Steady", q.push ? "Push" : "Steady");
    line("run", "Paces based on", p.ref?.label || "Nothing yet", q.ref?.label || "Nothing yet");
  }

  const unit: [keyof Targets, string, string][] = [["cal", "Calories", " kcal"], ["p", "Protein", " g"], ["c", "Carbs", " g"], ["f", "Fat", " g"], ["fib", "Fiber", " g"]];
  for (const [key, label, u] of unit) {
    const [t0, t1, r0, r1] = [targetsFor(a, "train")[key], targetsFor(b, "train")[key], targetsFor(a, "rest")[key], targetsFor(b, "rest")[key]];
    if (t0 === r0 && t1 === r1) line("targets", label, t0 + u, t1 + u);
    else { line("targets", label + " (training day)", t0 + u, t1 + u); line("targets", label + " (rest day)", r0 + u, r1 + u); }
  }
  line("targets", "Daily steps", stepGoal(a).toLocaleString("en-US"), stepGoal(b).toLocaleString("en-US"));
  const raceText = (r?: Race) => (r ? [niceDate(r.d), r.dist, r.where, r.goal ? "goal race" : "", r.done ? "done" : "", r.result].filter(Boolean).join(" · ") : "Not on the calendar");
  const ra = racesAll(a), rb = racesAll(b);
  for (const name of new Set([...ra, ...rb].map((r) => r.name))) line("run", name, raceText(ra.find((r) => r.name === name)), raceText(rb.find((r) => r.name === name)));
  return out;
}

/* ---------- saving and undoing ---------- */
export interface Undo { label: string; patch: Patch[]; suggestion?: string; at: number }
/* pending: this device couldn't store it and the cloud hasn't confirmed it, so it is on this screen only */
export type Saved = { ok: true; lines: Line[]; undo: Undo; pending: boolean } | { ok: false; error: string };

function write(db: Doc, field: string, key: string | undefined, value: unknown) {
  const d = db as any;
  if (key === undefined) d[field] = value;
  else (d[field] ||= {})[key] = value;
}
const read = (db: Doc, p: Patch): unknown => { const f = (db as any)[p.field]; return p.key === undefined ? f : f && has(f, p.key) ? f[p.key] : undefined; };

/* Saves, and says whether it really is saved. On a device whose storage is full a change would be gone on the
 * next launch: with no cloud copy it is put back and reported as not saved, and with one it is "pending" until the
 * cloud confirms it (store.saved). Having sync set up is not a save. */
function commit(store: Store, apply: (db: Doc) => void, revert: (db: Doc) => void): "saved" | "pending" | "failed" {
  store.update(apply);
  if (store.saved) return "saved";
  if (store.connected()) return "pending";
  store.update(revert);
  return "failed";
}

/* Applies the changes and saves them. `suggestion` is the card this answers, marked accepted in the same save. */
export function applyChanges(store: Store, today: string, changes: Change[], label: string, suggestion?: string): Saved {
  const plan = planChanges(store.db, store.strava, today, changes);
  if (!plan.ok) return plan;
  const answer = suggestion ? { resolved: store.db.resolved[suggestion], stored: store.db.suggestions[suggestion]?.status } : null;
  const outcome = commit(store, (db) => {
    for (const p of plan.patch) write(db, p.field, p.key, clone(p.after));
    if (suggestion) answerSuggestion(db, suggestion, "accepted");
  }, (db) => {
    for (const p of plan.patch) if (p.before === undefined && p.key !== undefined) delete (db as any)[p.field]?.[p.key]; else write(db, p.field, p.key, clone(p.before));
    if (suggestion && answer) {
      if (answer.resolved) db.resolved[suggestion] = answer.resolved; else delete db.resolved[suggestion];
      if (answer.stored) db.suggestions[suggestion].status = answer.stored;
    }
  });
  if (outcome === "failed") return { ok: false, error: "This device couldn't save it: its storage is full." };
  return { ok: true, lines: plan.lines, undo: { label, patch: plan.patch, suggestion, at: Date.now() }, pending: outcome === "pending" };
}

/* Puts back what a change replaced. Merging never treats a missing value as a delete, so each old value is
 * written as a new edit: null where there was nothing ({cleared} for a run edit or a lift adjustment), and a day that
 * was added is marked removed.
 * Refuses when something it touched has changed since (another edit, or another device). */
export function undoChanges(store: Store, u: Undo): { ok: true } | { ok: false; error: string } {
  if (u.patch.some((p) => !Sync.same(clone(read(store.db, p)), p.after))) return { ok: false, error: "The plan has changed since then, so it can't be undone." };
  store.update((db) => {
    const ts = Sync.stamp(db);
    const isRun = (p: Patch) => p.field === "runPlan"; // last: what a cleared run says depends on the plan under it
    for (const p of [...u.patch.filter((x) => !isRun(x)), ...u.patch.filter(isRun)]) {
      let value = clone(p.before) as any;
      if (p.field === "programs") value = { ...(value ?? { ...(clone(p.after) as object), removed: true }), ts };
      else if (p.field === "split") value = { ...value, ts };
      else if (p.field === "liftPlan") value = value ? { ...value, ts } : { cleared: true, ts }; // dated, so an old copy elsewhere can't bring it back
      else if (p.field === "races" && (p.after as Partial<Race> | null)?.removed) value = { ...value, removed: false }; // a missing mark wouldn't take it off in a merge
      else if (isRun(p)) value =value && !value.cleared ? { ...value, ts } : clearedRun(db, p.key!, ts); // the same
      write(db, p.field, p.key, value === undefined ? null : value);
    }
    if (u.suggestion) answerSuggestion(db, u.suggestion, "open");
  });
  return { ok: true };
}

/* Several changes saved one after the other, as one undo: each value goes back to what it was before the first. */
export function joinUndos(list: Undo[]): Undo {
  const patch = new Map<string, Patch>();
  for (const p of list.flatMap((u) => u.patch)) {
    const key = p.field + "|" + (p.key ?? ""), first = patch.get(key);
    patch.set(key, first ? { ...p, before: first.before } : p);
  }
  return { label: [...new Set(list.map((u) => u.label))].join(", "), patch: [...patch.values()], suggestion: list.find((u) => u.suggestion)?.suggestion, at: list[list.length - 1].at };
}

/* Records his answer to a card. "open" takes an answer back. */
export function answerSuggestion(db: Doc, id: string, status: "accepted" | "dismissed" | "open") {
  const ts = Sync.stamp(db);
  db.resolved[id] = { status, ts };
  const s = db.suggestions[id];
  if (s) db.suggestions[id] = { ...s, status: status === "open" ? "pending" : status, ts };
}

/* the day's run type in the words the split uses, for a role picker */
export const ROLE_NAMES: [RunRole, string][] = [["none", "No run"], ["quality", "Quality run"], ["easy", "Easy run"], ["long", "Long run"]];
