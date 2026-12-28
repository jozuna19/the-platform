// PR 4: the Publix Atlanta Marathon countdown and 10-week build snapshot (Run tab).
import { describe, expect, test } from "vitest";
import type { Activity, ManualRun, Strava } from "../src/data/types";
import {
  allRuns, BUILD_WEEKS, buildWindow, countdown, hillAverage, MARATHON_TITLE, marathonSnapshot, RACE_FT_PER_MI, RACE_GAIN_FT,
} from "../src/domain/marathon";
import { MARATHON_DAY, weekMiles } from "../src/domain/run";

let nextId = 1;
const act = (date: string, mi: number, elevFt: number, extra: Partial<Activity> = {}): Activity =>
  ({ id: nextId++, name: "Run", type: "Run", date, mi, min: mi * 9, paceSec: 540, elevFt, ...extra });
const strava = (acts: Activity[]): Strava => ({ acts, fetchedAt: 1, connected: true, athlete: null });
const NONE = strava([]);
const manual = (d: string, mi: number): ManualRun => ({ d, mi, t: "30:00" });

describe("race constants", () => {
  test("Sunday, March 7, 2027, titled Publix Atlanta Marathon, with the course profile", () => {
    expect(MARATHON_DAY).toBe("2027-03-07");
    expect(new Date(MARATHON_DAY + "T12:00:00").getDay()).toBe(0);
    expect(MARATHON_TITLE).toBe("Publix Atlanta Marathon");
    expect(RACE_GAIN_FT).toBe(1398);
    expect(RACE_FT_PER_MI).toBe(53.4);
    expect(Math.round(RACE_GAIN_FT / 26.2 * 10) / 10).toBeCloseTo(RACE_FT_PER_MI, 0);
  });
});

describe("countdown", () => {
  test("days and weeks from today", () => {
    expect(countdown("2026-12-28")).toMatchObject({ state: "before", days: 69, weeks: 9, rest: 6, span: "9 wk 6 d", text: "69 days · 9 wk 6 d" });
    expect(countdown("2027-02-28")).toMatchObject({ days: 7, weeks: 1, rest: 0, span: "1 wk" });
    expect(countdown("2027-03-01")).toMatchObject({ days: 6, weeks: 0, rest: 6, span: "6 d" });
    expect(countdown("2027-03-06")).toMatchObject({ days: 1, text: "1 day · 1 d" });
  });
  test("race day and after", () => {
    expect(countdown("2027-03-07")).toMatchObject({ state: "race", days: 0, text: "Race day" });
    expect(countdown("2027-03-08")).toMatchObject({ state: "after", days: -1, text: "Race day was 1 day ago" });
    expect(countdown("2027-04-07")).toMatchObject({ state: "after", text: "Race day was 31 days ago" });
  });
  test("whole calendar days across the March DST change and month/year ends, never off by one", () => {
    // US clocks spring forward 2027-03-14; Feb 2027 has 28 days; the countdown crosses a year end
    expect(countdown("2027-03-01", "2027-03-21").days).toBe(20);
    expect(countdown("2027-02-27").days).toBe(8);
    expect(countdown("2026-12-31").days).toBe(66);
    expect(countdown("2027-01-01").days).toBe(65);
  });
});

describe("the 10-week build window", () => {
  test("ten Monday-to-Sunday weeks ending on race week: Dec 28, 2026 to Mar 7, 2027", () => {
    const w = buildWindow("2027-01-15");
    expect(w).toMatchObject({ start: "2026-12-28", end: "2027-01-15", inBuild: true, started: true, week: 3 });
    expect(buildWindow("2026-12-28")).toMatchObject({ start: "2026-12-28", week: 1 });
    expect(buildWindow("2027-03-07")).toMatchObject({ end: "2027-03-07", week: BUILD_WEEKS });
    expect(buildWindow("2027-03-01").week).toBe(10);
  });
  test("before the build: the last ten weeks up to today stand in", () => {
    expect(buildWindow("2026-12-20")).toEqual({ start: "2026-10-12", end: "2026-12-20", buildStart: "2026-12-28", inBuild: false, started: false, week: null });
  });
  test("after race day: the whole build", () => {
    expect(buildWindow("2027-03-20")).toMatchObject({ start: "2026-12-28", end: "2027-03-07", inBuild: false, started: true, week: null });
  });
});

describe("runs from Strava and the Run log", () => {
  test("a hand-logged run that is already a Strava run counts once; others count; non-runs and glitches don't", () => {
    const runs = allRuns(strava([
      act("2027-01-04", 5, 300), act("2027-01-05", 3, 100, { type: "Ride" }), act("2027-01-06", 4, 0, { paceSec: 100 }), act("2027-01-07", 0.3, 5),
    ]), [manual("2027-01-04", 5.2), manual("2027-01-08", 6)]);
    expect(runs.map((r) => [r.d, r.mi, r.src])).toEqual([["2027-01-08", 6, "manual"], ["2027-01-04", 5, "strava"]]);
    expect(runs[0].elevFt).toBeNull(); // hand-logged runs have no elevation
  });
  test("unreadable hand-logged runs are skipped", () => {
    expect(allRuns(NONE, [{ d: "2027-01-04", mi: NaN, t: "" }, { d: "2027-01-04", mi: 0, t: "" }, null as unknown as ManualRun])).toEqual([]);
  });
});

describe("build snapshot", () => {
  const TODAY = "2027-01-13"; // Wednesday of build week 3
  test("this week's miles: Monday-start, Strava + manual, matching Weekly miles for Strava-only data", () => {
    const acts = [act("2027-01-10", 10, 500), act("2027-01-11", 4, 200), act("2027-01-13", 6, 300)];
    const s = marathonSnapshot(strava(acts), [manual("2027-01-12", 3.5)], TODAY);
    expect(s.weekMi).toBe(13.5);
    expect(s.weekRuns).toBe(3);
    const stravaOnly = marathonSnapshot(strava(acts), [], TODAY);
    const wk = weekMiles(strava(acts), TODAY, 1)[0];
    expect(stravaOnly.weekMi).toBe(wk.mi);
    expect(stravaOnly.weekRuns).toBe(wk.runs);
  });
  test("the week starts Monday: Sunday's run belongs to last week", () => {
    expect(marathonSnapshot(strava([act("2027-01-10", 12, 0)]), [], "2027-01-11").weekMi).toBe(0);
    expect(marathonSnapshot(strava([act("2027-01-10", 12, 0)]), [], "2027-01-10").weekMi).toBe(12);
  });
  test("longest run in the build window, from either source; runs before the build don't count once it started", () => {
    const s = marathonSnapshot(strava([act("2026-12-20", 18, 900), act("2027-01-03", 12, 600)]), [manual("2027-01-09", 13.1)], TODAY);
    expect(s.longest).toMatchObject({ d: "2027-01-09", mi: 13.1, src: "manual" });
  });
  test("before the build, the longest run comes from the last ten weeks", () => {
    const s = marathonSnapshot(strava([act("2026-09-01", 20, 900), act("2026-11-26", 13.1, 400), act("2026-12-14", 10, 300)]), [], "2026-12-20");
    expect(s.window.started).toBe(false);
    expect(s.longest).toMatchObject({ d: "2026-11-26", mi: 13.1 });
  });
  test("elevation: total feet over total miles across the last four weeks, runs without elevation left out", () => {
    const acts = [
      act("2027-01-02", 10, 600), // 60 ft/mi
      act("2027-01-09", 5, 150), // 30 ft/mi
      act("2027-01-10", 3, 0, { type: "VirtualRun" }), // treadmill: no elevation
      act("2026-12-01", 8, 2000), // outside the 4-week window
    ];
    const s = marathonSnapshot(strava(acts), [manual("2027-01-11", 6)], TODAY);
    expect(s.hills).toMatchObject({ runs: 2, mi: 15, ft: 750, ftPerMi: 50, atRaceGrade: false });
    expect(s.hills!.text).toMatch(/^Below race-day grade/);
  });
  test("at or above race grade, in plain words", () => {
    const s = marathonSnapshot(strava([act("2027-01-09", 10, 534)]), [], TODAY);
    expect(s.hills).toMatchObject({ ftPerMi: 53.4, atRaceGrade: true });
    expect(s.hills!.text).toMatch(/^At or above race-day grade/);
    expect(marathonSnapshot(strava([act("2027-01-09", 10, 800)]), [], TODAY).hills!.atRaceGrade).toBe(true);
    expect(marathonSnapshot(strava([act("2027-01-09", 10, 533)]), [], TODAY).hills!.atRaceGrade).toBe(false);
  });
  test("only hand-logged runs: miles and longest still show, elevation is unknown (not zero)", () => {
    const s = marathonSnapshot(NONE, [manual("2027-01-12", 7)], TODAY);
    expect(s).toMatchObject({ empty: false, weekMi: 7, weekRuns: 1 });
    expect(s.longest!.mi).toBe(7);
    expect(s.hills).toBeNull();
    expect(hillAverage([], TODAY)).toBeNull();
  });
  test("empty state: no runs at all, and the countdown still works", () => {
    const s = marathonSnapshot(NONE, [], "2026-12-28");
    expect(s).toMatchObject({ empty: true, weekMi: 0, weekRuns: 0, longest: null, hills: null });
    expect(s.countdown).toMatchObject({ state: "before", days: 69 });
    const missing = marathonSnapshot({ acts: undefined } as unknown as Strava, undefined as unknown as ManualRun[], "2026-12-28");
    expect(missing.empty).toBe(true);
  });
  test("future-dated runs never count toward this week or the longest run", () => {
    const s = marathonSnapshot(NONE, [manual("2027-01-15", 20)], TODAY);
    expect(s.weekMi).toBe(0);
    expect(s.longest).toBeNull();
  });
});
