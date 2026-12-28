/* The stored document. Shapes match what the classic app wrote; see sync.js for how they merge. */

export type DayKind = "push" | "pull" | "legs" | "arms" | "full" | "soccer" | "rest";

export interface Exercise {
  name: string;
  scheme?: string;
  target: number;
  done: number;
  added?: boolean;
  ts?: number;
}
export interface DayLog {
  kind?: DayKind | null;
  exercises?: Exercise[];
  finished?: boolean;
  done?: boolean;
  sets?: Record<string, number>;
}
/* id is set on sets logged from a workout card, so undo and edits touch exactly that set */
export interface Lift { lift: string; wt: number; reps: number; d: string; ts?: number; rev?: number; id?: string }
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
export interface PlannedRun { d: string; type: RunType; mi: number; note: string; steps?: Step[] | null; phase?: string; edited?: boolean }
export type PlanEdit = { removed: true } | { removed?: false; type?: RunType; mi?: number; note?: string; steps?: Step[] | null } | null;
export interface Race { d: string; name: string; where?: string; dist?: string; goal?: boolean; done?: boolean; result?: string; removed?: boolean }
export interface RunProfile {
  goalRace?: string; goalSec?: number | null;
  ref?: { m: number; sec: number; label: string; date?: string; dist?: string; manual?: boolean };
  days: number[]; longDay: number; qualityDay: number; weeklyMi: number; longMi: number; push: boolean;
  created: string; peakLong?: number; builtAt?: number;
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
  proteinTarget?: number;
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
  /* a protein floor stored by an older build or the coach, read if present */
  proteinTarget?: number;
  profile?: { proteinTarget?: number } | null;
  runShoe?: Record<string, string>;
  readyApplied?: Record<string, { from?: { type: RunType; mi: number; note: string }; ts?: number; undone?: boolean } | null>;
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
}
export interface Strava { acts: Activity[]; fetchedAt: number; connected: boolean | null; athlete: { name?: string } | null }
