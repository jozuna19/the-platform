import type { DayKind, DayLog, Doc, Exercise, Lift, RunType } from "../data/types";
import type { Store } from "../data/store";
import { Sync } from "../data/sync";
import { dowOf, weekOf } from "./dates";

export interface KindInfo { name: string; short: string; tag: string; focus: string; type?: string; cardio?: boolean; rest?: boolean; note?: string }

export const DAY_KINDS: Record<DayKind, KindInfo> = {
  push: { name: "Push", short: "Push", type: "upper", tag: "Chest · shoulders · triceps", focus: "Heavy pressing 2 reps shy of failure. Accessories closer to failure." },
  pull: { name: "Pull", short: "Pull", type: "upper", tag: "Back · biceps", focus: "Row and pull with intent. Leave 1-2 in the tank on the heavy rows." },
  legs: { name: "Lower", short: "Lower", type: "lower", tag: "Quads · hams · glutes · calves", focus: "Main lifts stop 2 reps short. Heavy legs from running? Drop a set, not the session." },
  arms: { name: "Shoulders & Arms", short: "Arms", type: "arms", tag: "Delts · biceps · triceps", focus: "Pump work. Moderate loads, full range." },
  full: { name: "Full body", short: "Full", type: "full", tag: "A bit of everything", focus: "One big lift per pattern, then accessories." },
  /* kept for days logged by older builds; no longer offered */
  soccer: { name: "Conditioning", short: "Cardio", cardio: true, tag: "Conditioning", focus: "Conditioning session. Electrolytes before, hydrate well." },
  rest: { name: "Rest", short: "Rest", rest: true, tag: "Recovery", focus: "No lifting. Hit protein, get your steps." },
};
export const KIND_ORDER: DayKind[] = ["legs", "push", "pull", "arms", "full", "rest"];
/* true for a kind this build can draw; a bad import or an older build can leave anything in log[day].kind */
export const isDayKind = (k: unknown): k is DayKind => typeof k === "string" && Object.prototype.hasOwnProperty.call(DAY_KINDS, k);
export const isLiftKind = (k: DayKind | null | undefined): k is DayKind => isDayKind(k) && !DAY_KINDS[k].rest && !DAY_KINDS[k].cardio;

/* The weekly split, Monday first. A suggestion: whatever he picks for a day wins. */
export interface SplitDay { label: string; kind?: DayKind; run?: RunType }
export const SPLIT: Record<number, SplitDay> = {
  1: { label: "Lower", kind: "legs" },
  2: { label: "Push", kind: "push" },
  3: { label: "Tempo", run: "tempo" },
  4: { label: "Pull", kind: "pull" },
  5: { label: "Easy", run: "easy" },
  6: { label: "Long", run: "long" },
  0: { label: "Rest", kind: "rest" },
};

/* The split's run days, Monday first: the one source of truth for which days the run plan may use.
 * [{ dow: 3, type: "tempo" }, { dow: 5, type: "easy" }, { dow: 6, type: "long" }] */
export const SPLIT_RUN_DAYS: { dow: number; type: RunType }[] = [1, 2, 3, 4, 5, 6, 0]
  .filter((d) => SPLIT[d].run)
  .map((d) => ({ dow: d, type: SPLIT[d].run! }));
export const isSplitRunDow = (dow: number) => !!SPLIT[dow]?.run;
/* the split's run schedule as a run profile stores it: Wed/Fri/Sat, long on Sat, the workout on Wed */
export function splitRunSchedule(): { days: number[]; longDay: number; qualityDay: number } {
  const days = SPLIT_RUN_DAYS.map((x) => x.dow);
  const longDay = SPLIT_RUN_DAYS.find((x) => x.type === "long")?.dow ?? days[days.length - 1];
  const qualityDay = SPLIT_RUN_DAYS.find((x) => x.type === "tempo" || x.type === "interval")?.dow ?? days.find((d) => d !== longDay) ?? days[0];
  return { days, longDay, qualityDay };
}

export interface ProgramItem { name: string; scheme: string; wt: number; est?: boolean }
/* wt is the starting load when there is no history. est marks a guess to be corrected by the first logged set. */
export const PROGRAM: Partial<Record<DayKind, ProgramItem[]>> = {
  legs: [
    { name: "Back Squat", scheme: "3 × 6", wt: 275 },
    { name: "Heavy DB RDL", scheme: "3 × 8", wt: 75 },
    { name: "Leg Extension", scheme: "2 × 12–15", wt: 120, est: true },
    { name: "Seated Calf Raise", scheme: "3 × 15", wt: 90, est: true },
    { name: "Plank", scheme: "3 × 45–60s", wt: 0 },
  ],
  push: [
    { name: "Bench", scheme: "4 × 6", wt: 195, est: true },
    { name: "Incline DB Press", scheme: "3 × 8", wt: 70, est: true },
    { name: "Overhead Press", scheme: "3 × 8", wt: 115, est: true },
    { name: "Lateral Raise", scheme: "3 × 15", wt: 20, est: true },
    { name: "Triceps Pushdown", scheme: "3 × 12", wt: 60, est: true },
  ],
  pull: [
    { name: "Barbell Row", scheme: "4 × 8", wt: 165, est: true },
    { name: "Lat Pulldown", scheme: "3 × 10", wt: 140, est: true },
    { name: "Chest-Supported Row", scheme: "3 × 10", wt: 60, est: true },
    { name: "Face Pull", scheme: "3 × 15", wt: 50, est: true },
    { name: "Biceps Curl", scheme: "3 × 12", wt: 30, est: true },
  ],
  arms: [
    { name: "Overhead Press", scheme: "3 × 8", wt: 115, est: true },
    { name: "Lateral Raise", scheme: "3 × 15", wt: 20, est: true },
    { name: "Rear Delt Fly", scheme: "3 × 15", wt: 20, est: true },
    { name: "Biceps Curl", scheme: "3 × 12", wt: 30, est: true },
    { name: "Hammer Curl", scheme: "3 × 10", wt: 35, est: true },
    { name: "Triceps Pushdown", scheme: "3 × 12", wt: 60, est: true },
    { name: "Overhead Triceps Ext", scheme: "3 × 12", wt: 50, est: true },
  ],
  full: [
    { name: "Back Squat", scheme: "3 × 5", wt: 275 },
    { name: "Bench", scheme: "3 × 6", wt: 195, est: true },
    { name: "Barbell Row", scheme: "3 × 8", wt: 165, est: true },
    { name: "Romanian Deadlift", scheme: "3 × 8", wt: 205, est: true },
    { name: "Overhead Press", scheme: "3 × 8", wt: 115, est: true },
  ],
};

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

const ALIASES: Record<string, string> = { squat: "back squat", planks: "plank", "leg extensions": "leg extension", "bench press": "bench", "barbell bench press": "bench" };
export const liftKey = (name: string) => { const n = name.trim().toLowerCase(); return ALIASES[n] || n; };

/* the kind he chose (or, for old logs, the legacy weekday label) */
export function chosenKind(db: Doc, k: string): DayKind | null {
  const e = db.log[k];
  if (!e) return null;
  if (isDayKind(e.kind)) return e.kind; // an unknown kind is ignored, as if none was chosen
  const legacy = LEGACY_KIND[dowOf(k)] ?? null;
  // logged exercises make it a lifting day, whatever the old weekday label said
  if (e.exercises?.length || e.sets) return isLiftKind(legacy) ? legacy : "full";
  if (e.done || e.finished) return legacy;
  return null;
}
export const plannedKind = (db: Doc, k: string): DayKind | null => chosenKind(db, k) ?? SPLIT[dowOf(k)].kind ?? null;

export function isDayDone(db: Doc, k: string): boolean {
  const kind = chosenKind(db, k);
  if (!kind || DAY_KINDS[kind].rest) return false;
  const e = db.log[k];
  if (!e) return false;
  if (DAY_KINDS[kind].cardio) return !!e.done;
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
  const tpl = PROGRAM[chosenKind(db, k) as DayKind] || [];
  return tpl.map((x, i) => ({ name: x.name, scheme: x.scheme, target: schemeTarget(x.scheme), done: e.sets?.[i] || 0 }));
}

export interface Session { kind: DayKind | null; exercises: Exercise[]; draft: boolean; finished: boolean }
/* What Train shows for a day. A draft is the program, not yet written anywhere: looking never changes data. */
export function sessionFor(db: Doc, k: string): Session {
  const kind = plannedKind(db, k);
  const e = db.log[k];
  const finished = !!e?.finished;
  if (!kind || DAY_KINDS[kind].rest || DAY_KINDS[kind].cardio) return { kind, exercises: [], draft: false, finished };
  if (e?.exercises?.length) return { kind, exercises: e.exercises, draft: false, finished };
  if (e?.sets) return { kind, exercises: fromSets(db, k, e), draft: false, finished };
  if (finished || removedFromDay(db, k)) return { kind, exercises: [], draft: false, finished };
  const draft = (PROGRAM[kind] || []).map((x) => ({ name: x.name, scheme: x.scheme, target: schemeTarget(x.scheme), done: 0 }));
  return { kind, exercises: draft, draft: true, finished };
}

/* writes the draft session into the document, ready to be edited */
function materialize(store: Store, k: string): DayLog & { exercises: Exercise[] } {
  const db = store.db;
  const s = sessionFor(db, k);
  const e = (db.log[k] ||= {});
  if (!e.kind && isLiftKind(s.kind)) e.kind = s.kind;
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

export function lastSets(db: Doc, name: string, before: string): { d: string; sets: Lift[] } | null {
  let d = "";
  for (const x of db.lifts) if (x.d < before && x.d > d && liftKey(x.lift) === liftKey(name)) d = x.d;
  return d ? { d, sets: setsOn(db, name, d) } : null;
}

export interface Prefill { wt: number; reps: number; source: "today" | "last" | "program" | "estimate" | "none" }
/* a set that counts toward pre-filling: at least one rep, at a readable, non-negative weight */
const isWorking = (x: Lift) => x.reps > 0 && typeof x.wt === "number" && isFinite(x.wt) && x.wt >= 0;
/* What the logger (and set row i, 0-based) starts at, so logging the next set is one tap:
 * 1. today's most recent working set of this exercise (whichever device or form logged it: the logger
 *    always reads the current document, so a set that arrives in a sync counts straight away),
 * 2. else the same set of the most recent earlier session (its last set when today runs longer),
 * 3. else the program's starting load (an estimate when marked est), at the scheme's reps,
 * 4. else nothing known: 0 lb at the scheme's reps.
 * Names match through liftKey, so an exercise added mid-session as "Squat" picks up "Back Squat" history. */
export function prefill(db: Doc, ex: Exercise, k: string, i: number): Prefill {
  const scheme = parseScheme(ex.scheme);
  const today = setsOn(db, ex.name, k).filter(isWorking);
  const prev = today[today.length - 1];
  if (prev) return { wt: prev.wt, reps: prev.reps, source: "today" };
  const last = lastSets(db, ex.name, k);
  const earlier = last ? last.sets.filter(isWorking) : [];
  const before = earlier[Math.min(Math.max(0, i), earlier.length - 1)];
  if (before) return { wt: before.wt, reps: before.reps, source: "last" };
  const item = Object.values(PROGRAM).flat().find((x) => x && liftKey(x.name) === liftKey(ex.name));
  if (item) return { wt: item.wt, reps: scheme.reps, source: item.est ? "estimate" : "program" };
  return { wt: 0, reps: scheme.reps, source: "none" };
}

export function bestWeight(db: Doc, name: string): number | null {
  let best: number | null = null;
  for (const x of db.lifts) if (liftKey(x.lift) === liftKey(name) && (best === null || x.wt > best)) best = x.wt;
  return best;
}

/* The sets an exercise's done count stands for, oldest first: the ones its card logged (they carry an
 * id), or, for older logs, every lift of that name that day when that is not more than were ticked. */
export function loggedSets(db: Doc, k: string, ex: Exercise): Lift[] {
  const all = setsOn(db, ex.name, k);
  if (all.length <= (ex.done || 0)) return all;
  return all.filter((x) => x.id);
}

const newSetId = () => "s" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
/* a second tap on LOG SET this soon after the first is the same tap */
export const DOUBLE_TAP_MS = 700;
const lastLog = new WeakMap<object, Map<string, number>>();

export function logSet(store: Store, k: string, name: string, wt: number, reps: number, now = Date.now()): { pr: boolean; ignored?: boolean } {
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
  store.db.lifts.push({ lift: ex.name, wt, reps, d: k, ts: store.stamp(), id: newSetId() });
  if (ex.done >= ex.target) ex.target = ex.done + 1;
  ex.done += 1;
  store.save();
  return { pr: best !== null && wt > best };
}

/* Removes the last set this exercise's card logged on this day: exactly that lift (it carries the set id
 * logSet gave it), never one logged from the Strength log or by the coach. An untagged lift can't be tied
 * to the card, so for older checkmarks only the count drops and every lift stays. */
export function undoSet(store: Store, k: string, name: string) {
  const ex = findExercise(store.db.log[k]?.exercises || [], name);
  if (!ex || ex.done < 1) return;
  const tracked = setsOn(store.db, ex.name, k).filter((x) => x.id);
  const record = tracked[tracked.length - 1];
  ex.done -= 1;
  store.db.log[k].finished = false;
  if (record) store.remove("lifts", (db) => db.lifts, record);
  else store.save(); // a legacy checkmark: nothing says which lift (if any) it stands for
}

/* Deletes one lift from the Strength log and keeps that day's workout count in step with it. */
export function deleteLift(store: Store, record: Lift): boolean {
  const db = store.db;
  if (!db.lifts.some((x) => Sync.same(x, record))) return false;
  const ex = findExercise(db.log[record.d]?.exercises || [], record.lift)
    || (db.log[record.d]?.exercises || []).find((x) => liftKey(x.name) === liftKey(record.lift));
  if (ex && ex.done > 0 && loggedSets(db, record.d, ex).some((x) => Sync.same(x, record))) {
    ex.done -= 1;
    db.log[record.d].finished = false;
  }
  return store.remove("lifts", (d) => d.lifts, record);
}

/* Changes a logged set's weight or reps. The old record gets a tombstone so other devices drop it too. */
export function editSet(store: Store, record: Lift, wt: number, reps: number): boolean {
  if (!isFinite(wt) || !isFinite(reps) || wt < 0 || reps <= 0) return false;
  const list = store.db.lifts;
  const i = list.findIndex((x) => Sync.same(x, record));
  if (i < 0) return false;
  if (list[i].wt === wt && list[i].reps === reps) return true;
  Sync.forget(store.db, "lifts", list, i);
  const next: Lift = { ...list[i], wt, reps, rev: store.stamp() + 1 };
  list.splice(i, 1, next);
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
  if (!isLiftKind(plannedKind(db, k))) {
    // just this exercise: a whole program would be a surprise on a run or rest day
    const day = (db.log[k] ||= {});
    day.kind = isLiftKind(kindIfNone) ? kindIfNone : "full";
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

/* Removes an exercise from the day, along with the sets it logged, so the Strength log and the session
 * never disagree. Returns how many sets went with it. */
export function removeExercise(store: Store, k: string, name: string): number {
  const record = findExercise(materialize(store, k).exercises, name);
  if (!record) return 0;
  const sets = loggedSets(store.db, k, record);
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
  if (!isDayKind(kind)) return;
  const db = store.db;
  const before = plannedKind(db, k);
  const e = (db.log[k] ||= {});
  const path = `log.${k}.exercises`;
  const hadSession = Array.isArray(e.exercises) || removedFromDay(db, k);
  if (before !== kind && hadSession) {
    const list = e.exercises || [];
    for (let i = list.length - 1; i >= 0; i--) {
      if ((list[i].done || 0) > 0) continue;
      Sync.forget(db, path, list, i);
      list.splice(i, 1);
    }
    if (isLiftKind(kind)) {
      const t = store.stamp() + 1; // after the tombstones above, so a same-named exercise can come back
      for (const x of PROGRAM[kind] || []) {
        if (findExercise(list, x.name)) continue;
        list.push({ name: x.name, scheme: x.scheme, target: schemeTarget(x.scheme), done: 0, ts: t });
      }
      e.finished = false;
    }
    e.exercises = list;
  }
  e.kind = kind;
  const info = DAY_KINDS[kind];
  if ((info.rest || info.cardio) && e.exercises && !e.exercises.length) delete e.exercises;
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
  store.save();
}

export function suggestions(db: Doc, k: string): string[] {
  const kind = plannedKind(db, k);
  const type = (kind && DAY_KINDS[kind].type) || "upper";
  const have = new Set(sessionFor(db, k).exercises.map((x) => x.name.toLowerCase()));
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
export type PriorityMuscle = "upperChest" | "lateralDelts" | "rearDelts" | "lats" | "biceps";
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
export interface PriorityRow { key: PriorityMuscle; name: string; sets: number; lo: number; hi: number; progress: number }
/* Working sets this Mon–Sun week (the week holding `k`), from db.lifts. Each logged set is counted once,
 * and gives each priority muscle at most one credit. Progress is against the low end of the range. */
export function priorityVolume(db: Doc, k: string): PriorityRow[] {
  const days = new Set(weekOf(k));
  const sums: Record<PriorityMuscle, number> = { upperChest: 0, lateralDelts: 0, rearDelts: 0, lats: 0, biceps: 0 };
  for (const x of db.lifts) {
    if (!days.has(x.d) || !(x.reps > 0)) continue;
    const credit = priorityCredit(x.lift);
    for (const m of Object.keys(credit) as PriorityMuscle[]) sums[m] += credit[m] || 0;
  }
  return PRIORITY.map((p) => ({ ...p, sets: sums[p.key], progress: Math.min(1, sums[p.key] / p.lo) }));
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
/* The progression call for an exercise on day k: the viewed day's own sets if any are logged, else the
 * most recent earlier session. Uses the scheme's rep range; a single number is both bottom and top.
 * Today's session is only called ready once every prescribed set is in: until then a set below the range
 * still says hold, and otherwise the cue says to keep going (never "Ready to progress" after 1–2 sets).
 * Timed work gets no cue; with no history the cue only says to log a session. */
export function progressionCue(db: Doc, ex: { name: string; scheme?: string; target?: number }, k: string): Cue | null {
  const m = (ex.scheme || "").match(SCHEME_RE);
  if (!m || m[4]) return null; // no rep scheme, or a timed one (planks, seconds)
  const lo = +m[2], hi = m[3] ? Math.max(+m[3], lo) : lo;
  const today = setsOn(db, ex.name, k).filter((x) => x.reps > 0);
  const judged = today.length ? { sets: today, label: "Today" } : (() => {
    const last = lastSets(db, ex.name, k);
    const sets = last ? last.sets.filter((x) => x.reps > 0) : [];
    return sets.length ? { sets, label: "Last" } : null;
  })();
  if (!judged) return { kind: "none", text: "Log a session to get a progression cue" };
  const { sets, label } = judged;
  const detail = label + ": " + fmtSession(sets);
  if (sets.some((x) => x.reps < lo)) return { kind: "hold", text: "Hold weight — lock in target reps", detail };
  if (label === "Today") {
    const target = prescribedSets(ex);
    if (sets.length < target) return { kind: "build", text: "Keep going — " + sets.length + " of " + target + " sets logged", detail };
  }
  const sameWeight = sets.every((x) => x.wt === sets[0].wt);
  if (sets.every((x) => x.reps >= hi) && sameWeight) {
    if (!sets[0].wt) return { kind: "progress", text: "Ready to progress: add reps", detail };
    const inc = progressionStep(ex.name);
    return { kind: "progress", text: "Ready to progress: +" + inc + " lb", detail, inc };
  }
  return { kind: "build", text: "Build reps toward top of range", detail };
}
