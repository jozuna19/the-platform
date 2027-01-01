// PR 4: the progression cue waits for every prescribed set, the logger's one-tap pre-fill, and the plate math.
import { describe, expect, test } from "vitest";
import { Sync } from "../src/data/sync";
import type { Exercise, Lift } from "../src/data/types";
import { BAR_LB, fmtPlates, isBarbellLift, PLATES, plateLoad } from "../src/domain/plates";
import { addExercise, logSet, prefill, prescribedSets, progressionCue, sessionFor, LIBRARY } from "../src/domain/training";
import { clone, doc, localStore } from "./pr3-helpers";

const MON = "2026-12-28", LAST = "2026-12-21", BEFORE = "2026-12-14";
const at = (lift: string, d: string, list: [number, number][], t0 = Date.parse(d)): Lift[] =>
  list.map(([wt, reps], i) => ({ lift, wt, reps, d, ts: t0 + i }));
const ex = (name: string, scheme: string, target?: number, done = 0): Exercise =>
  ({ name, scheme, target: target ?? parseInt(scheme, 10), done });

describe("progression cue waits for the whole session", () => {
  const cue = (lifts: Lift[], e: { name: string; scheme?: string; target?: number }, day = MON) => progressionCue(doc({ lifts }), e, day);

  test("1–2 sets of a 4-set exercise at the top of the range are not 'Ready to progress'", () => {
    const bench = ex("Bench", "4 × 6");
    for (const n of [1, 2, 3]) {
      const c = cue(at("Bench", MON, Array.from({ length: n }, () => [195, 6] as [number, number])), bench)!;
      expect(c.kind, n + " sets").not.toBe("progress");
      expect(c.text).not.toMatch(/ready/i);
      expect(c).toMatchObject({ kind: "build", text: "Keep going — " + n + " of 4 sets logged" });
      expect(c.detail).toMatch(/^Today: 195 lb × 6/);
    }
  });
  test("once every prescribed set is in, the call is made", () => {
    const c = cue(at("Bench", MON, [[195, 6], [195, 6], [195, 7], [195, 6]]), ex("Bench", "4 × 6"))!;
    expect(c).toMatchObject({ kind: "progress", text: "Ready to progress: +5 lb", inc: 5, detail: "Today: 195 lb × 6, 6, 7, 6" });
  });
  test("all prescribed sets in but short of the top: build, as before", () => {
    const c = cue(at("Leg Extension", MON, [[120, 15], [120, 13]]), ex("Leg Extension", "2 × 12–15"))!;
    expect(c).toMatchObject({ kind: "build", text: "Build reps toward top of range" });
  });
  test("a set below the range mid-session still says hold (that isn't a readiness claim)", () => {
    const c = cue(at("Barbell Row", MON, [[165, 8], [165, 5]]), ex("Barbell Row", "4 × 8"))!;
    expect(c.kind).toBe("hold");
  });
  test("extra sets added on top raise the bar: target counts them", () => {
    // 3 × 6 prescribed, card target bumped to 4 by an added set: three sets in is not yet the whole session
    expect(cue(at("Bench", MON, [[195, 6], [195, 6], [195, 6]]), ex("Bench", "3 × 6", 4))!.kind).toBe("build");
    expect(cue(at("Bench", MON, [[195, 6], [195, 6], [195, 6], [195, 6]]), ex("Bench", "3 × 6", 4))!.kind).toBe("progress");
  });
  test("without a card target, the scheme's set count is the target", () => {
    expect(prescribedSets({ scheme: "3 × 8" })).toBe(3);
    expect(prescribedSets({ scheme: "4 × 6", target: 5 })).toBe(5);
    expect(prescribedSets({ scheme: "4 × 6", target: 0 })).toBe(4);
    expect(prescribedSets({ scheme: "4 × 6", target: NaN })).toBe(4);
    expect(cue(at("Bench", MON, [[195, 6], [195, 6]]), { name: "Bench", scheme: "3 × 6" })!.kind).toBe("build");
    expect(cue(at("Bench", MON, [[195, 6], [195, 6], [195, 6]]), { name: "Bench", scheme: "3 × 6" })!.kind).toBe("progress");
  });
  test("a cue from the last session (nothing logged today) needs that whole session too", () => {
    const e = ex("Bench", "4 × 6");
    expect(cue(at("Bench", LAST, [[195, 6], [195, 6]]), e)).toMatchObject({ kind: "build", text: "Finish all 4 sets before adding weight", detail: "Last: 195 lb × 6, 6" });
    expect(cue(at("Bench", LAST, [[195, 6], [195, 6], [195, 6], [195, 6]]), e)).toMatchObject({ kind: "progress", detail: "Last: 195 lb × 6, 6, 6, 6" });
    expect(cue([...at("Bench", BEFORE, [[185, 4]]), ...at("Bench", LAST, [[195, 6], [195, 5]])], e)!.kind).toBe("hold");
    expect(cue([], e)).toEqual({ kind: "none", text: "Log a session to get a progression cue" });
  });
  test("through the real logger: progress shows only after the last prescribed set", () => {
    const store = localStore({ log: { [MON]: { kind: "push", exercises: [ex("Bench", "3 × 6")] } } });
    const card = () => store.db.log[MON].exercises![0];
    for (let i = 0; i < 3; i++) {
      expect(progressionCue(store.db, card(), MON)?.kind ?? "none", "before set " + (i + 1)).not.toBe("progress");
      logSet(store, MON, "Bench", 195, 6, 10_000 * (i + 1));
    }
    expect(progressionCue(store.db, card(), MON)!.kind).toBe("progress");
  });
});

describe("one-tap pre-fill: last weight and reps", () => {
  const squat = () => sessionFor(doc(), MON).exercises[0]; // Back Squat 3 × 6

  test("today's most recent working set wins, at every set index", () => {
    const lifts = [...at("Back Squat", LAST, [[275, 6], [285, 5], [295, 3]]), ...at("Back Squat", MON, [[280, 6], [290, 5]])];
    for (const i of [0, 1, 2, 3]) expect(prefill(doc({ lifts }), squat(), MON, i)).toMatchObject({ wt: 290, reps: 5, source: "today" });
  });
  test("even when today's sets match the last session exactly, the next set repeats today's last set", () => {
    const lifts = [...at("Back Squat", LAST, [[275, 6], [295, 3]]), ...at("Back Squat", MON, [[275, 6]])];
    expect(prefill(doc({ lifts }), squat(), MON, 1)).toMatchObject({ wt: 275, reps: 6, source: "today" });
  });
  test("most recent is by time logged, not list order (a sync can append an older set)", () => {
    const lifts = [{ lift: "Back Squat", wt: 300, reps: 4, d: MON, ts: 200 }, { lift: "Back Squat", wt: 280, reps: 6, d: MON, ts: 100 }];
    expect(prefill(doc({ lifts }), squat(), MON, 2)).toMatchObject({ wt: 300, reps: 4 });
  });
  test("sets with no reps or an unreadable weight are not working sets", () => {
    const lifts: Lift[] = [...at("Back Squat", MON, [[280, 6]], 100), { lift: "Back Squat", wt: 315, reps: 0, d: MON, ts: 200 }, { lift: "Back Squat", wt: -5, reps: 5, d: MON, ts: 300 }];
    expect(prefill(doc({ lifts }), squat(), MON, 1)).toMatchObject({ wt: 280, reps: 6, source: "today" });
  });
  test("nothing today: the same set of the most recent earlier session, its last set when today runs longer", () => {
    const lifts = [...at("Back Squat", BEFORE, [[225, 8]]), ...at("Back Squat", LAST, [[275, 6], [285, 5]])];
    expect(prefill(doc({ lifts }), squat(), MON, 0)).toMatchObject({ wt: 275, reps: 6, source: "last" });
    expect(prefill(doc({ lifts }), squat(), MON, 1)).toMatchObject({ wt: 285, reps: 5, source: "last" });
    expect(prefill(doc({ lifts }), squat(), MON, 5)).toMatchObject({ wt: 285, reps: 5, source: "last" });
  });
  test("no history: the prescribed default (program load, scheme reps)", () => {
    expect(prefill(doc(), squat(), MON, 0)).toMatchObject({ wt: 275, reps: 6, source: "program" });
    const bench = ex("Bench", "4 × 6");
    expect(prefill(doc(), bench, MON, 0)).toMatchObject({ wt: 195, reps: 6, source: "estimate" });
    expect(prefill(doc(), ex("Cable Crunch", "3 × 15"), MON, 0)).toEqual({ wt: 0, reps: 15, source: "none" });
  });
  test("an exercise added mid-session picks up its history, under another name for the same lift too", () => {
    const store = localStore({ lifts: [...at("Back Squat", LAST, [[285, 5]]), ...at("Bench", LAST, [[200, 6]])] });
    addExercise(store, MON, "Squat", "3 × 5");
    addExercise(store, MON, "Bench Press", "3 × 6");
    const list = store.db.log[MON].exercises!;
    const added = list.find((x) => x.name === "Squat")!, bench = list.find((x) => x.name === "Bench Press")!;
    expect(prefill(store.db, added, MON, 0)).toMatchObject({ wt: 285, reps: 5, source: "last" });
    expect(prefill(store.db, bench, MON, 0)).toMatchObject({ wt: 200, reps: 6, source: "last" });
    logSet(store, MON, "Squat", 295, 5, 1);
    expect(prefill(store.db, added, MON, 1)).toMatchObject({ wt: 295, reps: 5, source: "today" });
  });
  test("an exercise added mid-session with no history falls back to the program, else its scheme", () => {
    const store = localStore();
    addExercise(store, MON, "Overhead Press", "3 × 8");
    addExercise(store, MON, "Hip Thrust", "3 × 10");
    const list = store.db.log[MON].exercises!;
    expect(prefill(store.db, list.find((x) => x.name === "Overhead Press")!, MON, 0)).toMatchObject({ wt: 115, reps: 8 });
    expect(prefill(store.db, list.find((x) => x.name === "Hip Thrust")!, MON, 0)).toMatchObject({ wt: 0, reps: 10, source: "none" });
  });
  test("after a sync brings in a set logged on another device, the next pre-fill is that set", () => {
    const base = doc({ meta: { updated: 1000 }, log: { [MON]: { kind: "legs", exercises: [ex("Back Squat", "3 × 6")] } } });
    const phone = localStore(clone(base)), desktop = localStore(clone(base));
    logSet(desktop, MON, "Back Squat", 305, 4, 1);
    const merged = Sync.reconcile(base, phone.db, desktop.db, null).doc;
    const card = merged.log[MON].exercises!.find((x) => x.name === "Back Squat")!;
    expect(prefill(merged, card, MON, card.done)).toMatchObject({ wt: 305, reps: 4, source: "today" });
  });
  test("logging the pre-filled values is one tap: the next set pre-fills the same values", () => {
    const store = localStore({ lifts: at("Back Squat", LAST, [[275, 6], [275, 6], [275, 6]]) });
    const card = () => sessionFor(store.db, MON).exercises[0];
    for (let i = 0; i < 3; i++) {
      const p = prefill(store.db, card(), MON, card().done);
      expect([p.wt, p.reps]).toEqual([275, 6]);
      logSet(store, MON, card().name, p.wt, p.reps, 10_000 * (i + 1));
    }
    expect(store.db.lifts.filter((x) => x.d === MON).map((x) => [x.wt, x.reps])).toEqual([[275, 6], [275, 6], [275, 6]]);
  });
});

describe("barbell plate calculator", () => {
  test("John's examples", () => {
    expect(plateLoad(275)).toMatchObject({ ok: true, perSide: [45, 45, 25], text: "2×45 + 25 per side" });
    expect(plateLoad(135)).toMatchObject({ ok: true, perSide: [45], text: "45 per side" });
    expect(plateLoad(45)).toMatchObject({ ok: true, empty: true, perSide: [], text: "Empty bar" });
  });
  test("greedy per side, every plate size", () => {
    expect(plateLoad(140)).toMatchObject({ perSide: [45, 2.5] });
    expect(plateLoad(50)).toMatchObject({ perSide: [2.5] });
    expect(plateLoad(65)).toMatchObject({ perSide: [10] });
    expect(plateLoad(80)).toMatchObject({ perSide: [10, 5, 2.5] });
    expect(plateLoad(185)).toMatchObject({ perSide: [45, 25], text: "45 + 25 per side" });
    expect(plateLoad(225)).toMatchObject({ perSide: [45, 45], text: "2×45 per side" });
    expect(plateLoad(315)).toMatchObject({ text: "3×45 per side" });
    expect(plateLoad(405)).toMatchObject({ text: "4×45 per side" });
    expect(plateLoad(197.5)).toMatchObject({ ok: false }); // not a 5 lb step
    expect(plateLoad(195)).toMatchObject({ perSide: [45, 25, 5] });
    expect(plateLoad(200)).toMatchObject({ perSide: [45, 25, 5, 2.5] });
  });
  test("every 5 lb step from the bar to 600 loads exactly, with only real plates and no negatives", () => {
    for (let total = BAR_LB; total <= 600; total += 5) {
      const r = plateLoad(total);
      expect(r.ok, String(total)).toBe(true);
      if (!r.ok) continue;
      expect(r.perSide.every((p) => (PLATES as readonly number[]).includes(p))).toBe(true);
      expect(BAR_LB + 2 * r.perSide.reduce((s, p) => s + p, 0)).toBeCloseTo(total, 6);
      expect([...r.perSide].sort((a, b) => b - a)).toEqual(r.perSide); // heaviest first
    }
  });
  test("below the bar: a short note, no plates", () => {
    for (const w of [44, 25, 2.5]) expect(plateLoad(w)).toEqual({ ok: false, reason: "light", text: "Under the 45 lb bar" });
  });
  test("not loadable in 5 lb steps: a short note suggesting the nearest loads", () => {
    expect(plateLoad(137.5)).toEqual({ ok: false, reason: "uneven", text: "Not loadable in 2.5 lb plates · try 135 or 140 lb" });
    expect(plateLoad(276)).toMatchObject({ ok: false, reason: "uneven", text: "Not loadable in 2.5 lb plates · try 275 or 280 lb" });
    expect(plateLoad(47)).toMatchObject({ ok: false, reason: "uneven" });
  });
  test("blank, zero, negative or junk weights never crash", () => {
    for (const w of [0, -45, NaN, Infinity, -Infinity, undefined as unknown as number, "135" as unknown as number]) {
      expect(() => plateLoad(w)).not.toThrow();
      expect(plateLoad(w)).toMatchObject({ ok: false, reason: "invalid" });
    }
  });
  test("fmtPlates groups repeats", () => {
    expect(fmtPlates([45, 45, 45, 25, 10, 10, 2.5])).toBe("3×45 + 25 + 2×10 + 2.5");
    expect(fmtPlates([])).toBe("");
  });
});

describe("barbell detection", () => {
  test.each([
    "Squat", "Back Squat", "Front Squat", "Bench", "Bench Press", "Incline Barbell Press", "Incline Bench Press", "Close-Grip Bench",
    "Deadlift", "Romanian Deadlift", "Sumo Deadlift", "Barbell Row", "Pendlay Row", "Bent-Over Row", "Overhead Press", "OHP", "Military Press",
    "Push Press", "Barbell Hip Thrust", "Good Morning", "Barbell Curl",
  ])("%s shows plates", (name) => {
    expect(isBarbellLift(name)).toBe(true);
  });
  test.each([
    "Incline DB Press", "DB Bench Press", "Dumbbell Row", "Heavy DB RDL", "Single-Leg RDL", "Goblet Squat", "Hack Squat", "Smith Machine Squat",
    "Bulgarian Split Squat", "Split Squat", "Leg Press", "Trap-Bar Deadlift", "Landmine Press", "Cable Fly", "Seated Cable Row", "Lat Pulldown",
    "Pull-up", "Chin-up", "Dip", "Push-up", "Plank", "Lateral Raise", "Triceps Pushdown", "Leg Extension", "Chest-Supported Row", "Biceps Curl",
    "Hammer Curl", "EZ Bar Curl", "Machine Chest Press", "Jump Squat", "Bodyweight Squat", "Kettlebell Swing", "Seated Calf Raise", "", "   ",
  ])("%s does not", (name) => {
    expect(isBarbellLift(name)).toBe(false);
  });
  test("a timed scheme is never loaded, even for a barbell name", () => {
    expect(isBarbellLift("Back Squat", "3 × 6")).toBe(true);
    expect(isBarbellLift("Back Squat", "3 × 30s")).toBe(false);
  });
  test("the program's own lifts: barbell ones show, the rest skip", () => {
    const shows = new Set(["Back Squat", "Bench", "Overhead Press", "Barbell Row", "Romanian Deadlift"]);
    for (const item of Object.values(Sync.DEFAULT_PROGRAMS).flatMap((d) => d.items)) expect(isBarbellLift(item.name, item.scheme), item.name).toBe(shows.has(item.name));
    const lib = new Set(Object.values(LIBRARY).flat().filter((n) => isBarbellLift(n)));
    expect([...lib].sort()).toEqual(["Back Squat", "Barbell Row", "Bench", "Front Squat", "Overhead Press", "Romanian Deadlift"]);
  });
});
