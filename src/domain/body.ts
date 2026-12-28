import type { Health, Doc, Weight } from "../data/types";

/* about 240 lb now, cutting to 195-200 */
export const START_WEIGHT = 240;
export const GOAL_WEIGHT = 195;
export const GOAL_RANGE = "195–200";
export const RUNGS = [240, 230, 220, 210, 200, 195];

/* every weigh-in, oldest first: what he typed, plus Apple Health for the days he didn't */
export function weighIns(db: Doc, health: Health): Weight[] {
  const typed = new Set(db.weights.map((x) => x.d));
  const extra = Object.keys(health).filter((d) => !typed.has(d) && health[d].body?.weightLb).map((d) => ({ d, v: health[d].body!.weightLb! }));
  return db.weights.concat(extra).sort((a, b) => (a.d < b.d ? -1 : 1));
}

export function lastSync(health: Health, now = Date.now()) {
  const at = Object.values(health).reduce((a, d) => Math.max(a, d.updated || 0), 0);
  if (!at) return null;
  const min = Math.max(0, Math.floor((now - at) / 60000)), days = Math.floor(min / 1440);
  const ago = min < 1 ? "just now" : min < 60 ? min + " min ago" : !days ? Math.floor(min / 60) + " h ago" : days + (days === 1 ? " day ago" : " days ago");
  return { text: "Last synced " + ago, stale: days > 0 };
}
