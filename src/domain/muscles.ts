import type { BuiltinKind, DayKind, Doc, RunType } from "../data/types";
import { addDays } from "./dates";
import { allItems, chosenKind, LIBRARY, sessionFor, workingLifts, workingSetsOn } from "./training";

/* Order matters: the 3D mesh stores 1 + this index on every vertex (0 is unlabelled body). */
export const MUSCLES = ["upperChest", "lats", "delts", "biceps", "triceps", "core", "quads", "hamstrings", "glutes", "calves"] as const;
export type Muscle = (typeof MUSCLES)[number];
export const MUSCLE_NAMES: Record<Muscle, string> = {
  upperChest: "Chest", lats: "Back & lats", delts: "Delts", biceps: "Biceps", triceps: "Triceps",
  core: "Core", quads: "Quads", hamstrings: "Hamstrings", glutes: "Glutes", calves: "Calves",
};
export interface Targets { primary: Muscle[]; secondary: Muscle[] }

const t = (primary: Muscle[], secondary: Muscle[] = []): Targets => ({ primary, secondary });

/* First match wins, so the specific patterns come first: "Rear Delt Fly" is a shoulder move before it is
 * a fly, "Incline DB Curl" is a curl before it is incline work, and "Chest-Supported Row" is a row. */
const RULES: [RegExp, Targets][] = [
  [/calf/, t(["calves"])],
  [/leg curl|ham(string)? curl|nordic/, t(["hamstrings"], ["calves"])],
  [/leg extension/, t(["quads"])],
  [/hip thrust|glute bridge/, t(["glutes"], ["hamstrings"])],
  [/rdl|romanian|stiff.?leg|good morning/, t(["hamstrings", "glutes"], ["lats", "core"])],
  [/back extension|hyperextension/, t(["glutes", "hamstrings"], ["lats"])],
  [/deadlift/, t(["glutes", "hamstrings"], ["quads", "lats", "core"])],
  [/squat|leg press|lunge|step.?up/, t(["quads", "glutes"], ["hamstrings", "core"])],
  [/plank|crunch|ab wheel|leg raise|russian|sit.?up|core/, t(["core"])],
  [/rear delt|reverse fly|reverse pec/, t(["delts"], ["lats"])],
  [/face pull/, t(["delts"], ["lats", "biceps"])],
  [/lateral|side raise/, t(["delts"])],
  [/overhead tri|triceps|tricep|pushdown|skull|kickback/, t(["triceps"])],
  [/curl/, t(["biceps"])],
  [/upright row|shrug/, t(["delts", "lats"])],
  [/row|pulldown|pull.?down|pull.?up|chin|pullover|lat /, t(["lats"], ["biceps", "delts"])],
  [/dip/, t(["triceps", "upperChest"], ["delts"])],
  [/incline/, t(["upperChest", "delts"], ["triceps"])],
  [/fly|pec deck|crossover/, t(["upperChest"], ["delts"])],
  [/bench|chest|push.?up/, t(["upperChest"], ["delts", "triceps"])],
  [/overhead press|arnold|shoulder press|military|ohp/, t(["delts"], ["triceps", "upperChest", "core"])],
];

export function musclesFor(exercise: string): Targets {
  const n = exercise.toLowerCase();
  return RULES.find(([re]) => re.test(n))?.[1] ?? t([]);
}

/* for a built-in day with no exercises to read the muscles from */
const KIND: Record<BuiltinKind, Targets> = {
  legs: t(["quads", "glutes", "hamstrings", "calves"], ["core"]),
  push: t(["upperChest", "delts", "triceps"], ["core"]),
  pull: t(["lats", "biceps"], ["delts", "core"]),
  arms: t(["delts", "biceps", "triceps"]),
  full: t(["upperChest", "lats", "quads", "glutes"], ["delts", "hamstrings", "core"]),
  soccer: t(["quads", "calves", "hamstrings"], ["glutes", "core"]),
  rest: t([]),
};
const RUN: Partial<Record<RunType, Targets>> = {
  tempo: t(["calves", "hamstrings", "quads"], ["glutes", "core"]),
  long: t(["calves", "quads", "glutes"], ["hamstrings", "core"]),
  easy: t(["calves"], ["quads", "hamstrings", "glutes"]),
};
export const runMuscles = (type: RunType) => RUN[type] || RUN.easy!;

function merge(lists: Targets[]): Targets {
  const primary = new Set(lists.flatMap((x) => x.primary));
  const secondary = new Set(lists.flatMap((x) => x.secondary).filter((m) => !primary.has(m)));
  return { primary: MUSCLES.filter((m) => primary.has(m)), secondary: MUSCLES.filter((m) => secondary.has(m)) };
}

/* muscles worked by a day: its logged or planned exercises, else its kind */
export function dayMuscles(db: Doc, k: string, kind: DayKind | null): Targets {
  const session = sessionFor(db, k);
  if (session.exercises.length) return merge(session.exercises.map((x) => musclesFor(x.name)));
  return (kind && KIND[kind as BuiltinKind]) || t([]);
}

/* what was trained in the two days before k */
export function recovering(db: Doc, k: string): Muscle[] {
  const out = new Set<Muscle>();
  for (const d of [addDays(k, -1), addDays(k, -2)]) {
    const e = db.log[d];
    for (const x of e?.exercises || []) if (x.done > 0) musclesFor(x.name).primary.forEach((m) => out.add(m));
    for (const x of workingLifts(db)) if (x.d === d) musclesFor(x.lift).primary.forEach((m) => out.add(m));
    if (e?.done && chosenKind(db, d) === "soccer") KIND.soccer.primary.forEach((m) => out.add(m));
  }
  return MUSCLES.filter((m) => out.has(m));
}

export function muscleStatus(db: Doc, muscle: Muscle, k: string) {
  const hits = (name: string) => musclesFor(name).primary.includes(muscle);
  const lifts = workingLifts(db);
  let lastDay = "";
  for (const x of lifts) if (x.d <= k && x.d > lastDay && hits(x.lift)) lastDay = x.d;
  const week = addDays(k, -6);
  const sets = lifts.filter((x) => x.d >= week && x.d <= k && hits(x.lift)).length;
  const today = sessionFor(db, k).exercises.filter((x) => hits(x.name)).map((x) => ({ name: x.name, done: workingSetsOn(db, x.name, k).length, target: x.target }));
  const all = [...new Set([...allItems(db).map((x) => x.name),...Object.values(LIBRARY).flat()])];
  return { lastDay, sets, today, library: all.filter(hits).slice(0, 6) };
}
