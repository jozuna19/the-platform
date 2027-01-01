/* The weekly split and the lift programs, read from the stored document. Nothing outside this file reads
 * doc.split or doc.programs directly, so a day he adds, renames or moves shows up everywhere at once.
 * The defaults live in sync.js (DEFAULT_SPLIT, DEFAULT_PROGRAMS), which seeds every document with them. */
import type { BuiltinKind, DayKind, Doc, ProgramItem, RunRole, RunType, SplitEntry } from "../data/types";
import { Sync } from "../data/sync";

export interface KindInfo { name: string; short: string; tag: string; focus: string; type?: string; cardio?: boolean; rest?: boolean; note?: string }

/* how the built-in kinds read. A lift day he made, or renamed, takes its name from the stored programs. */
export const DAY_KINDS: Record<BuiltinKind, KindInfo> = {
  push: { name: "Push", short: "Push", type: "upper", tag: "Chest · shoulders · triceps", focus: "Heavy pressing 2 reps shy of failure. Accessories closer to failure." },
  pull: { name: "Pull", short: "Pull", type: "upper", tag: "Back · biceps", focus: "Row and pull with intent. Leave 1-2 in the tank on the heavy rows." },
  legs: { name: "Lower", short: "Lower", type: "lower", tag: "Quads · hams · glutes · calves", focus: "Main lifts stop 2 reps short. Heavy legs from running? Drop a set, not the session." },
  arms: { name: "Shoulders & Arms", short: "Arms", type: "arms", tag: "Delts · biceps · triceps", focus: "Pump work. Moderate loads, full range." },
  full: { name: "Full body", short: "Full", type: "full", tag: "A bit of everything", focus: "One big lift per pattern, then accessories." },
  /* kept for days logged by older builds; no longer offered */
  soccer: { name: "Conditioning", short: "Cardio", cardio: true, tag: "Conditioning", focus: "Conditioning session. Electrolytes before, hydrate well." },
  rest: { name: "Rest", short: "Rest", rest: true, tag: "Recovery", focus: "No lifting. Hit protein, get your steps." },
};
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const isBuiltin = (k: string): k is BuiltinKind => has(DAY_KINDS, k);
const BUILTIN_ORDER = ["legs", "push", "pull", "arms", "full"];

export const DOW_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/* Monday first, as every screen shows the week */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];

/* ---------- lift days ---------- */
/* true for a kind that can be drawn: built in, or a lift day he has (or had: removed days still label old logs) */
export const isDayKind = (db: Doc, k: unknown): k is DayKind => typeof k === "string" && (isBuiltin(k) || has(db.programs, k));
export const isLiftKind = (db: Doc, k: DayKind | null | undefined): k is DayKind => isDayKind(db, k) && k !== "rest" && k !== "soccer";
/* a lift day that can be planned: it exists and hasn't been removed */
export const isActiveDay = (db: Doc, k: unknown): k is DayKind => typeof k === "string" && has(db.programs, k) && !db.programs[k].removed;

/* a label for the week strip: the name when it fits, else its first short word ("Shoulders & Arms" is "Arms") */
function shortName(name: string): string {
  if (name.length <= 7) return name;
  const words = name.split(/[^\p{L}\p{N}]+/u).filter((w) => w && !/^(and|day)$/i.test(w));
  return words.find((w) => w.length > 2 && w.length <= 7) || (words[0] || name).slice(0, 7);
}
const names = (items: ProgramItem[]) => items.map((x) => x.name.toLowerCase()).join("|");

export function kindInfo(db: Doc, k: DayKind): KindInfo {
  const day = has(db.programs, k) ? db.programs[k] : undefined;
  const base = isBuiltin(k) ? DAY_KINDS[k] : undefined;
  if (!day) return base || { name: k, short: shortName(k), tag: "", focus: "" };
  const untouched = !!base && names(day.items) === names(Sync.DEFAULT_PROGRAMS[k]?.items || []);
  const tag = untouched ? base.tag : day.items.slice(0, 3).map((x) => x.name).join(" · ") || "No exercises yet";
  return {
    name: day.name, short: base && day.name === base.name ? base.short : shortName(day.name), tag,
    focus: day.focus || (untouched ? base.focus : "Main lifts stop 2 reps short. Accessories closer to failure."),
    type: untouched ? base.type : undefined,
  };
}
/* the lift days he can pick, built-ins first, then his own by name */
export function liftDays(db: Doc): DayKind[] {
  const own = Object.keys(db.programs).filter((k) => !BUILTIN_ORDER.includes(k)).sort((a, b) => db.programs[a].name.localeCompare(db.programs[b].name));
  return [...BUILTIN_ORDER, ...own].filter((k) => isActiveDay(db, k));
}
export const kindOrder = (db: Doc): DayKind[] => [...liftDays(db), "rest"];
export const programItems = (db: Doc, k: DayKind | null | undefined): ProgramItem[] => (k && has(db.programs, k) ? db.programs[k].items : []);
/* every stored exercise, current days before removed ones */
export const allItems = (db: Doc): ProgramItem[] => {
  const days = Object.values(db.programs);
  return [...days.filter((d) => !d.removed), ...days.filter((d) => d.removed)].flatMap((d) => d.items);
};
/* a name as he might say it: no case, punctuation or "day" */
export const plain = (s: string) => s.toLowerCase().replace(/&/g, " and ").replace(/\bday\b/g, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/* the one of these days he means: by its name, else by its id */
function named(db: Doc, days: DayKind[], text: unknown): DayKind | null {
  const t = typeof text === "string" ? plain(text) : "";
  return t ? days.find((k) => plain(db.programs[k].name) === t) ?? days.find((k) => plain(k) === t) ?? null : null;
}
/* the lift day he means by a name or an id: "Shoulders & Arms", "shoulders and arms day", "arms" */
export const findDay = (db: Doc, text: unknown): DayKind | null => named(db, liftDays(db), text);
/* the same among the days he removed, for bringing one back */
export const findRemovedDay = (db: Doc, text: unknown): DayKind | null => named(db, Object.keys(db.programs).filter((k) => db.programs[k].removed), text);
/* an id for a new day, from its name; never one that is taken, even by a removed day */
export function newDayId(db: Doc, name: string): string {
  const base = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32) || "day";
  for (let n = 1; ; n++) {
    const id = n === 1 ? base : base + "_" + n;
    if (!isBuiltin(id) && !has(db.programs, id) && Sync.LIFT_ID.test(id)) return id;
  }
}

/* ---------- the week ---------- */
export const ROLE_LABEL: Record<RunRole, string> = { quality: "Tempo", easy: "Easy", long: "Long", none: "" };
const ROLE_TYPE: Record<Exclude<RunRole, "none">, RunType> = { quality: "tempo", easy: "easy", long: "long" };

export interface SplitDay { lift: DayKind | null; role: RunRole; run?: RunType; label: string; text: string }
const entry = (db: Doc, dow: number): SplitEntry => db.split[dow] || Sync.DEFAULT_SPLIT[dow];
/* A week holds one long run: if two devices each set one, the earlier day keeps it and the other runs easy. */
function roleOn(db: Doc, dow: number): RunRole {
  const role = entry(db, dow).run;
  return role === "long" && WEEK_ORDER.find((d) => entry(db, d).run === "long") !== dow ? "easy" : role;
}
/* One weekday. `lift` is null on a run-only day and "rest" when nothing is planned. A suggestion: whatever he
 * picks for a date wins. */
export function splitDay(db: Doc, dow: number): SplitDay {
  const role = roleOn(db, dow), stored = entry(db, dow).lift;
  const lifts = isActiveDay(db, stored) ? stored : null; // a day removed on another device plans nothing
  const lift = lifts ?? (role === "none" ? "rest" : null);
  const runText = role === "none" ? "" : ROLE_LABEL[role] + " run";
  return {
    lift, role, run: role === "none" ? undefined : ROLE_TYPE[role],
    label: lift ? kindInfo(db, lift).short : ROLE_LABEL[role],
    text: [lift ? kindInfo(db, lift).name : "", runText].filter(Boolean).join(" + "),
  };
}
/* "Mon Lower, Tue Push, Wed Tempo run, Thu Pull, Fri Easy run, Sat Long run, Sun Rest" */
export const splitText = (db: Doc) => WEEK_ORDER.map((d) => DOW_NAMES[d] + " " + splitDay(db, d).text).join(", ");

/* The split's run days, Monday first: the one source of truth for which days the run plan may use. */
export const splitRunDays = (db: Doc): { dow: number; role: Exclude<RunRole, "none">; type: RunType }[] =>
  WEEK_ORDER.flatMap((dow) => { const d = splitDay(db, dow); return d.run ? [{ dow, role: d.role as Exclude<RunRole, "none">, type: d.run }] : []; });
export const isSplitRunDow = (db: Doc, dow: number) => roleOn(db, dow) !== "none";
/* The run schedule as a run profile stores it. longDay and qualityDay are -1 when the split has none. */
export function splitRunSchedule(db: Doc): { days: number[]; longDay: number; qualityDay: number } {
  const days = splitRunDays(db);
  return {
    days: days.map((x) => x.dow),
    longDay: days.find((x) => x.role === "long")?.dow ?? -1,
    qualityDay: days.find((x) => x.role === "quality")?.dow ?? -1,
  };
}
/* which run each day is for, as one string: a plan built for another signature gets refitted */
export const runRoles = (db: Doc) => splitRunDays(db).map((x) => x.dow + x.role).join(" ");
