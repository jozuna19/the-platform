import type { DayKind, DayLog, Doc, Exercise, Lift, LiftPlanEdit, PriorityMuscle, ProgramItem } from "../data/types";
import type { Store } from "../data/store";
import { Sync } from "../data/sync";
import { dowOf, weekOf } from "./dates";
import { allItems, isDayKind, isLiftKind, kindInfo, programItems, splitDay } from "./program";

export type { PriorityMuscle } from "../data/types";
export * from "./program";

export const LIBRARY: Record<string, string[]> = {
  upper: ["Bench", "Incline DB Press", "Overhead Press", "Barbell Row", "Chest-Supported Row", "Lat Pulldown", "Pull-up", "Seated Cable Row", "Lateral Raise", "Rear Delt Fly", "Face Pull", "Biceps Curl", "Hammer Curl", "Triceps Pushdown", "Overhead Triceps Ext", "Dip", "Cable Fly"],
  lower: ["Back Squat", "Front Squat", "Leg Press", "Heavy DB RDL", "Romanian Deadlift", "Trap-Bar Deadlift", "Split Squat", "Walking Lunge", "Bulgarian Split Squat", "Leg Curl", "Leg Extension", "Hip Thrust", "Standing Calf Raise", "Seated Calf Raise", "Hack Squat"],
  arms: ["Overhead Press", "Arnold Press", "Lateral Raise", "Rear Delt Fly", "Face Pull", "Upright Row", "Shrug", "Biceps Curl", "Hammer Curl", "Preacher Curl", "Incline DB Curl", "Triceps Pushdown", "Overhead Triceps Ext", "Skull Crusher", "Dip"],
  core: ["Plank", "Hanging Leg Raise", "Cable Crunch", "Ab Wheel", "Russian Twist", "Back Extension"],
};

/* the old fixed weekday split, only used to label days logged before kinds existed */
const LEGACY_KIND: Record<number, DayKind> = { 0: "legs", 2: "push", 3: "soccer", 5: "pull" };

export const schemeTarget = (scheme: string) => { const n = parseInt(scheme, 10); return isNaN(n) ? 1 : n; };
export function parseScheme(scheme = "") {
  const m = scheme.match(/(\d+)\s*[×x]\s*(\d+)(?:\s*[–-]\s*(\d+))?\s*(s\b)?/i);
  return m ? { sets: +m[1], reps: +m[2], hi: m[3] ? +m[3] : undefined, timed: !!m[4] } : { sets: schemeTarget(scheme), reps: 10, hi: undefined, timed: false };
}

export const liftKey = (name: string) => Sync.liftName(name); // in sync.js: the merge matches sets to cards by it too

/* the kind he chose (or, for old logs, the legacy weekday label) */
export function chosenKind(db: Doc, k: string): DayKind | null {
  const e = db.log[k];
  if (!e) return null;
  if (isDayKind(db, e.kind)) return e.kind; // an unknown kind is ignored, as if none was chosen
  const legacy = LEGACY_KIND[dowOf(k)] ?? null;
  // logged exercises make it a lifting day, whatever the old weekday label said
  if (e.exercises?.length || e.sets) return isLiftKind(db, legacy) ? legacy : "full";
  if (e.done || e.finished) return legacy;
  return null;
}
/* a date's accepted lift adjustment; one that was taken back is none at all */
export function liftEdit(db: Doc, k: string): LiftPlanEdit {
  const e = db.liftPlan[k];
  return e && !e.cleared ? e : null;
}
/* what the plan has for the day before he picks anything: an accepted one-day change, else the weekly split */
export function suggestedKind(db: Doc, k: string): DayKind | null {
  const moved = liftEdit(db, k)?.kind;
  return moved && isDayKind(db, moved) ? moved : splitDay(db, dowOf(k)).lift;
}
export const plannedKind = (db: Doc, k: string): DayKind | null => chosenKind(db, k) ?? suggestedKind(db, k);

export function isDayDone(db: Doc, k: string): boolean {
  const kind = chosenKind(db, k);
  if (!kind || kind === "rest") return false;
  const e = db.log[k];
  if (!e) return false;
  if (kindInfo(db, kind).cardio) return !!e.done;
  if (e.finished) return true;
  if (!e.exercises?.length) return false;
  return e.exercises.every((x) => (x.done || 0) >= (x.target || 0));
}

export function lastSessionOf(db: Doc, kind: DayKind, before: string) {
  const keys = Object.keys(db.log).filter((d) => d < before && chosenKind(db, d) === kind && db.log[d].exercises?.length).sort();
  const k = keys[keys.length - 1];
  return k ? { d: k, exercises: db.log[k].exercises! } : null;
}

const removedFromDay = (db: Doc, k: string) => Object.keys(db.meta.deleted || {}).some((x) => x.startsWith(`log.${k}.exercises|`));

/* very old shape: {sets:{i:count}} against the template of the day */
function fromSets(db: Doc, k: string, e: DayLog): Exercise[] {
  const tpl = Sync.DEFAULT_PROGRAMS[chosenKind(db, k) as DayKind]?.items || []; // counts by position: the program as it was then
  return tpl.map((x, i) => ({ name: x.name, scheme: x.scheme, target: schemeTarget(x.scheme), done: e.sets?.[i] || 0 }));
}

export interface Session { kind: DayKind | null; exercises: Exercise[]; draft: boolean; finished: boolean }
/* What Train shows for a day. A draft is the program, not yet written anywhere: looking never changes data. */
export function sessionFor(db: Doc, k: string): Session {
  const kind = plannedKind(db, k);
  const e = db.log[k];
  const finished = !!e?.finished;
  if (!isLiftKind(db, kind)) return { kind, exercises: [], draft: false, finished };
  if (e?.exercises?.length) return { kind, exercises: e.exercises, draft: false, finished };
  if (e?.sets) return { kind, exercises: fromSets(db, k, e), draft: false, finished };
  if (finished || removedFromDay(db, k)) return { kind, exercises: [], draft: false, finished };
  return { kind, exercises: draftFor(db, k, kind), draft: true, finished };
}
/* The day's program, with that date's accepted adjustment: fewer sets, or a planned weight. The adjustment is
 * for the day the plan had; if he picks another type it doesn't apply. */
function draftFor(db: Doc, k: string, kind: DayKind): Exercise[] {
  const adj = kind === suggestedKind(db, k) ? liftEdit(db, k) : null;
  return programItems(db, kind).map((x) => {
    const sets = schemeTarget(x.scheme), target = adj?.drop ? Math.max(1, sets - adj.drop) : sets;
    const ex: Exercise = { name: x.name, scheme: target === sets ? x.scheme : x.scheme.replace(/^\s*\d+/, String(target)), target, done: 0 };
    const wt = adj?.wt?.[x.name];
    if (typeof wt === "number") ex.wt = wt;
    return ex;
  });
}

/* writes the draft session into the document, ready to be edited */
export function materialize(store: Store, k: string): DayLog & { exercises: Exercise[] } {
  const db = store.db;
  const s = sessionFor(db, k);
  const e = (db.log[k] ||= {});
  if (!e.kind && isLiftKind(db, s.kind)) e.kind = s.kind;
  if (!e.exercises?.length) {
    const stamp = store.stamp();
    e.exercises = s.draft ? s.exercises.map((x) => ({ ...x, ts: stamp })) : s.exercises;
    delete e.sets;
  }
  if (e.finished === undefined) e.finished = false;
  return e as DayLog & { exercises: Exercise[] };
}
const findExercise = (list: Exercise[], name: string) => list.find((x) => x.name.toLowerCase() === name.toLowerCase());

export const setsOn = (db: Doc, name: string, d: string): Lift[] =>
  db.lifts.filter((x) => x.d === d && liftKey(x.lift) === liftKey(name)).sort((a, b) => (a.ts || 0) - (b.ts || 0));

/* Warm-ups are logged like any set but count toward nothing: every number worked out from sets starts from these. */
export const workingLifts = (db: Doc): Lift[] => db.lifts.filter((x) => !x.warm);
export const workingSetsOn = (db: Doc, name: string, d: string): Lift[] => setsOn(db, name, d).filter((x) => !x.warm);
/* The sets of a day that belong to the card `name`. Two cards can be one exercise under two names (Squat and Back
 * Squat), and then each set is its own card's, as in setsOfCard in sync.js. A name without a card that day takes every
 * set of the exercise. */
function setsOfCard(db: Doc, name: string, d: string): Lift[] {
  const card = findExercise(db.log[d]?.exercises || [], name), sets = setsOn(db, name, d);
  return card ? sets.filter((x) => cardOf(db, x) === card) : sets;
}
export const warmupsOn = (db: Doc, name: string, d: string): Lift[] => setsOfCard(db, name, d).filter((x) => x.warm);

/* the working sets of the last session before a day; a day with only warm-ups isn't one */
export function lastSets(db: Doc, name: string, before: string): { d: string; sets: Lift[] } | null {
  let d = "";
  for (const x of db.lifts) if (!x.warm && x.d < before && x.d > d && liftKey(x.lift) === liftKey(name)) d = x.d;
  return d ? { d, sets: workingSetsOn(db, name, d) } : null;
}

/* The last session before a day that says how the card `name` went: its own working sets, and the card that asked for
 * them. A day where that card was there but nothing was logged on it is passed over. On a day without that card the
 * exercise's history still counts, but only the sets of one card of it, the one he logged last. */
export function lastCardSets(db: Doc, name: string, before: string): { sets: Lift[]; card?: Exercise } | null {
  const days = new Set(workingLifts(db).filter((x) => x.reps > 0 && x.d < before && liftKey(x.lift) === liftKey(name)).map((x) => x.d));
  for (const d of [...days].sort().reverse()) {
    const sets = setsOfCard(db, name, d).filter((x) => !x.warm && x.reps > 0);
    if (!sets.length) continue;
    const card = cardOf(db, sets[sets.length - 1]);
    return { sets: sets.filter((x) => cardOf(db, x) === card), card };
  }
  return null;
}

export interface Prefill { wt: number; reps: number; source: "today" | "last" | "program" | "estimate" | "none" }
/* a set that counts toward pre-filling: not a warm-up, at least one rep, at a readable, non-negative weight */
const isWorking = (x: Lift) => !x.warm && x.reps > 0 && typeof x.wt === "number" && isFinite(x.wt) && x.wt >= 0;
/* What the logger (and set row i, 0-based) starts at, so logging the next set is one tap:
 * 1. today's most recent working set of this exercise (whichever device or form logged it: the logger
 *    always reads the current document, so a set that arrives in a sync counts straight away),
 * 2. else a weight the plan set for this day, or set in the program since that exercise was last done,
 * 3. else the same set of the most recent earlier session (its last set when today runs longer), at the
 *    scheme's reps when the program changed them since,
 * 4. else the program's starting load (an estimate when marked est), at the scheme's reps,
 * 5. else nothing known: 0 lb at the scheme's reps.
 * Names match through liftKey, so an exercise added mid-session as "Squat" picks up "Back Squat" history.
 * `kind` is the lift day the exercise belongs to: the one planned for k unless the caller asks about another. */
export function prefill(db: Doc, ex: Exercise, k: string, i: number, kind = plannedKind(db, k)): Prefill {
  const scheme = parseScheme(ex.scheme);
  const today = setsOn(db, ex.name, k).filter(isWorking);
  const prev = today[today.length - 1];
  if (prev) return { wt: prev.wt, reps: prev.reps, source: "today" };
  const last = lastSets(db, ex.name, k);
  const earlier = last ? last.sets.filter(isWorking) : [];
  const before = earlier[Math.min(Math.max(0, i), earlier.length - 1)];
  const named = (x: ProgramItem) => liftKey(x.name) === liftKey(ex.name);
  const own = programItems(db, kind).find(named); // this day's own numbers before another day's
  const item = own ?? allItems(db).find(named);
  if (typeof ex.wt === "number") return { wt: ex.wt, reps: scheme.reps, source: "program" };
  if (before) {
    const at = Math.max(0, ...earlier.map((x) => x.ts || 0)); // when he lifted it: fixing a typo later (rev) isn't a newer session
    if (own?.wtAt && own.wtAt > at) return { wt: own.wt, reps: scheme.reps, source: "program" };
    return { wt: before.wt, reps: own?.schemeAt && own.schemeAt > at ? scheme.reps : before.reps, source: "last" };
  }
  if (item) return { wt: item.wt, reps: scheme.reps, source: item.est ? "estimate" : "program" };
  return { wt: 0, reps: scheme.reps, source: "none" };
}
/* The sets still to do, as the logger will offer them: "3 × 6 @ 275 lb", or "2 × 6 @ 185 lb, 2 × 5 @ 185 lb" when
 * they differ. The rep range is shown while the logger starts at its low end. */
export function prefillText(db: Doc, ex: Exercise, k: string, kind = plannedKind(db, k)): string {
  const scheme = parseScheme(ex.scheme), load = (wt: number) => (wt ? " @ " + wt + " lb" : "");
  const first = Math.min(ex.done || 0, Math.max(0, ex.target - 1)), groups: { n: number; wt: number; reps: number }[] = [];
  for (let i = first; i < Math.max(ex.target, first + 1); i++) {
    const { wt, reps } = prefill(db, ex, k, i, kind), last = groups[groups.length - 1];
    if (last && last.wt === wt && last.reps === reps) last.n++; else groups.push({ n: 1, wt, reps });
  }
  const unit = scheme.timed ? "s" : "", [g] = groups;
  if (groups.length > 1) return groups.map((x) => x.n + " × " + x.reps + unit + load(x.wt)).join(", ");
  return (!ex.scheme ? ex.target + " sets" : g.reps === scheme.reps ? ex.scheme.replace(/^\s*\d+/, String(ex.target)) : ex.target + " × " + g.reps + unit) + load(g.wt);
}

export function bestWeight(db: Doc, name: string): number | null {
  let best: number | null = null;
  for (const x of db.lifts) if (!x.warm && liftKey(x.lift) === liftKey(name) && (best === null || x.wt > best)) best = x.wt;
  return best;
}

/* The working sets an exercise's done count stands for, oldest first: the ones its card logged (they carry an
 * id), or, for older logs, every lift of that name that day when that is not more than were ticked. */
export function loggedSets(db: Doc, k: string, ex: Exercise): Lift[] {
  const all = setsOfCard(db, ex.name, k).filter((x) => !x.warm);
  if (all.length <= (ex.done || 0)) return all;
  return all.filter((x) => x.id);
}

const newSetId = () => "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
/* a second tap on LOG SET this soon after the first is the same tap */
export const DOUBLE_TAP_MS = 700;
const lastLog = new WeakMap<object, Map<string, number>>();

/* what a set can be marked with: a warm-up, and how hard it was (RPE, null for not recorded) */
export interface SetMarks { warm?: boolean; rpe?: number | null }
/* the RPE choices, hardest first: 10, 9.5, ... 1 */
export const RPES = Array.from({ length: 19 }, (_, i) => 10 - i / 2);
const marked = (x: Lift, warm: boolean, rpe: number | null): Lift => {
  const { warm: _w, rpe: _r, counted, ...set } = x;
  return { ...set, ...(warm ? { warm: true as const, ...(counted ? { counted } : {}) } : {}), ...(rpe !== null && RPES.includes(rpe) ? { rpe } : {}) };
};

/* A set logged without a card (the Strength log). Not tied to a card, so it has no id.
 * invalid: the weight or reps can't be a set (the same rule as editing one), so nothing was saved. */
export function logLoose(store: Store, k: string, lift: string, wt: number, reps: number, marks: SetMarks = {}): { pr: boolean; invalid?: boolean } {
  if (!validSet(wt, reps)) return { pr: false, invalid: true };
  const best = bestWeight(store.db, lift);
  store.db.lifts.push(marked({ lift, wt, reps, d: k, ts: store.stamp() }, !!marks.warm, marks.rpe ?? null));
  store.save();
  return { pr: !marks.warm && best !== null && wt > best };
}

/* A warm-up is logged on the card but isn't one of its sets: done and the target stay as they are. */
export function logSet(store: Store, k: string, name: string, wt: number, reps: number, now = Date.now(), marks: SetMarks = {}): { pr: boolean; ignored?: boolean; invalid?: boolean } {
  if (!validSet(wt, reps)) return { pr: false, invalid: true };
  const seen = lastLog.get(store) || new Map<string, number>();
  lastLog.set(store, seen);
  const tap = k + "|" + liftKey(name);
  const prev = seen.get(tap);
  if (prev !== undefined && now - prev >= 0 && now - prev < DOUBLE_TAP_MS) return { pr: false, ignored: true };
  const e = materialize(store, k);
  const ex = findExercise(e.exercises, name);
  if (!ex) return { pr: false };
  seen.set(tap, now);
  const best = bestWeight(store.db, ex.name);
  const ts = store.stamp();
  store.db.lifts.push(marked({ lift: ex.name, wt, reps, d: k, ts, id: newSetId() }, !!marks.warm, marks.rpe ?? null));
  ex.rev = ts; // the card is as new as its newest set, so a delete made before this set can't take it away
  if (!marks.warm) {
    if (ex.done >= ex.target) ex.target = ex.done + 1;
    ex.done += 1;
  }
  store.save();
  return { pr: !marks.warm && best !== null && wt > best };
}

/* Takes back the last set on this exercise's card: the last one the card logged (it carries the set id logSet gave it),
 * or the last warm-up it shows, wherever that was logged. A working set from the Strength log or the coach has no id and
 * can't be tied to the card, so for older checkmarks only the count drops and every lift stays.
 * "removed": a set is gone. "unchecked": only a checkmark is. null: there was nothing to undo. */
export function undoSet(store: Store, k: string, name: string): "removed" | "unchecked" | null {
  const day = store.db.log[k], own = findExercise(day?.exercises || [], name);
  const ex = own || findExercise(sessionFor(store.db, k).exercises, name); // a draft's card can show a warm-up too
  if (!ex) return null;
  const sets = setsOfCard(store.db, ex.name, k), counted = loggedSets(store.db, k, ex);
  // a warm-up without an id waits its turn behind a checked-off set that came after it
  const tracked = sets.filter((x, i) => x.id || (x.warm && !sets.slice(i + 1).some((y) => !y.id && counted.includes(y))));
  const record = tracked[tracked.length - 1];
  const remove = () => (store.remove("lifts", (db) => db.lifts, record) ? "removed" : null);
  if (record?.warm) {
    if (record.counted) Sync.tookOff(store.db, record);
    return remove();
  }
  if (!own || own.done < 1) return null;
  uncount(day, own);
  if (record) return remove();
  store.save(); // a legacy checkmark: nothing says which lift (if any) it stands for
  return "unchecked";
}

/* One set less on a card. A set logged past the program had raised the target; taking one away brings it back
 * down (never under the program), so the progression cue doesn't wait for a set nobody planned. */
function uncount(day: DayLog, ex: Exercise) {
  day.finished = false;
  takeOne(ex);
}
function takeOne(ex: Exercise) {
  ex.done -= 1;
  const planned = ex.scheme ? schemeTarget(ex.scheme) : ex.target;
  if (ex.target > planned) ex.target = Math.max(planned, ex.done);
}

/* Where a logged set is now. A sync may have replaced the document since it was drawn: a set with an id is
 * still the same set after an edit on another device, one without is found by its values. */
const findSet = (db: Doc, record: Lift) => db.lifts.findIndex((x) => (record.id ? x.id === record.id : Sync.same(x, record)));

/* the card a lift belongs to on its day, if that day has one */
function cardOf(db: Doc, x: Lift): Exercise | undefined {
  const list = db.log[x.d]?.exercises || [];
  return findExercise(list, x.lift) || list.find((e) => liftKey(e.name) === liftKey(x.lift));
}

/* a deleted set, with what Undo needs to put everything back */
export interface DeletedSet { record: Lift; index: number; card?: { ex: Exercise; index: number; finished: boolean } }

/* Deletes exactly one logged set, on every device, and keeps that day's card in step with it. When it was the
 * exercise's last set that day, the exercise goes too. Null when the set is already gone. */
export function deleteSet(store: Store, record: Lift): DeletedSet | null {
  const db = store.db, index = findSet(db, record);
  if (index < 0) return null;
  const set = db.lifts[index], day = db.log[set.d], ex = cardOf(db, set);
  const gone: DeletedSet = { record: set, index };
  const counted = ex && ex.done > 0 && loggedSets(db, set.d, ex).includes(set) ? ex : null;
  if (counted) {
    gone.card = { ex: { ...counted }, index: day.exercises!.indexOf(counted), finished: !!day.finished };
    uncount(day, counted);
  }
  if (counted || set.counted) Sync.tookOff(db, set); // a warm-up marked `counted` took its checkmark off back then
  Sync.forget(db, "lifts", db.lifts, index);
  db.lifts.splice(index, 1);
  if (gone.card && counted!.done === 0 && !setsOfCard(db, counted!.name, set.d).length) {
    Sync.forget(db, `log.${set.d}.exercises`, day.exercises!, gone.card.index);
    day.exercises!.splice(gone.card.index, 1);
  }
  store.save();
  return gone;
}

/* Undo for deleteSet: the set, its card's count and, if it went too, the exercise. False when it is already back. */
export function restoreSet(store: Store, { record, index, card }: DeletedSet): boolean {
  const db = store.db;
  if (!Sync.restore(db, "lifts", db.lifts, index, record)) return false;
  if (card) {
    const day = (db.log[record.d] ||= {}), list = (day.exercises ||= []), ex = findExercise(list, card.ex.name);
    if (ex) {
      ex.done += 1;
      ex.target = Math.max(ex.target, card.ex.target, ex.done);
    } else Sync.restore(db, `log.${record.d}.exercises`, list, card.index, { ...card.ex, done: 1 });
    if (card.finished) day.finished = true;
  }
  store.save();
  return true;
}

export const MAX_WT = 2000, MAX_REPS = 1000; // reps are seconds on a timed hold
const validSet = (wt: number, reps: number) => wt >= 0 && wt <= MAX_WT && Number.isInteger(reps) && reps >= 1 && reps <= MAX_REPS;
export const badSetText = (unit = "reps") => "Not saved. Weight is 0 to " + MAX_WT + " lb, " + unit + " 1 to " + MAX_REPS;
/* what he typed into a set's two fields, as numbers, or null when they can't be a set */
export function readSet(wt: string, reps: string): { wt: number; reps: number } | null {
  const n = (s: string) => (s.trim() === "" ? NaN : Number(s));
  const set = { wt: Math.round(n(wt) * 100) / 100, reps: n(reps) };
  return validSet(set.wt, set.reps) ? set : null;
}

/* Changes a logged set's weight, reps or marks in place; a mark left out stays as it is. A set with an id stays the
 * same record everywhere; the values it had get a tombstone for devices that key it by them (an older build, or any
 * set without an id). Marking a set as a warm-up takes it off its card's done count, and unmarking puts it back.
 * A finished workout stays finished: what he did that day is the same. */
export function editSet(store: Store, record: Lift, wt: number, reps: number, marks: SetMarks = {}): boolean {
  if (!validSet(wt, reps)) return false;
  const db = store.db, list = db.lifts, i = findSet(db, record);
  if (i < 0) return false;
  const cur = list[i], next = marked({ ...cur, wt, reps }, marks.warm ?? !!cur.warm, marks.rpe === undefined ? cur.rpe ?? null : marks.rpe);
  if (Sync.same(cur, next)) return true;
  const ex = !cur.warm === !next.warm ? undefined : cardOf(db, cur);
  const counted = !!ex && ex.done > 0 && loggedSets(db, cur.d, ex).includes(cur);
  if (next.id) Sync.retireLegacyKey(db, "lifts", list, i, next);
  else if (cur.wt !== wt || cur.reps !== reps) Sync.forget(db, "lifts", list, i);
  next.rev = store.stamp() + 1;
  list.splice(i, 1, next);
  if (ex && next.warm && counted) {
    takeOne(ex);
    if (!next.id) next.counted = true; // nothing else ties it to the card once the mark comes off
  } else if (ex && !next.warm && (next.id || cur.counted)) {
    ex.done += 1;
    ex.target = Math.max(ex.target, ex.done);
  }
  store.save();
  return true;
}

/* the lifting kind an exercise belongs to, for adding it on a day that isn't a lifting day */
export function liftingKindFor(name: string, muscles: (n: string) => { primary: string[] }): DayKind {
  const p = muscles(name).primary;
  if (p.some((m) => ["quads", "hamstrings", "glutes", "calves"].includes(m))) return "legs";
  if (p.some((m) => m === "upperChest" || m === "triceps")) return "push";
  if (p.some((m) => m === "lats" || m === "biceps")) return "pull";
  if (p.includes("delts")) return "arms";
  return "full";
}

/* Adds an exercise. On a run, rest or open day the day first becomes a lifting day (picked from the
 * exercise), so the exercise always shows up under a real workout type. Returns the day's kind. */
export function addExercise(store: Store, k: string, name: string, scheme = "3 × 10", kindIfNone?: DayKind): DayKind | null {
  const db = store.db;
  if (!isLiftKind(db, plannedKind(db, k))) {
    // just this exercise: a whole program would be a surprise on a run or rest day
    const day = (db.log[k] ||= {});
    day.kind = isLiftKind(db, kindIfNone) ? kindIfNone : "full";
    day.exercises ||= [];
    if (day.finished === undefined) day.finished = false;
    if (!findExercise(day.exercises, name)) day.exercises.push({ name, scheme, target: schemeTarget(scheme), done: 0, added: true, ts: store.stamp() });
    store.save();
    return day.kind;
  }
  const e = materialize(store, k);
  if (findExercise(e.exercises, name)) { store.save(); return e.kind ?? null; }
  e.exercises.push({ name, scheme, target: schemeTarget(scheme), done: 0, added: true, ts: store.stamp() });
  store.save();
  return e.kind ?? null;
}

/* every set an exercise's card shows: its warm-ups, then the working sets it counts */
export const cardSets = (db: Doc, k: string, ex: Exercise): Lift[] => [...warmupsOn(db, ex.name, k), ...loggedSets(db, k, ex)];

/* Removes an exercise from the day, along with the sets it logged (warm-ups too), so the Strength log and the session
 * never disagree. Returns how many sets went with it. */
export function removeExercise(store: Store, k: string, name: string): number {
  const record = findExercise(materialize(store, k).exercises, name);
  if (!record) return 0;
  const sets = cardSets(store.db, k, record);
  for (const x of sets) {
    const i = store.db.lifts.findIndex((y) => Sync.same(y, x));
    if (i >= 0) { Sync.forget(store.db, "lifts", store.db.lifts, i); store.db.lifts.splice(i, 1); }
  }
  store.remove(`log.${k}.exercises`, (db) => db.log[k]?.exercises, record);
  return sets.length;
}

export function repeatLast(store: Store, k: string) {
  const kind = plannedKind(store.db, k);
  if (!kind) return 0;
  const last = lastSessionOf(store.db, kind, k);
  if (!last) return 0;
  const e = (store.db.log[k] ||= {});
  e.kind = kind;
  e.exercises ||= [];
  let added = 0;
  for (const x of last.exercises) {
    if (findExercise(e.exercises, x.name)) continue;
    const scheme = x.scheme || "3 × 10";
    e.exercises.push({ name: x.name, scheme, target: schemeTarget(scheme), done: 0, ts: store.stamp() });
    added++;
  }
  store.save();
  return added;
}

/* how many sets are logged on a day: switching its type keeps those exercises */
export const loggedOn = (db: Doc, k: string) => (db.log[k]?.exercises || []).reduce((a, x) => a + (x.done > 0 ? x.done : 0), 0);

/* Switches a day's type. Exercises with logged sets stay (that work happened); the untouched ones are
 * replaced by the new type's program, so Push never shows Lower's exercises. */
export function setKind(store: Store, k: string, kind: DayKind) {
  const db = store.db;
  if (!isDayKind(db, kind)) return;
  const before = plannedKind(db, k);
  const e = (db.log[k] ||= {});
  const path = `log.${k}.exercises`;
  const hadSession = Array.isArray(e.exercises) || removedFromDay(db, k);
  if (before !== kind && hadSession) {
    const list = e.exercises || [];
    for (let i = list.length - 1; i >= 0; i--) {
      if ((list[i].done || 0) > 0 || warmupsOn(db, list[i].name, k).length) continue;
      Sync.forget(db, path, list, i);
      list.splice(i, 1);
    }
    if (isLiftKind(db, kind)) {
      const t = store.stamp() + 1; // after the tombstones above, so a same-named exercise can come back
      for (const x of programItems(db, kind)) {
        if (findExercise(list, x.name)) continue;
        list.push({ name: x.name, scheme: x.scheme, target: schemeTarget(x.scheme), done: 0, ts: t });
      }
      e.finished = false;
    }
    e.exercises = list;
  }
  e.kind = kind;
  if (!isLiftKind(db, kind) && e.exercises && !e.exercises.length) delete e.exercises;
  store.save();
}

export function toggleCardio(store: Store, k: string) {
  store.update((db) => {
    const e = (db.log[k] ||= {});
    e.kind ||= "soccer";
    e.done = !e.done;
  });
}

export function toggleFinished(store: Store, k: string) {
  const e = materialize(store, k);
  e.finished = !e.finished;
  if (e.finished) e.finishedAt = store.stamp();
  store.save();
}

export function suggestions(db: Doc, k: string): string[] {
  const kind = plannedKind(db, k);
  const exercises = sessionFor(db, k).exercises;
  // a day he made or changed has no fixed type: offer the library its exercises come from
  const lower = exercises.filter((x) => LIBRARY.lower.includes(x.name)).length;
  const type = (kind && kindInfo(db, kind).type) || (!exercises.length || lower * 2 <= exercises.length ? "upper" : "lower");
  const have = new Set(exercises.map((x) => x.name.toLowerCase()));
  return (LIBRARY[type] || LIBRARY.upper.concat(LIBRARY.lower)).concat(LIBRARY.core).filter((n) => !have.has(n.toLowerCase())).slice(0, 6);
}

export function setsSummary(db: Doc, k: string) {
  const s = sessionFor(db, k);
  const total = s.exercises.reduce((a, x) => a + (x.target || 0), 0);
  const done = s.exercises.reduce((a, x) => a + Math.min(x.done || 0, x.target || 0), 0);
  return { done: s.finished ? total : done, total };
}

/* ---------- priority-muscle weekly volume ---------- */
/* John's priority muscles and weekly working-set ranges. Separate from MUSCLES in muscles.ts (whose order
 * the 3D mesh depends on): delts are split into lateral and rear here, and chest means the upper chest. */
export const PRIORITY: { key: PriorityMuscle; name: string; lo: number; hi: number }[] = [
  { key: "upperChest", name: "Upper Chest", lo: 10, hi: 14 },
  { key: "lateralDelts", name: "Lateral Delts", lo: 12, hi: 16 },
  { key: "rearDelts", name: "Rear Delts", lo: 10, hi: 14 },
  { key: "lats", name: "Lats", lo: 12, hi: 16 },
  { key: "biceps", name: "Biceps", lo: 10, hi: 14 },
];
export type Credit = Partial<Record<PriorityMuscle, number>>;
/* First match wins, so specific patterns come first: "Incline DB Curl" is a curl (not incline chest work),
 * "Chest-Supported Row" is a row (not chest), "Leg Curl" is hamstrings, and a rear delt move is never
 * also a lateral raise. Primary = 1 set, a sensible secondary = 0.5. */
const PRIORITY_RULES: [RegExp, Credit][] = [
  [/leg curl|ham(string)? curl|nordic|calf|leg extension/, {}],
  [/curl/, { biceps: 1 }],
  [/rear delt|reverse fly|reverse pec|face pull/, { rearDelts: 1 }],
  [/lateral raise|lateral|side raise|lat raise|y.?raise/, { lateralDelts: 1 }],
  [/upright row/, { lateralDelts: 0.5 }],
  [/shrug/, {}],
  [/pullover/, { lats: 1 }],
  [/row/, { lats: 1, rearDelts: 0.5, biceps: 0.5 }],
  [/pulldown|pull.?down|pull.?up|chin|\blat\b/, { lats: 1, biceps: 0.5 }],
  [/incline/, { upperChest: 1 }],
  [/bench|chest press|push.?up|fly|pec deck|crossover/, { upperChest: 0.5 }],
  [/overhead press|arnold|shoulder press|military|ohp/, { lateralDelts: 0.5 }],
];
export function priorityCredit(lift: string): Credit {
  const n = lift.toLowerCase();
  return PRIORITY_RULES.find(([re]) => re.test(n))?.[1] ?? {};
}
/* The credit for an exercise in his programs: the muscles it is tagged with there, else the rules by name. */
function creditFor(db: Doc): (lift: string) => Credit {
  const tags = new Map<string, Credit>();
  for (const x of allItems(db)) {
    const key = liftKey(x.name);
    if (x.muscles?.length && !tags.has(key)) tags.set(key, Object.fromEntries(x.muscles.map((m) => [m, 1])));
  }
  return (lift) => tags.get(liftKey(lift)) ?? priorityCredit(lift);
}
export interface PriorityRow { key: PriorityMuscle; name: string; sets: number; lo: number; hi: number; progress: number; planned: number }
/* Working sets this Mon–Sun week (the week holding `k`), from db.lifts. Each logged set is counted once,
 * and gives each priority muscle at most one credit. Progress is against the low end of the range.
 * planned: the sets this week's sessions hold for the muscle, from the stored split and programs. */
export function priorityVolume(db: Doc, k: string): PriorityRow[] {
  const week = weekOf(k), days = new Set(week), credit = creditFor(db);
  const zero = (): Record<PriorityMuscle, number> => ({ upperChest: 0, lateralDelts: 0, rearDelts: 0, lats: 0, biceps: 0 });
  const sums = zero(), planned = zero();
  const add = (to: Record<PriorityMuscle, number>, lift: string, sets: number) => {
    const c = credit(lift);
    for (const m of Object.keys(c) as PriorityMuscle[]) if (m in to) to[m] += (c[m] || 0) * sets;
  };
  for (const x of workingLifts(db)) if (days.has(x.d) && x.reps > 0) add(sums, x.lift, 1);
  for (const d of week) for (const x of sessionFor(db, d).exercises) add(planned, x.name, x.target || 0);
  return PRIORITY.map((p) => ({ ...p, sets: sums[p.key], progress: Math.min(1, sums[p.key] / p.lo), planned: planned[p.key] }));
}
export const fmtSets = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));

/* ---------- double progression ---------- */
export type CueKind = "progress" | "build" | "hold" | "none";
export interface Cue { kind: CueKind; text: string; detail?: string; inc?: number }
const SCHEME_RE = /(\d+)\s*[×x]\s*(\d+)(?:\s*[–-]\s*(\d+))?\s*(s\b)?/i;
/* dumbbell and isolation lifts move up 2.5 lb at a time; barbell and compound lifts 5 lb */
export function progressionStep(name: string): number {
  const n = name.toLowerCase();
  if (/\bdb\b|dumbbell/.test(n)) return 2.5;
  if (/curl|raise|fly|extension|ext\b|pushdown|kickback|face pull|calf|shrug|crossover|pec deck|skull/.test(n)) return 2.5;
  return 5;
}
const load = (w: number) => (w ? w + " lb" : "BW");
/* "185 lb × 8, 8, 7", or "185×8 · 175×7" when the weight changed between sets */
export function fmtSession(sets: Lift[]): string {
  if (!sets.length) return "";
  const same = sets.every((x) => x.wt === sets[0].wt);
  return same ? load(sets[0].wt) + " × " + sets.map((x) => x.reps).join(", ") : sets.map((x) => (x.wt ? x.wt : "BW") + "×" + x.reps).join(" · ");
}
/* The sets prescribed for an exercise in this session: the card's target (which also counts sets added
 * on top), else the scheme's set count. */
export const prescribedSets = (ex: { scheme?: string; target?: number }): number =>
  typeof ex.target === "number" && isFinite(ex.target) && ex.target > 0 ? ex.target : parseScheme(ex.scheme).sets;
/* The progression call for an exercise on day k: the sets its card has that day if any are logged, else
 * the card's most recent earlier session (lastCardSets). Uses the scheme's rep range; a single number is both bottom and top.
 * Today's session is only called ready once every prescribed set is in: until then a set below the range
 * still says hold, and otherwise the cue says to keep going (never "Ready to progress" after 1–2 sets). An earlier
 * session he stopped short isn't ready either, by the sets its own card asked for.
 * Timed work gets no cue; with no history the cue only says to log a session. */
export function progressionCue(db: Doc, ex: { name: string; scheme?: string; target?: number }, k: string): Cue | null {
  const m = (ex.scheme || "").match(SCHEME_RE);
  if (!m || m[4]) return null; // no rep scheme, or a timed one (planks, seconds)
  const lo = +m[2], hi = m[3] ? Math.max(+m[3], lo) : lo;
  const today = setsOfCard(db, ex.name, k).filter((x) => !x.warm && x.reps > 0);
  const last = today.length ? null : lastCardSets(db, ex.name, k);
  if (!today.length && !last) return { kind: "none", text: "Log a session to get a progression cue" };
  const sets = last?.sets ?? today, card = last?.card, label = last ? "Last" : "Today";
  const detail = label + ": " + fmtSession(sets);
  if (sets.some((x) => x.reps < lo)) return { kind: "hold", text: "Hold weight — lock in target reps", detail };
  if (label === "Today") {
    const target = prescribedSets(ex);
    if (sets.length < target) return { kind: "build", text: "Keep going — " + sets.length + " of " + target + " sets logged", detail };
  }
  const sameWeight = sets.every((x) => x.wt === sets[0].wt);
  if (sets.every((x) => x.reps >= hi) && sameWeight) {
    const target = prescribedSets(card?.target ? card : ex);
    if (sets.length < target) return { kind: "build", text: "Finish all " + target + " sets before adding weight", detail };
    if (!sets[0].wt) return { kind: "progress", text: "Ready to progress: add reps", detail };
    const inc = progressionStep(ex.name);
    return { kind: "progress", text: "Ready to progress: +" + inc + " lb", detail, inc };
  }
  return { kind: "build", text: "Build reps toward top of range", detail };
}
