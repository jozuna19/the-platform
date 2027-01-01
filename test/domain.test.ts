import { describe, expect, test } from "vitest";
import { Sync } from "../src/data/sync";
import type { Doc } from "../src/data/types";
import { DEFAULT_TARGETS, targetsFor } from "../src/domain/food";
import { dayMuscles, musclesFor, runMuscles } from "../src/domain/muscles";
import { MARATHON_DAY, RUN_PLAN, splitRun } from "../src/domain/run";
import { gapDays } from "../src/domain/dates";
import { plannedKind, prefill, sessionFor, splitDay } from "../src/domain/training";

const doc = (extra: Partial<Doc> = {}): Doc => Sync.normalize(extra);
const MON = "2026-12-28";

describe("weekly split", () => {
  test("is Lower, Push, Tempo, Pull, Easy, Long, Rest from Monday", () => {
    expect([1, 2, 3, 4, 5, 6, 0].map((d) => splitDay(doc(), d).label)).toEqual(["Lower", "Push", "Tempo", "Pull", "Easy", "Long", "Rest"]);
  });

  test("names the run days once the built-in plan is over, and stays quiet inside it", () => {
    expect(splitRun(doc(), "2026-12-30")).toBe("tempo");
    expect(splitRun(doc(), "2027-01-01")).toBe("easy");
    expect(splitRun(doc(), "2027-01-02")).toBe("long");
    expect(splitRun(doc(), MON)).toBeNull();
    const inside = RUN_PLAN[2].d;
    expect(splitRun(doc(), inside)).toBeNull();
    expect(splitRun(doc({ log: { "2026-12-30": { kind: "push" } } }), "2026-12-30")).toBeNull();
  });

  test("a chosen day wins over the split", () => {
    expect(plannedKind(doc(), MON)).toBe("legs");
    expect(plannedKind(doc({ log: { [MON]: { kind: "pull" } } }), MON)).toBe("pull");
  });

  test("counts down to the marathon", () => {
    expect(gapDays(MON, MARATHON_DAY)).toBe(69);
  });
});

describe("prefilled sets", () => {
  test("Lower opens with the program loads", () => {
    const { exercises } = sessionFor(doc(), MON);
    const rows = exercises.map((x) => [x.name, x.scheme, prefill(doc(), x, MON, 0).wt, prefill(doc(), x, MON, 0).reps]);
    expect(rows.slice(0, 2)).toEqual([["Back Squat", "3 × 6", 275, 6], ["Heavy DB RDL", "3 × 8", 75, 8]]);
    expect(rows.map((r) => r[0])).toEqual(["Back Squat", "Heavy DB RDL", "Leg Extension", "Seated Calf Raise", "Plank"]);
  });

  test("the last session beats the program, and today's change carries to the next set", () => {
    const lifts = [{ lift: "Back Squat", wt: 280, reps: 5, d: "2026-12-21", ts: 1 }];
    const squat = sessionFor(doc(), MON).exercises[0];
    expect(prefill(doc({ lifts }), squat, MON, 0)).toMatchObject({ wt: 280, reps: 5, source: "last" });
    const adjusted = [...lifts, { lift: "Back Squat", wt: 290, reps: 4, d: MON, ts: 2 }];
    expect(prefill(doc({ lifts: adjusted }), squat, MON, 1)).toMatchObject({ wt: 290, reps: 4, source: "today" });
  });
});

describe("muscle highlights", () => {
  test("follow the exercise and the day", () => {
    expect(musclesFor("Back Squat").primary).toEqual(expect.arrayContaining(["quads", "glutes"]));
    expect(musclesFor("Heavy DB RDL").primary).toEqual(expect.arrayContaining(["hamstrings", "glutes"]));
    expect(musclesFor("Lat Pulldown").primary).toContain("lats");
    expect(dayMuscles(doc(), "2026-12-29", "push").primary).toEqual(expect.arrayContaining(["upperChest", "delts", "triceps"]));
    expect(runMuscles("tempo").primary).toContain("calves");
  });
});

describe("daily targets", () => {
  test("default to 2,400 kcal and 200 g protein, and saved targets win", () => {
    expect(targetsFor(doc(), "train")).toMatchObject({ cal: 2400, p: 200 });
    expect(targetsFor(doc(), "rest")).toMatchObject({ cal: 2400, p: 200 });
    const saved = doc({ settings: { targets: { train: { ...DEFAULT_TARGETS.train, cal: 2100 } } } });
    expect(targetsFor(saved, "train").cal).toBe(2100);
  });
});
