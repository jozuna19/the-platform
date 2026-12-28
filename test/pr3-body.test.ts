// @vitest-environment happy-dom
// PR 3: the date-scaled weight trend with a 7-calendar-day average and the goal band.
import { h, render } from "preact";
import { describe, expect, test } from "vitest";
import type { Weight } from "../src/data/types";
import { chartWindow, GOAL_HI, GOAL_WEIGHT, rollingAvg, weightChartModel } from "../src/domain/body";
import { WeightChart } from "../src/ui/WeightChart";

const W = (d: string, v: number): Weight => ({ d, v });

describe("7-calendar-day rolling average", () => {
  test("averages weigh-ins dated that day and the 6 days before, not the previous 6 entries", () => {
    const pts = [W("2026-12-01", 240), W("2026-12-02", 238), W("2026-12-09", 236), W("2026-12-10", 234)];
    const avg = rollingAvg(pts);
    expect(avg[0]).toBe(240);
    expect(avg[1]).toBe(239);
    expect(avg[2]).toBe(236); // Dec 3–9 holds only Dec 9: the Dec 1–2 entries are outside the window
    expect(avg[3]).toBe(235); // Dec 4–10: Dec 9 and 10
  });
  test("a full week of daily weigh-ins is a plain 7-day mean, and day 8 drops day 1", () => {
    const pts = Array.from({ length: 8 }, (_, i) => W(`2026-12-0${i + 1}`, 230 - i));
    const avg = rollingAvg(pts);
    expect(avg[6]).toBeCloseTo((230 + 229 + 228 + 227 + 226 + 225 + 224) / 7);
    expect(avg[7]).toBeCloseTo((229 + 228 + 227 + 226 + 225 + 224 + 223) / 7);
  });
  test("crosses month ends by calendar", () => {
    const avg = rollingAvg([W("2026-11-25", 240), W("2026-12-01", 230), W("2026-12-02", 220)]);
    expect(avg[1]).toBe(235); // Nov 25 is 6 days before Dec 1
    expect(avg[2]).toBe(225); // Nov 25 is 7 days before Dec 2: out
  });
});

describe("date-scaled weight chart", () => {
  const W_ = 320, PAD = 6, INNER = W_ - 2 * PAD;
  test("X is by calendar date: uneven gaps draw as uneven spacing", () => {
    const m = weightChartModel([W("2026-12-01", 236), W("2026-12-02", 235), W("2026-12-07", 234), W("2026-12-11", 233)], W_)!;
    const xs = m.dots.map((p) => p.x);
    expect(m.spanDays).toBe(10);
    expect(xs[0]).toBeCloseTo(PAD);
    expect(xs[1]).toBeCloseTo(PAD + INNER * 0.1);
    expect(xs[2]).toBeCloseTo(PAD + INNER * 0.6);
    expect(xs[3]).toBeCloseTo(PAD + INNER);
    expect(xs[2] - xs[1]).toBeCloseTo(5 * (xs[1] - xs[0])); // a 5-day gap is 5× a 1-day gap
  });
  test("unsorted input is drawn in date order", () => {
    const m = weightChartModel([W("2026-12-07", 234), W("2026-12-01", 236)], W_)!;
    expect(m.dots.map((p) => p.d)).toEqual(["2026-12-01", "2026-12-07"]);
  });
  test("the trend is the calendar rolling average, including days before the drawn window", () => {
    const all = [W("2026-11-24", 250), W("2026-11-27", 240), W("2026-12-01", 236), W("2026-12-28", 234)];
    const m = weightChartModel(all)!;
    expect(m.dots.map((p) => p.d)).toEqual(["2026-12-01", "2026-12-28"]); // the 30 days up to Dec 28 start Nov 29
    expect(m.trend.map((p) => p.v)).toEqual([238, 234]); // Dec 1 averages Nov 27 (outside the window, inside its week); Nov 24 is 7 days back
  });
  test("a sparse log falls back to the last points so the chart still draws", () => {
    expect(chartWindow([W("2026-09-01", 240), W("2026-12-01", 236)]).length).toBe(2);
  });
  test("fewer than two weigh-ins draws nothing", () => {
    expect(weightChartModel([])).toBeNull();
    expect(weightChartModel([W("2026-12-01", 236)])).toBeNull();
  });
  test("near the goal the band is part of one linear scale, 195 below 200", () => {
    const m = weightChartModel([W("2026-12-01", 203), W("2026-12-05", 201)], W_, 96)!;
    expect(m.band.split).toBe(false);
    expect(m.band.bottom).toBeGreaterThan(m.band.top);
    const top = Math.min(...m.dots.map((p) => p.y));
    expect(m.band.top).toBeGreaterThan(top); // 200 sits below the 203 dot
  });
  test("far above the goal the band still shows, in its own strip under a break, and the trend keeps its height", () => {
    const m = weightChartModel([W("2026-12-01", 236), W("2026-12-05", 235), W("2026-12-09", 233.5)], W_, 96)!;
    expect(m.band.split).toBe(true);
    expect(m.band.bottom - m.band.top).toBeGreaterThan(8);
    const ys = m.dots.map((p) => p.y);
    expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(40); // 2.5 lb still fills most of the chart
    expect(Math.max(...ys)).toBeLessThan(m.band.breakY!); // data sits above the break
    expect(m.band.breakY!).toBeLessThan(m.band.top);
  });
  test("renders dots on date positions, the trend path and the band", () => {
    const host = document.createElement("div");
    render(h(WeightChart, { points: [W("2026-12-01", 236), W("2026-12-02", 235), W("2026-12-07", 234)], toGo: 34 }), host);
    const dots = [...host.querySelectorAll("circle.dot")];
    expect(dots.map((c) => c.getAttribute("data-day"))).toEqual(["2026-12-01", "2026-12-02", "2026-12-07"]);
    const xs = dots.map((c) => +c.getAttribute("cx")!);
    expect(xs[2] - xs[1]).toBeCloseTo(5 * (xs[1] - xs[0]), 0);
    expect(host.querySelector("path.trend")!.getAttribute("d")).toMatch(/^M[\d.]+,[\d.]+ L/);
    expect(host.querySelector("rect.goal-band")).toBeTruthy();
    expect(host.querySelectorAll("line.goal")).toHaveLength(2);
    expect(host.textContent).toContain("goal 195–200 lb");
    expect(host.textContent).toContain("34.0 lb to go");
    render(null, host);
  });
  test("the goal constants are John's 195–200", () => {
    expect([GOAL_WEIGHT, GOAL_HI]).toEqual([195, 200]);
  });
});
