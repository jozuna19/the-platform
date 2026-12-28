import type { Health, Doc, Weight } from "../data/types";
import { addDays, gapDays } from "./dates";

/* about 240 lb now, cutting to 195-200 */
export const START_WEIGHT = 240;
export const GOAL_WEIGHT = 195;
export const GOAL_RANGE = "195–200";
export const GOAL_HI = 200;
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

/* ---------- weight trend ---------- */
/* For each weigh-in, the mean of every weigh-in dated that day or in the 6 calendar days before it.
 * Calendar days, not array entries: a gap in logging shrinks the window instead of reaching further back. */
export function rollingAvg(points: Weight[]): number[] {
  return points.map((p) => {
    const from = addDays(p.d, -6);
    const seg = points.filter((q) => q.d >= from && q.d <= p.d);
    return seg.reduce((a, q) => a + q.v, 0) / seg.length;
  });
}

/* the weigh-ins the chart draws: the 30 calendar days up to the latest one (or the last 30 when sparse) */
export function chartWindow(w: Weight[], days = 30): Weight[] {
  if (!w.length) return [];
  const from = addDays(w[w.length - 1].d, -(days - 1));
  const inside = w.filter((x) => x.d >= from);
  return inside.length >= 2 ? inside : w.slice(-days);
}

export interface WeightChartModel {
  dots: { x: number; y: number; v: number; d: string }[];
  trend: { x: number; y: number; v: number }[];
  /* the 195–200 goal band; split when it sits far below the data and is drawn in its own strip under a break */
  band: { top: number; bottom: number; split: boolean; breakY?: number };
  spanDays: number;
}
/* Positions for the weight chart. X is by calendar date (a 5-day gap is 5× wider than a 1-day one).
 * The trend is the 7-calendar-day rolling average, computed over all weigh-ins so the first plotted day
 * still averages the days before it. */
export function weightChartModel(all: Weight[], W = 320, H = 96, padX = 6, padY = 8): WeightChartModel | null {
  const w = all.slice().sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
  const pts = chartWindow(w);
  if (pts.length < 2) return null;
  const avg = rollingAvg(w), byDay = new Map(w.map((p, i) => [p.d, avg[i]]));
  const trendV = pts.map((p) => byDay.get(p.d)!);
  const first = pts[0].d, spanDays = Math.max(1, gapDays(first, pts[pts.length - 1].d));
  const x = (d: string) => padX + (W - 2 * padX) * (gapDays(first, d) / spanDays);
  const values = [...pts.map((p) => p.v), ...trendV];
  let lo = Math.min(...values), hi = Math.max(...values);
  if (hi - lo < 2) { const mid = (hi + lo) / 2; hi = mid + 1; lo = mid - 1; }
  /* Including the band in one linear scale is fine while the data keeps most of the height. Far above it
   * (early in the cut) the data gets the top and the band a strip below a break, so the trend stays readable. */
  const split = lo - GOAL_HI > Math.max(6, (hi - lo) * 1.5);
  let y: (v: number) => number, band: WeightChartModel["band"];
  if (!split) {
    lo = Math.min(lo, GOAL_WEIGHT - 1);
    hi = Math.max(hi, GOAL_HI);
    y = (v) => padY + (H - 2 * padY) * (1 - (v - lo) / (hi - lo));
    band = { top: y(GOAL_HI), bottom: y(GOAL_WEIGHT), split: false };
  } else {
    const strip = 14, gap = 8, dataBottom = H - padY - strip - gap;
    y = (v) => padY + (dataBottom - padY) * (1 - (v - lo) / (hi - lo));
    band = { top: H - padY - strip, bottom: H - padY, split: true, breakY: dataBottom + gap / 2 };
  }
  return {
    dots: pts.map((p) => ({ x: x(p.d), y: y(p.v), v: p.v, d: p.d })),
    trend: pts.map((p, i) => ({ x: x(p.d), y: y(trendV[i]), v: trendV[i] })),
    band,
    spanDays,
  };
}
