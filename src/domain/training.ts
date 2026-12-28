import type { DayKind, DayLog, Doc, Exercise, Lift, RunType } from "../data/types";
import type { Store } from "../data/store";
import { dowOf } from "./dates";

export interface KindInfo { name: string; short: string; tag: string; focus: string; type?: string; cardio?: boolean; rest?: boolean; note?: string }

export const DAY_KINDS: Record<DayKind, KindInfo> = {
  push: { name: "Push", short: "Push", type: "upper", tag: "Chest · shoulders · triceps", focus: "Heavy pressing 2 reps shy of failure. Accessories closer to failure." },
  pull: { name: "Pull", short: "Pull", type: "upper", tag: "Back · biceps", focus: "Row and pull with intent. Leave 1-2 in the tank on the heavy rows." },
  legs: { name: "Lower", short: "Lower", type: "lower", tag: "Quads · hams · glutes · calves", focus: "Main lifts stop 2 reps short. Heavy legs from running? Drop a set, not the session." },
  arms: { name: "Shoulders & Arms", short: "Arms", type: "arms", tag: "Delts · biceps · triceps", focus: "Pump work. Moderate loads, full range." },
  full: { name: "Full body", short: "Full", type: "full", tag: "A bit of everything", focus: "One big lift per pattern, then accessories." },
  soccer: { name: "Soccer", short: "Soccer", cardio: true, tag: "Conditioning", focus: "This is your conditioning. Electrolytes before, hydrate hard.", note: "~2.5 hrs." },
  rest: { name: "Rest", short: "Rest", rest: true, tag: "Recovery", focus: "No lifting. Hit protein, get your steps." },
};
export const KIND_ORDER: DayKind[] = ["legs", "push", "pull", "arms", "full", "soccer", "rest"];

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

const ALIASES: Record<string, string> = { squat: "back squat", planks: "plank", "leg extensions": "leg extension" };
export const liftKey = (name: string) => { const n = name.trim().toLowerCase(); return ALIASES[n] || n; };

/* the kind he chose (or, for old logs, the legacy weekday label) */
export function chosenKind(db: Doc, k: string): DayKind | null {
  const e = db.log[k];
  if (!e) return null;
  if (e.kind) return e.kind;
  if (e.exercises?.length || e.done || e.finished || e.sets) return LEGACY_KIND[dowOf(k)] ?? null;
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
  if (!e.kind && s.kind) e.kind = s.kind;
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
/* Target for set i (0-based): today's own adjustment carries forward, else the same set last time, else the program. */
export function prefill(db: Doc, ex: Exercise, k: string, i: number): Prefill {
  const scheme = parseScheme(ex.scheme);
  const last = lastSets(db, ex.name, k);
  const lastAt = (n: number) => last?.sets[Math.min(n, last.sets.length - 1)];
  const today = setsOn(db, ex.name, k);
  const prev = today[today.length - 1];
  if (prev) {
    const planned = lastAt(today.length - 1);
    const followsPlan = planned && planned.wt === prev.wt && planned.reps === prev.reps;
    const next = followsPlan ? lastAt(i)! : prev;
    return { wt: next.wt, reps: next.reps, source: followsPlan ? "last" : "today" };
  }
  const before = lastAt(i);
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

export function logSet(store: Store, k: string, name: string, wt: number, reps: number): { pr: boolean } {
  const e = materialize(store, k);
  const ex = findExercise(e.exercises, name);
  if (!ex) return { pr: false };
  const best = bestWeight(store.db, ex.name);
  store.db.lifts.push({ lift: ex.name, wt, reps, d: k, ts: store.stamp() });
  if (ex.done >= ex.target) ex.target = ex.done + 1;
  ex.done += 1;
  store.save();
  return { pr: best !== null && wt > best };
}

export function undoSet(store: Store, k: string, name: string) {
  const ex = findExercise(store.db.log[k]?.exercises || [], name);
  if (!ex || ex.done < 1) return;
  const record = setsOn(store.db, name, k)[ex.done - 1];
  ex.done -= 1;
  store.db.log[k].finished = false;
  if (record) store.remove("lifts", (db) => db.lifts, record);
  else store.save(); // a set ticked without a weight (classic app)
}

export function addExercise(store: Store, k: string, name: string, scheme = "3 × 10") {
  const e = materialize(store, k);
  if (findExercise(e.exercises, name)) return;
  e.exercises.push({ name, scheme, target: schemeTarget(scheme), done: 0, added: true, ts: store.stamp() });
  store.save();
}

export function removeExercise(store: Store, k: string, name: string) {
  const record = findExercise(materialize(store, k).exercises, name);
  if (record) store.remove(`log.${k}.exercises`, (db) => db.log[k]?.exercises, record);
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

export function setKind(store: Store, k: string, kind: DayKind) {
  store.update((db) => {
    const e = (db.log[k] ||= {});
    e.kind = kind;
    const info = DAY_KINDS[kind];
    if ((info.rest || info.cardio) && e.exercises && !e.exercises.length) delete e.exercises;
  });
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
