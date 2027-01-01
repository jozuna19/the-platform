/* The Coach's plan tools, and the plan as the Coach is told it.
 *
 * A tool call never changes the plan by itself. By default it becomes a "Plan update suggested" card, the same
 * one the plan engine uses, and John accepts or dismisses it. Only when he told the Coach to make the change
 * right now (apply_now) is it applied straight away, with Undo. Either way the result says what really
 * happened, and `tell` is what the model gets back, so it can't claim a change that wasn't saved. */
import type { Change, Doc, NewExercise, PriorityMuscle, ProgramEdit, Race, RunRole, RunType } from "../data/types";
import type { Store } from "../data/store";
import { Sync } from "../data/sync";
import { suggestionsFor } from "./adapt";
import { applyChanges, haveDay, isDate, planChanges, type Line, type Undo } from "./changes";
import { addDays, dowOf, mondayOf } from "./dates";
import { stepGoal, targetsFor } from "./food";
import { DOW_NAMES, findDay, findRemovedDay, isLiftKind, kindInfo, liftDays, newDayId, programItems, splitDay, splitRunDays, splitText, WEEK_ORDER } from "./program";
import { curZones, paceFor, planDone, planFor, planLabel, splitRun, stepTxt, RUN_TYPE } from "./run";
import { liftKey, plannedKind, prefillText, PRIORITY, sessionFor } from "./training";

/* status: applied = changed and saved. pending = changed on this screen, but neither this device nor the cloud has
 * it yet. suggested = a card is waiting, nothing changed. error = not saved.
 * once: what to say instead as soon as the cloud confirms it (store.saved), when it wasn't saved at first. */
export interface ActionResult { status: "applied" | "pending" | "suggested" | "error" | "none"; note: string | null; tell: string; undo?: Undo; once?: Pick<ActionResult, "status" | "note" | "tell"> }
export const ON_SCREEN = "on this screen only until sync works";
/* `done` is how a saved change reads. Not saved yet, it says that instead, and keeps `done` for later. */
export const unlessPending = (pending: boolean, done: ActionResult, what: string): ActionResult => (!pending ? done : {
  status: "pending", note: "Not saved yet, " + ON_SCREEN + ": " + what, undo: done.undo, once: { status: done.status, note: done.note, tell: done.tell },
  tell: "NOT SAVED YET. This phone's storage is full and the cloud has not confirmed it, so it is " + ON_SCREEN + ": " + what + ". Tell him that. Do not say it is saved, changed or done.",
});

export const PLAN_TOOLS = [
  "edit_split", "edit_program", "add_training_day", "remove_training_day", "rename_training_day", "set_targets",
  "move_run", "skip_run", "edit_run", "edit_plan", "rebuild_plan", "edit_race",
] as const;
export const isPlanTool = (t: string) => (PLAN_TOOLS as readonly string[]).includes(t);

class BadInput extends Error {}
const bad: (why: string) => never = (why) => { throw new BadInput(why); };
const num = (x: unknown): number | undefined => (x == null || x === "" ? undefined : isFinite(Number(x)) ? Number(x) : bad("\"" + x + "\" isn't a number."));

function weekday(x: unknown): number {
  const i = DOW_NAMES.findIndex((d) => d.toLowerCase() === String(x ?? "").trim().slice(0, 3).toLowerCase());
  return i < 0 ? bad("\"" + x + "\" isn't a weekday. Use Mon, Tue, Wed, Thu, Fri, Sat or Sun.") : i;
}
const ROLE_WORDS: Record<string, RunRole> = {
  quality: "quality", tempo: "quality", workout: "quality", interval: "quality", intervals: "quality", speed: "quality",
  easy: "easy", long: "long", none: "none", rest: "none", off: "none",
};
const role = (x: unknown): RunRole => ROLE_WORDS[String(x).toLowerCase().replace(/\s*run$/, "")] ?? bad("\"" + x + "\" isn't a run role. Use quality, easy, long or none.");
const dayOf = (db: Doc, x: unknown) => findDay(db, x) ?? bad("There is no lift day called \"" + x + "\". He has " + liftDays(db).map((k) => db.programs[k].name).join(", ") + ".");
const muscles = (x: unknown): PriorityMuscle[] | undefined => {
  if (!Array.isArray(x)) return undefined;
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
  const out = PRIORITY.filter((p) => x.some((m) => plain(String(m)) === plain(p.key) || plain(String(m)) === plain(p.name))).map((p) => p.key);
  return out.length ? out : undefined;
};
/* sets and reps as the tools send them, onto the scheme already there; undefined when neither is given */
function scheme(x: { sets?: unknown; reps?: unknown }, current = "3 × 10"): string | undefined {
  if (x.sets == null && x.reps == null) return undefined;
  const [sets, reps] = current.split("×").map((s) => s.trim());
  return (x.sets ?? sets) + " × " + (x.reps ?? reps);
}
const list = (x: unknown, what: string): any[] => (Array.isArray(x) && x.length ? x : bad("No " + what + " were given."));

interface Request { title: string; changes: Change[]; extra?: string }

/* one tool call as plan changes; throws BadInput with words the Coach can pass on. sayso.ts judges these same
 * changes, so what John allowed and what gets applied can't be read two ways. */
export function toChanges(db: Doc, tool: string, input: any): Request {
  switch (tool) {
    case "edit_split":
      return {
        title: "Weekly split",
        changes: list(input.changes, "days").map((c) => {
          const change: Change = { op: "split", dow: weekday(c?.weekday) };
          if (c.lift !== undefined) change.lift = c.lift === null || /^(none|run|)$/i.test(String(c.lift).trim()) ? null : /^(rest|off)$/i.test(String(c.lift).trim()) ? "rest" : dayOf(db, c.lift);
          if (c.run !== undefined) change.run = c.run === null ? "none" : role(c.run);
          return change.lift === undefined && change.run === undefined ? bad("Say what " + DOW_NAMES[change.dow] + " should be: a lift day, a run, or both.") : change;
        }),
      };
    case "edit_program": {
      const id = dayOf(db, input.day), items = programItems(db, id);
      const edits: ProgramEdit[] = list(input.changes, "program changes").map((c) => {
        const current = items.find((x) => liftKey(x.name) === liftKey(String(c?.exercise ?? "")))?.scheme; // "squat" is his Back Squat
        return { action: c?.action, exercise: c?.exercise, with: c?.with, scheme: scheme(c || {}, current), wt: num(c?.weight), muscles: muscles(c?.muscles) };
      });
      return { title: db.programs[id].name + " program", changes: [{ op: "program", id, edits }] };
    }
    case "add_training_day": {
      const name = String(input.name ?? "").trim() || bad("The new lift day needs a name.");
      const known = findDay(db, name), gone = known ? null : findRemovedDay(db, name), items: NewExercise[] = (Array.isArray(input.exercises) ? input.exercises : [])
        .map((x: any) => ({ name: String(x?.name ?? ""), scheme: scheme(x || {}), wt: num(x?.weight), muscles: muscles(x?.muscles) }));
      if (known && items.length) bad(haveDay(db, known) + " To put it on a weekday, use edit_split.");
      if (!items.length && !known && !gone) bad("The new lift day needs at least one exercise.");
      const dow = input.weekday == null || input.weekday === "" ? undefined : weekday(input.weekday), id = known ?? gone ?? newDayId(db, name);
      const called = known || gone ? db.programs[id].name : name;
      const changes: Change[] = [{ op: "addDay", id, name: called, items, dow }];
      if (input.run != null) changes.push({ op: "split", dow: dow ?? bad("A run needs a weekday."), run: role(input.run) });
      return { title: (known ? "Lift day: " : gone ? "Bring back " : "New lift day: ") + called + (dow === undefined ? "" : " on " + DOW_NAMES[dow]), changes };
    }
    case "remove_training_day": { const id = dayOf(db, input.day); return { title: "Remove " + db.programs[id].name + " day", changes: [{ op: "removeDay", id }] }; }
    case "rename_training_day": {
      const id = dayOf(db, input.day), name = String(input.name ?? "");
      return { title: "Rename " + db.programs[id].name + " to " + name, changes: [{ op: "renameDay", id, name }] };
    }
    case "set_targets": {
      const t = { cal: num(input.calories), p: num(input.protein), c: num(input.carbs), f: num(input.fat), fib: num(input.fiber) };
      const given = Object.fromEntries(Object.entries(t).filter(([, v]) => v !== undefined)), day = String(input.day_type || "both");
      const change: Change = { op: "targets", steps: num(input.steps) };
      if (Object.keys(given).length) { if (day !== "rest") change.train = given; if (day !== "train") change.rest = given; }
      return { title: "Daily targets", changes: [change] };
    }
    case "move_run": return { title: "Move a run", changes: [{ op: "run", date: input.from, moveTo: input.to ?? "" }] };
    case "skip_run": return { title: "Skip a run", changes: [{ op: "run", date: input.date, skip: true }] };
    case "edit_run":
      return { title: "Change a run", changes: [{ op: "run", date: input.date, edit: { type: input.type, mi: num(input.miles), note: input.note } }] };
    case "edit_plan":
      return {
        title: "Run plan",
        changes: list(input.changes, "runs").map((c): Change => {
          const edit = { type: c?.type as RunType | undefined, mi: num(c?.mi), note: c?.note };
          return c?.remove ? { op: "run", date: c.date, skip: true } : c?.moveTo ? { op: "run", date: c.date, moveTo: c.moveTo, edit } : { op: "run", date: c?.date, edit };
        }),
      };
    case "rebuild_plan": {
      // which days are for running is the split's to say; asking for others here is not applied, and he is told
      const days = splitRunDays(db), at = (r: RunRole) => days.find((d) => d.role === r)?.dow;
      const asked = Array.isArray(input.runDays) ? input.runDays.map(weekday) : [];
      const refused = (asked.length > 0 && (asked.length !== days.length || days.some((d) => !asked.includes(d.dow))))
        || (!!input.longDay && weekday(input.longDay) !== at("long")) || (!!input.workoutDay && weekday(input.workoutDay) !== at("quality"));
      return {
        title: "Rebuild the run plan",
        changes: [{ op: "rebuild", input: { goalTime: input.goalTime, weeklyMi: num(input.weeklyMi), longMi: num(input.longMi), push: input.push == null ? undefined : !!input.push, resultDist: input.resultDist, resultTime: input.resultTime } }],
        extra: refused ? "run days stay on the weekly split: " + days.map((d) => DOW_NAMES[d.dow] + " " + d.role).join(", ") + " (edit_split changes those)" : undefined,
      };
    }
    case "edit_race": {
      const name = String(input.name ?? "").trim() || bad("Which race?");
      if (input.remove) return { title: "Remove " + name, changes: [{ op: "race", name, change: null }] };
      const change: Partial<Race> = {};
      if (input.date) change.d = input.date;
      if (input.where) change.where = input.where;
      if (input.dist) change.dist = input.dist;
      if (input.goal != null) change.goal = !!input.goal;
      if (input.done != null) change.done = !!input.done;
      if (input.result) change.result = input.result;
      return { title: name, changes: [{ op: "race", name, change }] };
    }
  }
  return bad("That tool isn't supported.");
}

const lineText = (x: Line) => x.label + ": " + (x.from ? x.from + " → " : "") + x.to;
export const linesText = (lines: Line[]) => lines.map(lineText).join("; ");
/* 32-bit FNV-1a of a value's JSON */
export function fingerprint(x: unknown): string {
  let h = 2166136261;
  for (const c of JSON.stringify(x)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return h.toString(36);
}
/* the same changes proposed in the same week are the same suggestion, on any device */
const suggestionId = (changes: Change[], today: string) => "coach:" + fingerprint(changes) + ":" + mondayOf(today);

/* Runs one plan tool. Suggests by default; applies only with apply_now: true. */
export function planAction(store: Store, today: string, tool: string, input: any): ActionResult {
  const failed = (why: string): ActionResult => ({ status: "error", note: "Not saved: " + why, tell: "NOT SAVED. Nothing changed. Reason: " + why + " Tell him it did not go through, or fix the input and call the tool again." });
  let req: Request;
  try { req = toChanges(store.db, tool, input || {}); }
  catch (e) { if (e instanceof BadInput) return failed(e.message); throw e; }
  const extra = req.extra ? " · " + req.extra : "";

  if (input?.apply_now === true) {
    const saved = applyChanges(store, today, req.changes, req.title);
    if (!saved.ok) return failed(saved.error);
    return unlessPending(saved.pending, { status: "applied", note: "✓ " + req.title + " · " + linesText(saved.lines) + extra, tell: "SAVED. The app now shows: " + linesText(saved.lines) + "." + (req.extra ? " Note: " + req.extra + "." : "") + " Confirm exactly this. He can tap Undo.", undo: saved.undo }, req.title + " · " + linesText(saved.lines) + extra);
  }
  const plan = planChanges(store.db, store.strava, today, req.changes);
  if (!plan.ok) return failed(plan.error);
  const id = suggestionId(req.changes, today), before = store.db.suggestions[id], answer = store.db.resolved[id]?.status;
  if (answer === "dismissed") {
    return { status: "error", note: null, tell: "NOT APPLIED, and no card was shown: he already dismissed this exact change this week. Don't push it. If his last message clearly asks for it now, call the tool again with apply_now true." };
  }
  store.update((db) => {
    const ts = Sync.stamp(db);
    db.suggestions[id] = { title: req.title, reason: String(input?.reason || "").trim().slice(0, 240) || "Rocky suggested this in your chat.", changes: req.changes, created: today, status: "pending", ts };
    if (answer) db.resolved[id] = { status: "open", ts }; // accepted before, then changed back: ask again
  });
  const kept = store.saved;
  if (!kept && !store.connected()) {
    store.update((db) => { if (before) db.suggestions[id] = before; else delete db.suggestions[id]; });
    return failed("this device's storage is full.");
  }
  const card: ActionResult = {
    status: "suggested", note: "Plan update suggested · " + req.title + extra + " · not applied until you accept it",
    tell: "NOT APPLIED YET. A \"Plan update suggested\" card is waiting for him: " + linesText(plan.lines) + "." + (req.extra ? " Note: " + req.extra + "." : "") + " Say you suggested it and he can accept it on the card. Do not say it is changed, moved, updated or done.",
  };
  if (kept) return card;
  return { ...card, note: card.note + " (the card is " + ON_SCREEN + ")", tell: card.tell + " This phone's storage is full, so the card itself is " + ON_SCREEN + ": tell him that too.", once: card };
}
/* The id a card for this tool call would have, or null when the call can't be read: the same change proposed
 * again is the card he is already looking at. */
export function cardFor(db: Doc, today: string, tool: string, input: any): string | null {
  try { return suggestionId(toChanges(db, tool, input || {}).changes, today); } catch { return null; }
}

/* ---------- what the Coach is told about the plan ---------- */
const load = (wt: number) => (wt ? " @ " + wt + " lb" : "");
/* The next seven days exactly as the app shows them, from the stored split, programs and run plan, each lift at the
 * weight and reps the set logger opens with. The Coach quotes these numbers; it never works out its own. */
export function next7Days(store: Store, today: string) {
  const { db, strava } = store, zones = curZones(db, strava, today);
  return Array.from({ length: 7 }, (_, i) => {
    const k = addDays(today, i), kind = plannedKind(db, k), p = planFor(db, k), open = splitRun(db, k), session = sessionFor(db, k);
    return {
      date: k, weekday: DOW_NAMES[dowOf(k)],
      lift: kind ? kindInfo(db, kind).name : null,
      exercises: isLiftKind(db, kind) ? session.exercises.map((x) => x.name + " " + prefillText(db, x, k) + (x.done ? " (" + x.done + " of " + x.target + " sets done)" : "")) : undefined,
      run: p ? {
        type: p.type, miles: p.mi, label: planLabel(p), pace: paceFor(p, zones), note: p.note || undefined,
        steps: p.steps?.length ? p.steps.map((s) => stepTxt(s, zones)) : undefined, done: !!planDone(strava, p),
      } : open ? { type: open, label: RUN_TYPE[open].n, note: "a run day in the split, no miles set" } : null,
    };
  });
}
export function planContext(store: Store, today: string) {
  const db = store.db, on = (k: string) => WEEK_ORDER.filter((d) => splitDay(db, d).lift === k).map((d) => DOW_NAMES[d]);
  const t = (type: "train" | "rest") => { const x = targetsFor(db, type); return { calories: x.cal, protein: x.p, carbs: x.c, fat: x.f, fiber: x.fib }; };
  return {
    weeklySplit: splitText(db),
    next7Days: next7Days(store, today),
    trainingDays: liftDays(db).map((k) => ({ name: db.programs[k].name, id: k, weekdays: on(k), exercises: programItems(db, k).map((x) => x.name + " " + x.scheme + load(x.wt)) })),
    targets: { trainingDay: t("train"), restDay: t("rest"), steps: stepGoal(db) },
    pendingSuggestions: suggestionsFor(store, today).map((s) => ({ title: s.title, from: s.src === "coach" ? "you" : "the plan engine", why: s.reason, ...(s.warning ? { wouldChange: "nothing", status: "a warning on his screen, with nothing to accept" } : { wouldChange: linesText(s.lines), status: "waiting for him, not applied" }) })),
  };
}
export { isDate };
