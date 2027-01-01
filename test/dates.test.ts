// Days and clock times are New York's, whatever zone the phone is in, and a calendar date never shifts.
// `npm test` runs this in the machine's own zone; run it with TZ=UTC or TZ=Asia/Tokyo and nothing may change.
import { afterEach, describe, expect, test, vi } from "vitest";
import { createStore } from "../src/data/store";
import { stampText, todayPayload } from "../src/domain/coach";
import { addDays, clockTime, dayKey, dowOf, gapDays, mondayOf, niceDate, todayKey, weekOf } from "../src/domain/dates";
import { addFoods, foodOn, mealOf } from "../src/domain/food";
import { healthWallTime, wallNow, wallTime } from "../src/domain/run";
import { food, localStore } from "./pr3-helpers";

const at = (utc: string) => new Date(utc);
afterEach(() => { vi.useRealTimers(); });

describe("a moment, in New York", () => {
  test.each([
    ["an evening in winter", "2027-01-08T00:30:00Z", "2027-01-07", "19:30"],
    ["11:30 PM in winter", "2027-01-08T04:30:00Z", "2027-01-07", "23:30"],
    ["midnight in winter", "2027-01-08T05:00:00Z", "2027-01-08", "00:00"],
    ["a minute before", "2027-01-08T04:59:59Z", "2027-01-07", "23:59"],
    ["11:30 PM in summer", "2027-07-08T03:30:00Z", "2027-07-07", "23:30"],
    ["midnight in summer", "2027-07-08T04:00:00Z", "2027-07-08", "00:00"],
    ["just before the clocks go forward", "2027-03-14T06:59:00Z", "2027-03-14", "01:59"],
    ["just after", "2027-03-14T07:00:00Z", "2027-03-14", "03:00"],
    ["the last hour of that day", "2027-03-15T03:59:00Z", "2027-03-14", "23:59"],
    ["the second 1:30 AM when they go back", "2027-11-07T06:30:00Z", "2027-11-07", "01:30"],
    ["the last hour of that day", "2027-11-08T04:59:00Z", "2027-11-07", "23:59"],
    ["New Year's Eve", "2027-01-01T04:59:00Z", "2026-12-31", "23:59"],
  ])("%s (%s) is %s %s", (_name, utc, day, time) => {
    expect([dayKey(at(utc)), todayKey(at(utc)), clockTime(at(utc)), wallNow(at(utc))]).toEqual([day, day, time, day + "T" + time]);
  });
  test("the Coach is told the same day and time the app uses", () => {
    vi.useFakeTimers();
    vi.setSystemTime(at("2027-01-08T00:30:00Z"));
    expect(todayKey()).toBe("2027-01-07");
    expect(todayPayload(localStore(), todayKey())).toMatchObject({ today: "2027-01-07", weekday: "Thu", localTime: "19:30" });
    expect(stampText(Date.now())).toMatch(/^Thu, Jan 7,? (at )?7:30\sPM$/);
  });
  test("supper logged at 7:30 PM is dinner", () => {
    vi.useFakeTimers();
    vi.setSystemTime(at("2027-01-08T00:30:00Z"));
    const store = localStore();
    addFoods(store, todayKey(), [{ name: "Rice", cal: 200, protein: 4 }], "quick");
    expect(mealOf(foodOn(store.db, "2027-01-07")[0])).toBe("dinner");
    expect(mealOf(food("Eggs", undefined, { ts: Date.parse("2027-01-08T13:00:00Z") }))).toBe("breakfast"); // 8 AM
  });
  test("an Apple Watch workout in UTC lines up with Strava's local start", () => {
    expect(healthWallTime("2027-01-08T00:30:00Z")).toBe(wallTime("2027-01-07T19:30:00"));
    expect(healthWallTime("2027-07-08T00:30:00Z")).toBe(wallTime("2027-07-07T20:30:00"));
    expect(healthWallTime("2027-01-07 19:30:00 -0500")).toBe(wallTime("2027-01-07T19:30:00"));
    expect(healthWallTime("nonsense")).toBeNaN();
  });
});

describe("a calendar date", () => {
  test("every day of two years steps by one, with the right weekday, across both clock changes", () => {
    for (let n = 0, k = "2026-06-01"; n < 730; n++) {
      const next = addDays(k, 1);
      expect(gapDays(k, next)).toBe(1);
      expect(addDays(next, -1)).toBe(k);
      expect(dowOf(next)).toBe((dowOf(k) + 1) % 7);
      expect(+niceDate(k, { day: "numeric" })).toBe(+k.slice(8));
      expect(dowOf(mondayOf(k))).toBe(1);
      k = next;
    }
  });
  test("reads as itself", () => {
    expect(niceDate("2027-03-14")).toBe("Sun, Mar 14");
    expect(weekOf("2027-11-07")).toEqual(["2027-11-01", "2027-11-02", "2027-11-03", "2027-11-04", "2027-11-05", "2027-11-06", "2027-11-07"]);
  });
});

test("opening the app late in the evening doesn't treat tomorrow as today", () => {
  vi.useFakeTimers();
  vi.setSystemTime(at("2027-01-08T04:30:00Z")); // Thursday 11:30 PM
  const store = createStore({
    storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} }, fetch: (async () => { throw new Error("offline"); }) as typeof fetch,
    setTimeout: () => 0, clearTimeout: () => {},
  });
  expect(todayPayload(store, todayKey()).next7Days[0]).toMatchObject({ date: "2027-01-07", weekday: "Thu" });
});
