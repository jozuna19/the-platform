/* The stored document. Shapes match what the classic app wrote; see sync.js for how they merge. */

/* the kinds the app ships with; they are defaults, not the whole list */
export type BuiltinKind = "push" | "pull" | "legs" | "arms" | "full" | "soccer" | "rest";
/* any lift day he has: a built-in, or the id of a day he made (a key of Doc.programs) */
export type DayKind = BuiltinKind | (string & {});

/* ---------- the stored weekly split and lift programs ---------- */
export type RunRole = "quality" | "easy" | "long" | "none";
/* one weekday: a lift day, "rest" or null, and what the run that day is for. Both may be set (Pull + quality).
 * quality: when he made this a quality day, and which other weekdays held a quality run then. Two quality days that
 * don't know of each other came from a merge of two devices, not from him. */
export interface SplitEntry { lift: DayKind | null; run: RunRole; quality?: { ts: number; with: number[] }; ts?: number }
export type PriorityMuscle = "upperChest" | "lateralDelts" | "rearDelts" | "lats" | "biceps";
/* wt is the starting load when there is no history; est marks a guess. muscles: which priority muscles the
 * exercise counts toward, for a name the built-in rules don't know. wtAt/schemeAt: when the plan last set the
 * weight or reps, so a new plan weight beats the last session's. */
export interface ProgramItem { name: string; scheme: string; wt: number; est?: boolean; muscles?: PriorityMuscle[]; wtAt?: number; schemeAt?: number }
/* a named lift day. removed: gone from every picker, kept so old logs still have a name */
export interface TrainingDay { name: string; items: ProgramItem[]; focus?: string; removed?: boolean; ts?: number }
/* one date's adjustment to the lift day: another day's program, sets to drop per exercise, or planned weights.
 * cleared: it was taken back. The record stays, with its time, so an old copy on another device can't bring it back. */
export type LiftPlanEdit = { kind?: DayKind; drop?: number; wt?: Record<string, number>; cleared?: boolean; ts?: number } | null;

/* ---------- suggested plan updates ---------- */
export interface ProgramEdit {
  action: "add" | "remove" | "swap" | "set";
  exercise: string; with?: string; scheme?: string; wt?: number; muscles?: PriorityMuscle[];
}
/* an exercise for a new day: what is left out comes from his other programs, or a default */
export interface NewExercise { name: string; scheme?: string; wt?: number; muscles?: PriorityMuscle[] }
export interface RunEdit { type?: RunType; mi?: number; note?: string; steps?: Step[] | null }
export interface RebuildInput { goalTime?: string; weeklyMi?: number; longMi?: number; push?: boolean; resultDist?: string; resultTime?: string }
export type Change =
  | { op: "split"; dow: number; lift?: DayKind | null; run?: RunRole }
  | { op: "addDay"; id: string; name: string; items: NewExercise[]; dow?: number }
  | { op: "removeDay"; id: string }
  | { op: "renameDay"; id: string; name: string }
  | { op: "program"; id: string; edits: ProgramEdit[] }
  | { op: "targets"; train?: Partial<Targets>; rest?: Partial<Targets>; steps?: number }
  | { op: "run"; date: string; edit?: RunEdit; skip?: boolean; moveTo?: string }
  | { op: "lift"; date: string; kind?: DayKind; drop?: number; wt?: Record<string, number> }
  | { op: "pace"; s: number }
  | { op: "rebuild"; input: RebuildInput }
  | { op: "race"; name: string; change: Partial<Race> | null };
/* a change the Coach proposed, waiting for him. The plan engine's own suggestions are worked out on each
 * device from the same data, so only his answer to one (Doc.resolved) is stored. */
export interface StoredSuggestion { title: string; reason: string; changes: Change[]; created: string; status: "pending" | "accepted" | "dismissed"; ts: number }
export interface Resolution { status: "accepted" | "dismissed" | "open"; ts: number }

export interface Exercise {
  name: string;
  scheme?: string;
  target: number;
  done: number;
  added?: boolean;
  /* a weight planned for this day only */
  wt?: number;
  ts?: number;
  /* when Undo put it back after a delete, so it outlives the delete's tombstone */
  rev?: number;
  /* the superset it is in that day: exercises with the same id belong together. null once he took it out; the later
   * supersetTs wins when devices merge */
  superset?: string | null;
  supersetTs?: number;
}
export interface DayLog {
  kind?: DayKind | null;
  exercises?: Exercise[];
  finished?: boolean;
  /* when he last tapped Finish; means nothing while finished is false */
  finishedAt?: number;
  done?: boolean;
  sets?: Record<string, number>;
}
/* id is set on sets logged from a workout card, so undo and edits touch exactly that set and it merges as one
 * set on every device. rev: when it was last edited, or put back by Undo. warm: a warm-up, which counts toward nothing
 * (sets done, volume, bests, progression). rpe: how hard it was, 1 to 10 in halves. counted: on a warm-up without an
 * id, its card counted it as a set before it was marked, so unmarking it puts the count back. */
export interface Lift { lift: string; wt: number; reps: number; d: string; ts?: number; rev?: number; id?: string; warm?: true; rpe?: number; counted?: true }
export interface ManualRun { mi: number; t: string; d: string; ts?: number }
export interface Weight { d: string; v: number }
/* Daily Stack manual habits for one day. Each habit carries when it was last tapped, so an uncheck on one
 * device beats an older check on another, and two devices tapping different habits both keep theirs. */
export interface StackDay { creatine?: boolean; creatineTs?: number; electrolytes?: boolean; electrolytesTs?: number; ts?: number }
export interface Food {
  name: string; amt?: string; cal: number; protein: number; carbs?: number; fat?: number; fiber?: number;
  /* id: stable across edits, so two devices editing one entry merge to one entry (entries logged by older
   * builds have none and merge by [ts, name, amt, cal]). rev: when it was last edited (an id-bearing entry), or
   * when an edit changed a legacy entry's sync key, so it outlives the old key's tombstone */
  meal?: MealSlot; src?: string; ts?: number; rev?: number; id?: string;
}
export type MealSlot = "breakfast" | "lunch" | "dinner" | "snack";
export interface SavedMeal { name: string; items: Food[]; ts?: number }
export interface Macros { cal: number; protein: number; carbs: number; fat: number; fiber: number }
export interface Recipe { name: string; per: Macros; ts?: number }
export interface ChatMessage { role: "user" | "assistant" | "act" | "bot"; content: string; ts?: number }
export interface Feel { mood: string | null; tags: string[]; ts?: number }
export interface CoachCard { key?: string; headline: string; why: string; call: string; ts?: number }
export type RunType = "easy" | "tempo" | "interval" | "long" | "race" | "shake";
export interface Step {
  k: "wu" | "cd" | "easy" | "rep" | "strides";
  mi?: number; z?: string; n?: number; dist?: number; min?: number; rest?: string;
}
export interface PlannedRun { d: string; type: RunType; mi: number; note: string; steps?: Step[] | null; phase?: string; edited?: boolean;
  /* a past generated run from before a split change: still shown, though its weekday is no longer a run day */
  kept?: boolean }
/* a removed run he skipped keeps what it was (type, mi, note, steps), so the plan can still adapt to the miss */
export type RemovedRun = { removed: true; skipped?: true; movedTo?: string; type?: RunType; mi?: number; note?: string; steps?: Step[] | null; ts?: number };
export type EditedRun = { removed?: false; type?: RunType; mi?: number; note?: string; steps?: Step[] | null; ts?: number };
/* an edit that was taken back. The record stays, with its time, so an old copy on another device can't bring the edit
 * back. removed: the plan has no run of its own that day, which is all an older build understands of it. */
export type ClearedRun = { cleared: true; ts: number; removed?: true };
export type PlanEdit = RemovedRun | EditedRun | ClearedRun | null;
export interface Race { d: string; name: string; where?: string; dist?: string; goal?: boolean; done?: boolean; result?: string; removed?: boolean }
export interface RunProfile {
  goalRace?: string; goalSec?: number | null;
  ref?: { m: number; sec: number; label: string; date?: string; dist?: string; manual?: boolean };
  days: number[]; longDay: number; qualityDay: number; weeklyMi: number; longMi: number; push: boolean;
  created: string; peakLong?: number; builtAt?: number;
  /* the split's run roles this plan was built for ("3quality 5easy 6long"); absent on older plans */
  roles?: string;
  /* seconds per mile added to the training paces (never goal pace). Only while fitness still rests on `basis`. */
  paceAdj?: { s: number; basis: string };
}
export interface Shoe { id: string; name: string; limit: number; startMi: number; added: string; retired?: boolean }
export interface Targets { cal: number; p: number; c: number; f: number; fib: number }
export interface Settings {
  eatBack?: boolean; netCarbs?: boolean; targets?: { train?: Targets; rest?: Targets } | null;
  coachTone?: "direct" | "encouraging"; voiceReplies?: boolean; voiceName?: string;
  voiceEngine?: "device" | "eleven"; elevenVoiceId?: string; elevenVoiceName?: string; defaultShoe?: string | null;
  /* which pair was the default from when ("YYYY-MM-DDTHH:MM", "" = always); keeps old runs on their shoes */
  shoeHistory?: { id: string | null; from: string }[];
  /* daily protein floor in grams, when he has set one (the Daily Stack and the protein-gap card use 190 otherwise) */
  proteinTarget?: number | null;
  /* daily step goal, when he has set one (10,000 otherwise) */
  stepTarget?: number | null;
  /* post finished sessions to Strava. Off unless he turned it on; ts is when he last changed it, and only sessions
   * completed after that are posted */
  stravaPost?: { on: boolean; ts: number };
}

export interface Doc {
  meta: { updated: number; deleted: Record<string, number> };
  log: Record<string, DayLog>;
  weights: Weight[];
  waist: unknown[];
  lifts: Lift[];
  runs: ManualRun[];
  food: Record<string, Food[]>;
  dtype: Record<string, "train" | "rest">;
  meals: SavedMeal[];
  chat: ChatMessage[];
  memory: string[];
  recipes: Recipe[];
  feel: Record<string, Feel>;
  coachToday: Record<string, CoachCard>;
  runPlan: Record<string, PlanEdit>;
  races: Record<string, Partial<Race> | null>;
  settings: Settings;
  runProfile: RunProfile | null;
  genPlan: PlannedRun[] | null;
  shoes: Shoe[] | null;
  stack: Record<string, StackDay>;
  /* weekday 0 (Sun) to 6: always all seven, seeded with the default split */
  split: Record<number, SplitEntry>;
  programs: Record<string, TrainingDay>;
  liftPlan: Record<string, LiftPlanEdit>;
  suggestions: Record<string, StoredSuggestion>;
  /* his answer to each suggestion, by fingerprint: an answered one never comes back */
  resolved: Record<string, Resolution>;
  /* a protein floor stored by an older build or the coach, read if present */
  proteinTarget?: number;
  profile?: { proteinTarget?: number } | null;
  runShoe?: Record<string, string>;
  readyApplied?: Record<string, { from?: { type: RunType; mi: number; note: string; steps?: Step[] | null }; ts?: number; undone?: boolean } | null>;
}

/* Apple Health, read from the backend's own store and never written into the document. */
export interface HealthWorkout { type?: string; min?: number; kcal?: number; mi?: number; start?: string; raw?: any }
export interface HealthDay {
  kcalToday?: number;
  workouts?: HealthWorkout[];
  metrics?: { steps?: number; move?: number; exerciseMin?: number; distanceMi?: number };
  recovery?: { hrv?: number; rhr?: number; sleepHrs?: number };
  body?: { weightLb?: number };
  updated?: number;
}
export type Health = Record<string, HealthDay>;

export interface Activity {
  id: number; name: string; type: string; date: string; start?: string; mi: number; min: number;
  paceSec: number; hr?: number; elevFt: number; cadence?: number; workoutType?: number;
  maxHr?: number; suffer?: number;
}
export interface Strava {
  acts: Activity[]; fetchedAt: number; connected: boolean | null; athlete: { name?: string } | null;
  /* has he let the app add activities (the activity:write scope)? */
  canPost?: boolean;
}
