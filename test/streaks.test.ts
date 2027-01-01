// Days lifted, days run, and the streaks they make.
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Activity, Strava } from "../src/data/types";
import { todayKey } from "../src/domain/dates";
import { liftDaysDone, runDaysDone, streakOf, trainingDays } from "../src/domain/streaks";
import { logSet, toggleFinished } from "../src/domain/training";
import { run } from "./plan-helpers";
import { doc, localStore } from "./pr3-helpers";

afterEach(() => { vi.useRealTimers(); });
const strava = (acts: Activity[] = []): Strava => ({ acts, fetchedAt: 1, connected: true, athlete: null });
const days = (...d: number[]) => new Set(d.map((n) => "2027-01-" + String(n).padStart(2, "0")));
const set = (d: string, extra = {}) => ({ lift: "Bench", wt: 185, reps: 5, d, ts: 1_700_000_000_000, ...extra });

describe("streakOf", () => {
  test.each([
    ["nothing yet", days(), 0, 0],
    ["through today", days(3, 4, 5), 3, 3],
    ["through yesterday: today can still add to it", days(3, 4), 2, 2],
    ["ended two days ago", days(1, 2, 3), 0, 3],
    ["the best is an earlier one", days(1, 2, 3, 5), 1, 3],
    ["a day after today doesn't count", days(5, 6, 7), 1, 1],
  ])("%s", (_what, d, current, best) => expect(streakOf(d, "2027-01-05")).toEqual({ current, best }));
  test("across a month, a year and both clock changes", () => {
    expect(streakOf(new Set(["2026-12-30", "2026-12-31", "2027-01-01"]), "2027-01-01")).toEqual({ current: 3, best: 3 });
    expect(streakOf(new Set(["2027-03-13", "2027-03-14", "2027-03-15"]), "2027-03-15").current).toBe(3);
    expect(streakOf(new Set(["2026-10-31", "2026-11-01", "2026-11-02"]), "2026-11-02").current).toBe(3);
  });
});

describe("what makes a day", () => {
  test("lifted: a working set. Only warm-ups, or only tapping Finish, isn't", () => {
    const db = doc({ lifts: [set("2027-01-04"), set("2027-01-05", { warm: true }), set("2027-01-06", { warm: true }), set("2027-01-06", { ts: 1_700_000_001_000 })] });
    expect([...liftDaysDone(db)].sort()).toEqual(["2027-01-04", "2027-01-06"]);
    const s = localStore();
    toggleFinished(s, "2027-01-05");
    expect(liftDaysDone(s.db).size).toBe(0);
  });
  test("lifted: checkmarks from before sets were logged count too", () => {
    const db = doc({ log: { "2026-06-01": { sets: { 0: 2 } }, "2026-06-02": { kind: "push", exercises: [{ name: "Bench", target: 3, done: 1 }] }, "2026-06-03": { kind: "push", exercises: [{ name: "Bench", target: 3, done: 0 }] } } });
    expect([...liftDaysDone(db)].sort()).toEqual(["2026-06-01", "2026-06-02"]);
  });
  test("ran: by hand, from Strava, or from Apple Health. Other activities aren't runs", () => {
    const db = doc({ runs: [{ mi: 3, t: "30", d: "2027-01-01" }] });
    const acts = [run("2027-01-02", 4), run("2027-01-03", 20, { type: "Ride" })];
    const health = { "2027-01-04": { workouts: [{ type: "Outdoor Run", mi: 2 }] }, "2027-01-05": { workouts: [{ type: "Walking", mi: 2 }] } } as never;
    expect([...runDaysDone(db, strava(acts), health)].sort()).toEqual(["2027-01-01", "2027-01-02", "2027-01-04"]);
  });
  test("lift, run, and either one", () => {
    const db = doc({ lifts: [set("2027-01-03"), set("2027-01-05")] });
    expect(trainingDays(db, strava([run("2027-01-04", 4)]), {}, "2027-01-05")).toMatchObject({ lift: { current: 1, best: 1 }, run: { current: 1, best: 1 }, either: { current: 3, best: 3 } });
  });
  test("a late set is filed under New York's day, not UTC's", () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse("2027-01-06T04:30:00Z")); // 11:30 PM on the 5th in New York
    const today = todayKey(), s = localStore();
    logSet(s, today, "Bench", 185, 5);
    expect([...liftDaysDone(s.db)]).toEqual(["2027-01-05"]);
    expect(trainingDays(s.db, strava(), {}, today).lift.current).toBe(1);
  });
});
