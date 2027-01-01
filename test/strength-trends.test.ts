// The estimated 1RM and best-set graphs: the numbers, and where the points go.
import { describe, expect, test } from "vitest";
import type { Lift } from "../src/data/types";
import { e1rm, isTimed, liftsLogged, strengthDays, strengthTrends, trendModel } from "../src/domain/strength";
import { doc } from "./pr3-helpers";

let ts = 1_700_000_000_000;
const set = (d: string, lift: string, wt: number, reps: number, extra: Partial<Lift> = {}): Lift => ({ lift, wt, reps, d, ts: (ts += 1000), ...extra });
const D1 = "2026-12-01", D2 = "2026-12-08", D3 = "2026-12-22";

describe("per day", () => {
  test("Epley", () => {
    expect(e1rm(300, 10)).toBe(400);
    expect(e1rm(185, 6)).toBeCloseTo(222);
  });
  test("best set is the heaviest, then the most reps; the 1RM comes from whichever set gives the most", () => {
    const db = doc({ lifts: [set(D1, "Bench", 185, 12), set(D1, "Bench", 225, 3), set(D1, "Bench", 225, 5), set(D1, "Bench", 225, 4)] });
    expect(strengthDays(db, "Bench")).toEqual([{ d: D1, best: { wt: 225, reps: 5 }, e1rm: 262.5 }]);
    const light = doc({ lifts: [set(D1, "Bench", 200, 15), set(D1, "Bench", 225, 1)] });
    expect(strengthDays(light, "Bench")).toEqual([{ d: D1, best: { wt: 225, reps: 1 }, e1rm: 300 }]);
  });
  test("one point a day in date order, whatever order they were logged in, under any name for the lift", () => {
    const db = doc({ lifts: [set(D3, "Back Squat", 315, 5), set(D1, "Squat", 275, 5), set(D2, "squat", 295, 5), set(D2, "Bench", 500, 5)] });
    expect(strengthDays(db, "Squat").map((x) => [x.d, x.best.wt])).toEqual([[D1, 275], [D2, 295], [D3, 315]]);
  });
  test("warm-ups are left out, and a day with only warm-ups has no point", () => {
    const db = doc({ lifts: [set(D1, "Bench", 315, 5, { warm: true }), set(D1, "Bench", 225, 5), set(D2, "Bench", 135, 10, { warm: true })] });
    expect(strengthDays(db, "Bench")).toEqual([{ d: D1, best: { wt: 225, reps: 5 }, e1rm: 262.5 }]);
  });
  test("a set with no reps, or a broken number, adds nothing", () => {
    const db = doc({ lifts: [set(D1, "Bench", 225, 0), { lift: "Bench", wt: "x", reps: 5, d: D2 }] });
    expect(strengthDays(db, "Bench").map((x) => x.d)).not.toContain(D1);
    expect(strengthTrends(db, "Bench").e1rm).toBeNull();
  });
});

describe("the trends", () => {
  test("weighted: both graphs, in lb", () => {
    const { e1rm: e, best } = strengthTrends(doc({ lifts: [set(D1, "Bench", 225, 5), set(D2, "Bench", 230, 5)] }), "Bench");
    expect(e).toMatchObject({ title: "Estimated 1RM", unit: "lb", points: [{ d: D1, v: 262.5, text: "263 lb" }, { d: D2, text: "268 lb" }] });
    expect(best).toMatchObject({ title: "Best set", unit: "lb", points: [{ v: 225, text: "225 lb × 5" }, { v: 230, text: "230 lb × 5" }] });
  });
  test("bodyweight: no 1RM to estimate, best set is the most reps", () => {
    const { e1rm: e, best } = strengthTrends(doc({ lifts: [set(D1, "Pull-up", 0, 8), set(D1, "Pull-up", 0, 11)] }), "Pull-up");
    expect(e).toBeNull();
    expect(best).toMatchObject({ unit: "reps", points: [{ v: 11, text: "11 reps" }] });
  });
  test("a hold is seconds, never a 1RM", () => {
    const db = doc({ log: { [D1]: { kind: "push", exercises: [{ name: "Weighted Hold", scheme: "3 × 45 s", target: 3, done: 1 }] } }, lifts: [set(D1, "Weighted Hold", 25, 60)] });
    expect(isTimed(db, "weighted hold")).toBe(true);
    expect(strengthTrends(db, "Weighted Hold")).toMatchObject({ e1rm: null, best: { points: [{ v: 25, text: "25 lb × 60 s" }] } });
  });
  test("nothing logged: no graphs", () => expect(strengthTrends(doc(), "Bench")).toEqual({ e1rm: null, best: null }));
  test("the exercises to pick from, the latest first, each once, without ones only warmed up", () => {
    const db = doc({ lifts: [set(D3, "Bench", 225, 5), set(D1, "Squat", 275, 5), set(D2, "Back Squat", 275, 5), set(D3, "Row", 45, 10, { warm: true })] });
    expect(liftsLogged(db)).toEqual(["Bench", "Back Squat"]);
  });
});

describe("where the points go", () => {
  const model = (...points: [string, number][]) => trendModel({ title: "t", unit: "lb", points: points.map(([d, v]) => ({ d, v, text: String(v) })) });
  test("across by date, so a longer break is a wider gap; up by value; all inside the plot", () => {
    const m = model([D1, 200], [D2, 210], [D3, 220]), [a, b, c] = m.dots;
    expect((c.x - b.x) / (b.x - a.x)).toBeCloseTo(2);
    expect(a.y).toBeGreaterThan(b.y);
    for (const p of m.dots) {
      expect(p.x).toBeGreaterThanOrEqual(m.pad.l); expect(p.x).toBeLessThanOrEqual(m.W - m.pad.r);
      expect(p.y).toBeGreaterThanOrEqual(m.pad.t); expect(p.y).toBeLessThanOrEqual(m.H - m.pad.b);
    }
    expect(m.ticks.map((t) => t.text)).toEqual(["200", "220"]);
  });
  test("one day, and days all the same, still have a readable scale", () => {
    for (const m of [model([D1, 225]), model([D1, 225], [D2, 225]), model([D1, 0])]) {
      for (const p of m.dots) expect(isFinite(p.x) && isFinite(p.y)).toBe(true);
      expect(m.ticks[0].text).not.toBe(m.ticks[1].text);
    }
  });
});
