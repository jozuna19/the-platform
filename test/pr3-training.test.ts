// PR 3: priority-muscle weekly volume and double-progression cues.
import { describe, expect, test } from "vitest";
import type { Lift } from "../src/data/types";
import { MUSCLES } from "../src/domain/muscles";
import { fmtSession, fmtSets, PRIORITY, priorityCredit, priorityVolume, progressionCue, progressionStep } from "../src/domain/training";
import { doc } from "./pr3-helpers";

const MON = "2026-12-28", WED = "2026-12-30", SUN = "2027-01-03";
const PREV_SUN = "2026-12-27", NEXT_MON = "2027-01-04";
const sets = (lift: string, d: string, n: number, wt = 50, reps = 10): Lift[] =>
  Array.from({ length: n }, (_, i) => ({ lift, wt, reps, d, ts: Date.parse(d) + i }));
const volume = (lifts: Lift[], day = WED) => Object.fromEntries(priorityVolume(doc({ lifts }), day).map((r) => [r.key, r.sets]));

describe("priority-muscle classifier", () => {
  test("the 3D muscle order is untouched", () => {
    expect(MUSCLES).toEqual(["upperChest", "lats", "delts", "biceps", "triceps", "core", "quads", "hamstrings", "glutes", "calves"]);
  });
  test.each([
    ["Incline Bench", { upperChest: 1 }],
    ["Incline Press", { upperChest: 1 }],
    ["Incline DB Press", { upperChest: 1 }],
    ["Incline DB Curl", { biceps: 1 }], // a curl, not incline chest work
    ["Biceps Curl", { biceps: 1 }],
    ["Hammer Curl", { biceps: 1 }],
    ["Preacher Curl", { biceps: 1 }],
    ["Leg Curl", {}], // hamstrings, not biceps
    ["Lateral Raise", { lateralDelts: 1 }],
    ["Side Raise", { lateralDelts: 1 }],
    ["Rear Delt Fly", { rearDelts: 1 }],
    ["Reverse Fly", { rearDelts: 1 }],
    ["Face Pull", { rearDelts: 1 }],
    ["Lat Pulldown", { lats: 1, biceps: 0.5 }],
    ["Pull-up", { lats: 1, biceps: 0.5 }],
    ["Chin-up", { lats: 1, biceps: 0.5 }],
    ["Barbell Row", { lats: 1, rearDelts: 0.5, biceps: 0.5 }],
    ["Seated Cable Row", { lats: 1, rearDelts: 0.5, biceps: 0.5 }],
    ["Chest-Supported Row", { lats: 1, rearDelts: 0.5, biceps: 0.5 }], // a row, not chest
    ["Bench", { upperChest: 0.5 }],
    ["Back Squat", {}],
    ["Triceps Pushdown", {}],
  ])("%s", (name, credit) => {
    expect(priorityCredit(name)).toEqual(credit);
  });
  test("no delt move counts as both lateral and rear", () => {
    for (const name of ["Lateral Raise", "Rear Delt Fly", "Face Pull", "Reverse Fly", "Side Raise", "Overhead Press", "Upright Row", "Arnold Press"]) {
      const c = priorityCredit(name);
      expect(!!c.lateralDelts && !!c.rearDelts, name).toBe(false);
    }
  });
  test("no credit is more than one set", () => {
    for (const name of ["Incline DB Press", "Barbell Row", "Lat Pulldown", "Face Pull", "Lateral Raise", "Biceps Curl", "Bench", "Overhead Press"]) {
      for (const v of Object.values(priorityCredit(name))) expect(v).toBeLessThanOrEqual(1);
    }
  });
});

describe("priority-muscle weekly volume", () => {
  test("lists the five muscles with their ranges", () => {
    expect(PRIORITY.map((p) => [p.name, p.lo, p.hi])).toEqual([
      ["Upper Chest", 10, 14], ["Lateral Delts", 12, 16], ["Rear Delts", 10, 14], ["Lats", 12, 16], ["Biceps", 10, 14],
    ]);
  });
  test("counts working sets in the Mon–Sun week of the viewed day only", () => {
    const lifts = [...sets("Incline DB Press", MON, 3), ...sets("Incline DB Press", SUN, 2), ...sets("Incline DB Press", PREV_SUN, 4), ...sets("Incline DB Press", NEXT_MON, 5)];
    expect(volume(lifts).upperChest).toBe(5);
    expect(volume(lifts, SUN).upperChest).toBe(5); // Sunday closes the same week
    expect(volume(lifts, PREV_SUN).upperChest).toBe(4);
  });
  test("incline press is chest work; an incline curl is biceps work", () => {
    const v = volume([...sets("Incline DB Press", MON, 3), ...sets("Incline DB Curl", MON, 3)]);
    expect(v.upperChest).toBe(3);
    expect(v.biceps).toBe(3);
  });
  test("rear delt and lateral work stay apart", () => {
    const v = volume([...sets("Rear Delt Fly", MON, 3), ...sets("Lateral Raise", MON, 4), ...sets("Face Pull", WED, 2)]);
    expect(v.rearDelts).toBe(5);
    expect(v.lateralDelts).toBe(4);
  });
  test("rows and pulldowns count for lats, with half credit to biceps (and rear delts for rows)", () => {
    const v = volume([...sets("Barbell Row", MON, 4), ...sets("Lat Pulldown", MON, 3), ...sets("Chest-Supported Row", WED, 3)]);
    expect(v.lats).toBe(10);
    expect(v.biceps).toBe(5);
    expect(v.rearDelts).toBe(3.5);
    expect(v.upperChest).toBe(0);
  });
  test("each logged set is credited once per muscle, never double counted", () => {
    const v = volume(sets("Barbell Row", MON, 1));
    expect(v).toEqual({ upperChest: 0, lateralDelts: 0, rearDelts: 0.5, lats: 1, biceps: 0.5 });
  });
  test("sets with no reps are not working sets", () => {
    expect(volume([...sets("Biceps Curl", MON, 2), { lift: "Biceps Curl", wt: 30, reps: 0, d: MON }]).biceps).toBe(2);
  });
  test("progress is against the low end of the range, capped at full", () => {
    const rows = priorityVolume(doc({ lifts: [...sets("Lateral Raise", MON, 6), ...sets("Biceps Curl", MON, 20)] }), WED);
    expect(rows.find((r) => r.key === "lateralDelts")!.progress).toBeCloseTo(0.5);
    expect(rows.find((r) => r.key === "biceps")!.progress).toBe(1);
  });
  test("half sets read as one decimal", () => {
    expect(fmtSets(8)).toBe("8");
    expect(fmtSets(3.5)).toBe("3.5");
  });
});

describe("double progression", () => {
  const LAST = "2026-12-21", BEFORE = "2026-12-14";
  const at = (lift: string, d: string, list: [number, number][]): Lift[] => list.map(([wt, reps], i) => ({ lift, wt, reps, d, ts: Date.parse(d) + i }));
  const cue = (lifts: Lift[], scheme: string, name = "Bench", day = MON) => progressionCue(doc({ lifts }), { name, scheme }, day);

  test("every set at the top of the range at one weight: ready to progress, +5 lb for a barbell lift", () => {
    const c = cue(at("Bench", LAST, [[195, 6], [195, 6], [195, 7], [195, 6]]), "4 × 6");
    expect(c).toMatchObject({ kind: "progress", text: "Ready to progress: +5 lb", inc: 5 });
    expect(c!.detail).toBe("Last: 195 lb × 6, 6, 7, 6");
  });
  test("a dumbbell or isolation lift moves up 2.5 lb", () => {
    expect(cue(at("Lateral Raise", LAST, [[20, 15], [20, 15], [20, 16]]), "3 × 12–15", "Lateral Raise")!.text).toBe("Ready to progress: +2.5 lb");
    expect(cue(at("Incline DB Press", LAST, [[70, 8], [70, 8], [70, 8]]), "3 × 8", "Incline DB Press")!.inc).toBe(2.5);
    expect(progressionStep("Back Squat")).toBe(5);
    expect(progressionStep("Barbell Row")).toBe(5);
    expect(progressionStep("Biceps Curl")).toBe(2.5);
  });
  test("within the range but not all at the top: build reps, with last session shown cleanly", () => {
    const c = cue(at("Leg Extension", LAST, [[120, 15], [120, 13]]), "2 × 12–15", "Leg Extension");
    expect(c).toMatchObject({ kind: "build", text: "Build reps toward top of range", detail: "Last: 120 lb × 15, 13" });
  });
  test("all at the top but at different weights is not a clean progression", () => {
    expect(cue(at("Bench", LAST, [[195, 6], [195, 6], [185, 6]]), "3 × 6")!.kind).toBe("build");
  });
  test("any set below the bottom of the range: hold weight", () => {
    const c = cue(at("Barbell Row", LAST, [[165, 8], [165, 7], [165, 5]]), "4 × 8", "Barbell Row");
    expect(c).toMatchObject({ kind: "hold", text: "Hold weight — lock in target reps" });
  });
  test("a single rep target is both the bottom and the top", () => {
    expect(cue(at("Back Squat", LAST, [[275, 6], [275, 6], [275, 6]]), "3 × 6", "Back Squat")!.kind).toBe("progress");
    expect(cue(at("Back Squat", LAST, [[275, 6], [275, 5], [275, 6]]), "3 × 6", "Back Squat")!.kind).toBe("hold");
  });
  test("judges the most recent session before the viewed day, not an older one", () => {
    const lifts = [...at("Bench", BEFORE, [[185, 4], [185, 4]]), ...at("Bench", LAST, [[195, 6], [195, 6], [195, 6]])];
    expect(cue(lifts, "3 × 6")!.kind).toBe("progress");
  });
  test("when the viewed day already has sets, judges that session", () => {
    const lifts = [...at("Bench", LAST, [[195, 6], [195, 6]]), ...at("Bench", MON, [[200, 5]])];
    const c = cue(lifts, "3 × 6");
    expect(c).toMatchObject({ kind: "hold", detail: "Today: 200 lb × 5" });
  });
  test("sessions after the viewed day are ignored", () => {
    expect(cue(at("Bench", "2027-01-05", [[195, 6]]), "3 × 6")!.kind).toBe("none");
  });
  test("with no previous session, only a quiet prompt and no invented history", () => {
    const c = cue([], "3 × 8");
    expect(c).toEqual({ kind: "none", text: "Log a session to get a progression cue" });
  });
  test("timed work gets no weight cue", () => {
    expect(cue(at("Plank", LAST, [[0, 60], [0, 60], [0, 60]]), "3 × 45–60s", "Plank")).toBeNull();
  });
  test("bodyweight sets cue reps, never +5 lb", () => {
    const c = cue(at("Pull-up", LAST, [[0, 10], [0, 10], [0, 10]]), "3 × 10", "Pull-up");
    expect(c!.kind).toBe("progress");
    expect(c!.text).not.toMatch(/lb/);
    expect(c!.text).toBe("Ready to progress: add reps");
    expect(c!.detail).toBe("Last: BW × 10, 10, 10");
  });
  test("an exercise with no rep scheme gets no cue", () => {
    expect(cue(at("Bench", LAST, [[195, 6]]), "")).toBeNull();
  });
  test("mixed weights read as weight×reps pairs", () => {
    expect(fmtSession(at("Bench", LAST, [[195, 6], [185, 8]]))).toBe("195×6 · 185×8");
  });
});
