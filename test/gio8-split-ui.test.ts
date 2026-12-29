// @vitest-environment happy-dom
// Tuesday Dec 29, 2026 is Push day: Today, the week strip, the Run tab and Train must all say so, even when
// the stored generated plan (built from older run-day picks) has a run on Tuesday.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, test } from "vitest";
import { store, today, viewing } from "../src/data/app";
import type { PlannedRun } from "../src/data/types";
import { addDays, dowOf } from "../src/domain/dates";
import { genRunPlan, migrateRunPlanToSplit } from "../src/domain/run";
import { WeekStrip } from "../src/ui/WeekStrip";
import { Today } from "../src/views/Today";
import { Run } from "../src/views/Run";
import { Train } from "../src/views/Train";

const TODAY = "2026-12-29";
const host = () => document.body.appendChild(document.createElement("div"));
afterEach(() => { document.body.innerHTML = ""; });

const profile: any = {
  goalRace: "Atlanta Marathon Weekend", goalSec: null, ref: { m: 5000, sec: 1800, label: "5K in 30:00", date: "2026-09-01" },
  days: [2, 3, 6], longDay: 6, qualityDay: 2, weeklyMi: 18, longMi: 10, push: false, created: "2026-12-20",
};
function oldPlan(): PlannedRun[] {
  const fresh = genRunPlan(store.db, store.strava, "2026-12-28", profile);
  return fresh.map((p) => (dowOf(p.d) === 5 ? { ...p, d: addDays(p.d, -3) } : p));
}
function setup(keepOld = false) {
  act(() => {
    today.set(TODAY);
    viewing.set(TODAY);
    store.setStrava({ acts: [], fetchedAt: 1, connected: true, athlete: null });
    store.db.runProfile = { ...profile };
    store.db.genPlan = oldPlan();
    if (!keepOld) migrateRunPlanToSplit(store.db, TODAY);
    store.db.runPlan = {};
    store.db.log = {};
  });
}

const stripLabels = (el: Element) => [...el.querySelectorAll(".week-days .day")].map((d) => d.querySelector(".day-k")!.textContent);

describe("Tuesday shows Push, not a run", () => {
  test("the stored plan really has a Tuesday run (the reported bug)", () => {
    setup(true);
    expect(store.db.genPlan!.some((p) => p.d === TODAY)).toBe(true);
  });

  test("Today: Push session only, and the week strip reads Lower, Push, Tempo, Pull, Easy, Long, Rest", () => {
    setup();
    const el = host();
    act(() => render(h(Today, {}), el));
    const sessions = [...el.querySelectorAll(".session b")].map((b) => b.textContent); 
    expect(sessions).toEqual(["Push"]);
    expect(stripLabels(el)).toEqual(["Lower", "Push", "Tempo", "Pull", "Easy", "Long", "Rest"]);
    expect(el.querySelector(".model-card")!.textContent).toContain("Push");
    act(() => render(null, el));
  });

  test("Run tab: no run today, Wednesday is the tempo", () => {
    setup();
    const el = host();
    act(() => render(h(Run, {}), el));
    expect(el.querySelector(".runcard .kind-name")!.textContent).toBe("No run today");
    const days = [...el.querySelectorAll(".week-days .day")].map((d) => d.querySelector(".day-k")!.textContent);
    expect(days.filter((x) => /^(Easy|Tempo|Long|Ints)/.test(x || ""))).toHaveLength(6);
    expect(days[1]).toBe("Push");
    expect(el.textContent).toContain("Build week 1 of 10");
    expect(el.textContent).not.toMatch(/Week 17 of/);
    act(() => render(null, el));
  });

  test("Train: Push, with no run chip", () => {
    setup();
    const el = host();
    act(() => render(h(Train, {}), el));
    expect(el.querySelector(".kind-name")!.textContent).toBe("Push");
    expect(el.textContent).not.toContain("open Run");
    act(() => render(null, el));
  });

  test("Wednesday still shows the tempo run on Today and the strip", () => {
    setup();
    act(() => viewing.set("2026-12-30"));
    const el = host();
    act(() => render(h(Today, {}), el));
    const sessions = [...el.querySelectorAll(".session b")].map((b) => b.textContent); 
    expect(sessions).toEqual(["Cruise intervals 4 mi"]);
    expect(stripLabels(el)[2]).toBe("Tempo");
    act(() => render(null, el));
  });

  test("a run he added by hand on a Tuesday still shows", () => {
    setup();
    act(() => { store.db.runPlan = { [TODAY]: { type: "easy", mi: 3, note: "added" } }; });
    const el = host();
    act(() => render(h(WeekStrip, {}), el));
    expect(stripLabels(el)[1]).toBe("Easy");
    act(() => render(null, el));
  });
});
