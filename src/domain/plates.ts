/* Barbell plate math for the set logger: what goes on each side of a standard 45 lb bar. */
import { parseScheme } from "./training";

export const BAR_LB = 45;
/* the plates in the gym, heaviest first; loaded greedily, the same on both sides */
export const PLATES = [45, 25, 10, 5, 2.5] as const;

export type PlateLoad =
  | { ok: true; empty: boolean; perSide: number[]; text: string }
  | { ok: false; reason: "invalid" | "light" | "uneven"; text: string };

/* "2×45 + 25": counts grouped, heaviest first */
export function fmtPlates(perSide: number[]): string {
  const groups: [number, number][] = [];
  for (const p of perSide) {
    const last = groups[groups.length - 1];
    if (last && last[0] === p) last[1]++;
    else groups.push([p, 1]);
  }
  return groups.map(([p, n]) => (n > 1 ? n + "×" + p : String(p))).join(" + ");
}

/* The plates per side for a total barbell weight. Below the bar, a weight that isn't a 5 lb step (2.5 lb a
 * side), or junk gives a short note instead, never negative or fractional plates. */
export function plateLoad(total: number): PlateLoad {
  if (typeof total !== "number" || !isFinite(total) || total <= 0) return { ok: false, reason: "invalid", text: "Enter a weight to see the plates" };
  if (total < BAR_LB) return { ok: false, reason: "light", text: "Under the " + BAR_LB + " lb bar" };
  /* tenths of a pound, so 2.5 lb steps are whole numbers and nothing drifts */
  const side = Math.round(((total - BAR_LB) / 2) * 10);
  if (Math.abs((total - BAR_LB) / 2 * 10 - side) > 1e-6 || side % 25 !== 0) {
    const down = BAR_LB + Math.floor((total - BAR_LB) / 5) * 5, up = down + 5;
    return { ok: false, reason: "uneven", text: "Not loadable in 2.5 lb plates · try " + down + " or " + up + " lb" };
  }
  if (side === 0) return { ok: true, empty: true, perSide: [], text: "Empty bar" };
  const perSide: number[] = [];
  let left = side;
  for (const p of PLATES) {
    const t = p * 10;
    while (left >= t) { perSide.push(p); left -= t; }
  }
  return { ok: true, empty: false, perSide, text: fmtPlates(perSide) + " per side" };
}

/* Lifts done with a standard barbell. Anything with a dumbbell, cable, machine, other bar or no load is out,
 * even when it shares a word with a barbell lift ("Incline DB Press", "Smith Squat", "Trap-Bar Deadlift"). */
const NOT_BARBELL = new RegExp([
  "\\b(db|dbs|dumbbells?|kb|kettlebells?|cables?|machine|smith|bands?|banded|ez|trap|hex|landmine|ssb|safety)\\b",
  "leg press", "hack squat", "split squat", "lunge", "step.?up", "pistol", "goblet", "sissy", "jump", "air squat", "bodyweight",
  "single.?(leg|arm)", "pulldown", "pull.?up", "chin.?up", "push.?up", "\\bdips?\\b", "plank", "chest.?supported", "pec deck", "sled", "wall",
].join("|"));
const BARBELL = new RegExp([
  "\\bbarbell\\b", "\\bbb\\b", "\\bsquats?\\b", "\\bbench\\b", "deadlifts?", "\\brdl\\b", "overhead press", "\\bohp\\b", "military press",
  "push press", "strict press", "floor press", "pendlay", "bent.?over row", "good morning", "power clean", "hang clean", "clean and jerk", "snatch",
].join("|"));
export function isBarbellLift(name: string, scheme?: string): boolean {
  const n = (name || "").toLowerCase();
  if (!n.trim() || (scheme && parseScheme(scheme).timed)) return false; // timed work isn't loaded on a bar
  return BARBELL.test(n) && !NOT_BARBELL.test(n);
}
