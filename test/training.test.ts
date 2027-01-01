// PR 1 regressions: muscle mapping for every library exercise, set logging integrity, day-type switching.
import { describe, expect, test } from "vitest";
import { createStore, type Store } from "../src/data/store";
import { Sync } from "../src/data/sync";
import type { Doc, ProgramItem } from "../src/data/types";
import { MUSCLES, musclesFor, type Muscle } from "../src/domain/muscles";
import {
  addExercise, chosenKind, DAY_KINDS, isDayDone, isDayKind, isLiftKind, setsSummary, suggestions, deleteSet, DOUBLE_TAP_MS, editSet, kindOrder, LIBRARY, liftingKindFor, loggedOn, loggedSets, logSet,
  plannedKind, removeExercise, sessionFor, setKind, setsOn, undoSet,
} from "../src/domain/training";
import { applyAction } from "../src/domain/coach";

/* the built-in programs every document starts with */
const PROGRAM: Record<string, ProgramItem[]> = Object.fromEntries(Object.entries(Sync.DEFAULT_PROGRAMS).map(([k, d]) => [k, d.items]));

const MON = "2026-12-28"; // Lower
const WED = "2026-12-30"; // Tempo run
const SUN = "2027-01-03"; // Rest

function localStore(initial: Partial<Doc> = {}): Store {
  const data = new Map<string, string>([["platform.v2", JSON.stringify(Sync.normalize(JSON.parse(JSON.stringify(initial))))]]);
  return createStore({
    storage: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) },
    fetch: (async () => { throw new Error("offline"); }) as typeof fetch,
    setTimeout: () => 0, clearTimeout: () => {},
  });
}
let clock = 1_000_000;
const tick = () => (clock += 60_000); // sets a minute apart, like real sets
const ex = (store: Store, k: string, name: string) => store.db.log[k]?.exercises?.find((x) => x.name === name);

/* The primary muscles every exercise in the app should light up. */
const EXPECTED: Record<string, Muscle[]> = {
  // upper
  "Bench": ["upperChest"], "Incline DB Press": ["upperChest", "delts"], "Overhead Press": ["delts"], "Barbell Row": ["lats"],
  "Chest-Supported Row": ["lats"], "Lat Pulldown": ["lats"], "Pull-up": ["lats"], "Seated Cable Row": ["lats"], "Lateral Raise": ["delts"],
  "Rear Delt Fly": ["delts"], "Face Pull": ["delts"], "Biceps Curl": ["biceps"], "Hammer Curl": ["biceps"], "Triceps Pushdown": ["triceps"],
  "Overhead Triceps Ext": ["triceps"], "Dip": ["triceps", "upperChest"], "Cable Fly": ["upperChest"],
  // lower
  "Back Squat": ["quads", "glutes"], "Front Squat": ["quads", "glutes"], "Leg Press": ["quads", "glutes"], "Heavy DB RDL": ["hamstrings", "glutes"],
  "Romanian Deadlift": ["hamstrings", "glutes"], "Trap-Bar Deadlift": ["hamstrings", "glutes"], "Split Squat": ["quads", "glutes"],
  "Walking Lunge": ["quads", "glutes"], "Bulgarian Split Squat": ["quads", "glutes"], "Leg Curl": ["hamstrings"], "Leg Extension": ["quads"],
  "Hip Thrust": ["glutes"], "Standing Calf Raise": ["calves"], "Seated Calf Raise": ["calves"], "Hack Squat": ["quads", "glutes"],
  // arms and shoulders
  "Arnold Press": ["delts"], "Upright Row": ["delts", "lats"], "Shrug": ["delts", "lats"], "Preacher Curl": ["biceps"],
  "Incline DB Curl": ["biceps"], "Skull Crusher": ["triceps"],
  // core
  "Plank": ["core"], "Hanging Leg Raise": ["core"], "Cable Crunch": ["core"], "Ab Wheel": ["core"], "Russian Twist": ["core"],
  "Back Extension": ["hamstrings", "glutes"],
};
const sorted = (m: Muscle[]) => [...m].sort((a, b) => MUSCLES.indexOf(a) - MUSCLES.indexOf(b));

describe("muscle mapping", () => {
  const every = [...new Set([...Object.values(LIBRARY).flat(), ...Object.values(PROGRAM).flat().map((x) => x!.name)])];

  test("the expected table covers every exercise in the library and the programs", () => {
    expect(every.filter((n) => !(n in EXPECTED))).toEqual([]);
  });

  test.each(every)("%s hits the right primary muscles", (name) => {
    expect(sorted(musclesFor(name).primary)).toEqual(sorted(EXPECTED[name]));
  });

  test("the three that used to light up chest no longer do", () => {
    expect(musclesFor("Chest-Supported Row").primary).toEqual(["lats"]);
    expect(musclesFor("Rear Delt Fly").primary).toEqual(["delts"]);
    expect(musclesFor("Incline DB Curl").primary).toEqual(["biceps"]);
    for (const n of ["Chest-Supported Row", "Rear Delt Fly", "Incline DB Curl"]) expect(musclesFor(n).primary).not.toContain("upperChest");
  });

  test("the default Pull day works back and biceps, not chest", () => {
    const pull = PROGRAM.pull!.flatMap((x) => musclesFor(x.name).primary);
    expect(pull).not.toContain("upperChest");
    expect(pull).toEqual(expect.arrayContaining(["lats", "biceps", "delts"]));
  });

  test("an unknown custom name lights nothing rather than something wrong", () => {
    expect(musclesFor("Sled Push Thing").primary).toEqual([]);
  });
});

describe("undoSet", () => {
  test("removes the set it logged, not a lift added from the Strength log", () => {
    const store = localStore();
    logSet(store, MON, "Back Squat", 275, 6, tick());
    store.db.lifts.push({ lift: "Back Squat", wt: 135, reps: 10, d: MON, ts: store.stamp() }); // Strength log warm-up, logged after
    store.save();
    logSet(store, MON, "Back Squat", 285, 5, tick());
    undoSet(store, MON, "Back Squat");
    expect(setsOn(store.db, "Back Squat", MON).map((x) => x.wt)).toEqual([275, 135]);
    expect(ex(store, MON, "Back Squat")!.done).toBe(1);
  });

  test("never removes a lift the coach logged", () => {
    const store = localStore();
    logSet(store, MON, "Back Squat", 275, 6, tick());
    applyAction(store, MON, { tool: "log_lift", input: { lift: "Back Squat", wt: 315, reps: 1 } });
    undoSet(store, MON, "Back Squat");
    expect(setsOn(store.db, "Back Squat", MON).map((x) => x.wt)).toEqual([315]);
    expect(ex(store, MON, "Back Squat")!.done).toBe(0);
  });

  test("old untagged sets (legacy checkmarks): only the count drops, no lift is ever deleted", () => {
    const store = localStore({
      log: { [MON]: { kind: "legs", exercises: [{ name: "Back Squat", scheme: "3 × 6", target: 3, done: 2 }] } },
      lifts: [{ lift: "Back Squat", wt: 275, reps: 6, d: MON, ts: 1 }, { lift: "Back Squat", wt: 280, reps: 6, d: MON, ts: 2 }],
    });
    undoSet(store, MON, "Back Squat");
    // as many lifts as ticks, but nothing ties them to the card: they could be Strength log or coach entries
    expect(store.db.lifts.map((x) => x.wt)).toEqual([275, 280]);
    expect(ex(store, MON, "Back Squat")!.done).toBe(1);
    undoSet(store, MON, "Back Squat");
    expect(store.db.lifts.map((x) => x.wt)).toEqual([275, 280]);
    expect(ex(store, MON, "Back Squat")!.done).toBe(0);
    expect(Object.keys(store.db.meta.deleted).some((k) => k.startsWith("lifts|"))).toBe(false);
  });

  test("a card-logged set is undone even when an untagged lift came after it", () => {
    const store = localStore({
      log: { [MON]: { kind: "legs", exercises: [{ name: "Back Squat", scheme: "3 × 6", target: 3, done: 1 }] } },
      lifts: [{ lift: "Back Squat", wt: 275, reps: 6, d: MON, ts: 1 }], // a legacy checkmark's lift
    });
    logSet(store, MON, "Back Squat", 285, 5, tick());
    store.db.lifts.push({ lift: "Back Squat", wt: 135, reps: 10, d: MON, ts: store.stamp() + 5 }); // untagged, newest
    store.save();
    undoSet(store, MON, "Back Squat");
    expect(setsOn(store.db, "Back Squat", MON).map((x) => x.wt)).toEqual([275, 135]);
    undoSet(store, MON, "Back Squat"); // what is left is the legacy tick: count only
    expect(setsOn(store.db, "Back Squat", MON).map((x) => x.wt)).toEqual([275, 135]);
    expect(ex(store, MON, "Back Squat")!.done).toBe(0);
  });

  test("the deleted set gets a tombstone so other devices drop it too", () => {
    const store = localStore();
    logSet(store, MON, "Back Squat", 275, 6, tick());
    undoSet(store, MON, "Back Squat");
    expect(Object.keys(store.db.meta.deleted).some((k) => k.startsWith("lifts|"))).toBe(true);
  });
});

describe("logging", () => {
  test("a double tap on LOG SET logs one set", () => {
    const store = localStore();
    const t = tick();
    expect(logSet(store, MON, "Back Squat", 275, 6, t).ignored).toBeUndefined();
    expect(logSet(store, MON, "Back Squat", 275, 6, t + 120).ignored).toBe(true);
    expect(logSet(store, MON, "Back Squat", 275, 6, t + DOUBLE_TAP_MS - 1).ignored).toBe(true);
    expect(setsOn(store.db, "Back Squat", MON)).toHaveLength(1);
    expect(ex(store, MON, "Back Squat")!.done).toBe(1);
    logSet(store, MON, "Back Squat", 275, 6, t + DOUBLE_TAP_MS + 1);
    expect(ex(store, MON, "Back Squat")!.done).toBe(2);
  });

  test("the guard is per exercise: two different exercises can log back to back", () => {
    const store = localStore();
    const t = tick();
    logSet(store, MON, "Back Squat", 275, 6, t);
    expect(logSet(store, MON, "Leg Extension", 120, 12, t + 50).ignored).toBeUndefined();
  });

  test("sets logged from the card carry an id", () => {
    const store = localStore();
    logSet(store, MON, "Back Squat", 275, 6, tick());
    expect(store.db.lifts[0].id).toMatch(/^s/);
  });

  test("tap-to-edit changes the set in place and tombstones the old values", () => {
    const store = localStore();
    logSet(store, MON, "Back Squat", 275, 6, tick());
    logSet(store, MON, "Back Squat", 275, 6, tick());
    const first = loggedSets(store.db, MON, ex(store, MON, "Back Squat")!)[0];
    expect(editSet(store, first, 285, 5)).toBe(true);
    const sets = loggedSets(store.db, MON, ex(store, MON, "Back Squat")!);
    expect(sets.map((x) => [x.wt, x.reps])).toEqual([[285, 5], [275, 6]]);
    expect(sets[0].id).toBe(first.id);
    expect(Object.keys(store.db.meta.deleted).some((k) => k.includes("275,6"))).toBe(true);
    expect(editSet(store, sets[0], -5, 5)).toBe(false);
    expect(editSet(store, sets[0], 285, 0)).toBe(false);
  });

  test("an edit survives a merge with a device that still has the old values", () => {
    const store = localStore();
    logSet(store, MON, "Back Squat", 275, 6, tick());
    const old = JSON.parse(JSON.stringify(store.db));
    editSet(store, store.db.lifts[0], 285, 5);
    const merged = Sync.reconcile(old, store.db, old, null).doc;
    expect(merged.lifts.map((x) => x.wt)).toEqual([285]);
  });
});

describe("Strength log deletes keep the workout count in step", () => {
  test("deleting a logged set lowers that exercise's done count", () => {
    const store = localStore();
    logSet(store, MON, "Back Squat", 275, 6, tick());
    logSet(store, MON, "Back Squat", 285, 5, tick());
    store.db.log[MON].finished = true;
    const last = store.db.lifts[1];
    expect(deleteSet(store, last)).toMatchObject({ record: last, index: 1 });
    expect(ex(store, MON, "Back Squat")!.done).toBe(1);
    expect(store.db.log[MON].finished).toBe(false);
    expect(store.db.lifts.map((x) => x.wt)).toEqual([275]);
  });

  test("deleting a lift that was never a ticked set leaves the count alone", () => {
    const store = localStore();
    logSet(store, MON, "Back Squat", 275, 6, tick());
    store.db.lifts.push({ lift: "Back Squat", wt: 135, reps: 10, d: MON, ts: store.stamp() });
    deleteSet(store, store.db.lifts[1]);
    expect(ex(store, MON, "Back Squat")!.done).toBe(1);
  });

  test("a lift that is already gone changes nothing", () => {
    const store = localStore();
    logSet(store, MON, "Back Squat", 275, 6, tick());
    expect(deleteSet(store, { lift: "Back Squat", wt: 1, reps: 1, d: MON, ts: 1 })).toBeNull();
    expect(ex(store, MON, "Back Squat")!.done).toBe(1);
  });
});

describe("removing an exercise", () => {
  test("takes its logged sets with it and leaves other lifts", () => {
    const store = localStore();
    logSet(store, MON, "Back Squat", 275, 6, tick());
    logSet(store, MON, "Leg Extension", 120, 12, tick());
    store.db.lifts.push({ lift: "Deadlift", wt: 405, reps: 1, d: MON, ts: store.stamp() });
    expect(removeExercise(store, MON, "Back Squat")).toBe(1);
    expect(store.db.lifts.map((x) => x.lift).sort()).toEqual(["Deadlift", "Leg Extension"]);
    expect(sessionFor(store.db, MON).exercises.map((x) => x.name)).not.toContain("Back Squat");
  });

  test("the removal reaches the cloud copy through merges", () => {
    const store = localStore();
    logSet(store, MON, "Back Squat", 275, 6, tick());
    const cloud = JSON.parse(JSON.stringify(store.db));
    removeExercise(store, MON, "Back Squat");
    const merged = Sync.reconcile(cloud, store.db, cloud, null).doc;
    expect(merged.lifts).toHaveLength(0);
    expect(merged.log[MON].exercises!.map((x: { name: string }) => x.name)).not.toContain("Back Squat");
  });
});

describe("switching a saved day's type", () => {
  test("Lower -> Push replaces the untouched exercises with Push", () => {
    const store = localStore();
    addExercise(store, MON, "Hip Thrust"); // the Lower session is now saved
    setKind(store, MON, "push");
    const names = sessionFor(store.db, MON).exercises.map((x) => x.name);
    expect(sessionFor(store.db, MON).kind).toBe("push");
    expect(names).toEqual(PROGRAM.push!.map((x) => x.name));
  });

  test("exercises with logged sets stay, the rest become the new day", () => {
    const store = localStore();
    logSet(store, MON, "Back Squat", 275, 6, tick());
    expect(loggedOn(store.db, MON)).toBe(1);
    setKind(store, MON, "push");
    const names = sessionFor(store.db, MON).exercises.map((x) => x.name);
    expect(names[0]).toBe("Back Squat");
    expect(names.slice(1)).toEqual(PROGRAM.push!.map((x) => x.name));
    expect(names).not.toContain("Leg Extension");
    expect(setsOn(store.db, "Back Squat", MON)).toHaveLength(1);
  });

  test("the switch syncs: replaced exercises don't come back from the cloud copy", () => {
    const store = localStore();
    addExercise(store, MON, "Hip Thrust");
    const cloud = JSON.parse(JSON.stringify(store.db));
    setKind(store, MON, "pull");
    const merged = Sync.reconcile(cloud, store.db, cloud, null).doc;
    expect(merged.log[MON].kind).toBe("pull");
    expect(merged.log[MON].exercises!.map((x: { name: string }) => x.name)).toEqual(PROGRAM.pull!.map((x) => x.name));
  });

  test("switching back brings the first type's program back", () => {
    const store = localStore();
    addExercise(store, MON, "Hip Thrust");
    setKind(store, MON, "push");
    setKind(store, MON, "legs");
    expect(sessionFor(store.db, MON).exercises.map((x) => x.name)).toEqual(PROGRAM.legs!.map((x) => x.name));
  });

  test("an unsaved draft day just follows the new type", () => {
    const store = localStore();
    setKind(store, MON, "pull");
    expect(sessionFor(store.db, MON)).toMatchObject({ kind: "pull", draft: true });
    expect(sessionFor(store.db, MON).exercises.map((x) => x.name)).toEqual(PROGRAM.pull!.map((x) => x.name));
  });

  test("switching to Rest drops untouched exercises", () => {
    const store = localStore();
    addExercise(store, MON, "Hip Thrust");
    setKind(store, MON, "rest");
    expect(store.db.log[MON].exercises).toBeUndefined();
    expect(chosenKind(store.db, MON)).toBe("rest");
  });
});

describe("adding an exercise on a run or rest day", () => {
  test("from the muscle sheet on the Wednesday tempo day it becomes a real lifting day", () => {
    const store = localStore();
    expect(plannedKind(store.db, WED)).toBeNull();
    const kind = addExercise(store, WED, "Lat Pulldown", undefined, liftingKindFor("Lat Pulldown", musclesFor));
    expect(kind).toBe("pull");
    expect(chosenKind(store.db, WED)).toBe("pull");
    expect(sessionFor(store.db, WED).exercises.map((x) => x.name)).toEqual(["Lat Pulldown"]);
  });

  test("on Sunday's rest day the exercise shows instead of vanishing", () => {
    const store = localStore();
    addExercise(store, SUN, "Leg Curl", undefined, liftingKindFor("Leg Curl", musclesFor));
    expect(chosenKind(store.db, SUN)).toBe("legs");
    expect(sessionFor(store.db, SUN).exercises.map((x) => x.name)).toEqual(["Leg Curl"]);
  });

  test("never labels a Wednesday with exercises as conditioning", () => {
    const legacy = Sync.normalize({ log: { [WED]: { exercises: [{ name: "Bench", target: 3, done: 1 }] } } });
    expect(chosenKind(legacy, WED)).toBe("full");
    const cardio = Sync.normalize({ log: { [WED]: { done: true } } });
    expect(chosenKind(cardio, WED)).toBe("soccer"); // an old logged conditioning day keeps its record
  });

  test("the kind picker no longer offers Soccer", () => {
    expect(kindOrder(localStore().db)).not.toContain("soccer");
    expect(Object.values(DAY_KINDS).map((k) => k.name)).not.toContain("Soccer");
  });

  test("liftingKindFor follows the exercise", () => {
    expect(liftingKindFor("Back Squat", musclesFor)).toBe("legs");
    expect(liftingKindFor("Bench", musclesFor)).toBe("push");
    expect(liftingKindFor("Barbell Row", musclesFor)).toBe("pull");
    expect(liftingKindFor("Lateral Raise", musclesFor)).toBe("arms");
    expect(liftingKindFor("Plank", musclesFor)).toBe("full");
  });
});

describe("an unknown day kind never breaks drawing", () => {
  /* as if a bad backup or an older build left it there without going through normalize */
  const withBadKind = (kind: unknown, extra: object = {}) => {
    const store = localStore();
    store.db.log[MON] = { kind: kind as any, ...extra };
    return store;
  };

  test.each(["bad", "constructor", "toString", "__proto__", 42])("kind %s is treated as no choice", (kind) => {
    const store = withBadKind(kind);
    expect(isDayKind(store.db, kind)).toBe(false);
    expect(isLiftKind(store.db, kind as any)).toBe(false);
    expect(chosenKind(store.db, MON)).toBeNull();
    expect(plannedKind(store.db, MON)).toBe("legs"); // falls back to the weekly split
    expect(() => isDayDone(store.db, MON)).not.toThrow();
    expect(() => sessionFor(store.db, MON)).not.toThrow();
    expect(() => setsSummary(store.db, MON)).not.toThrow();
    expect(() => suggestions(store.db, MON)).not.toThrow();
  });

  test("logged exercises under a bad kind still read as a lifting day", () => {
    const store = withBadKind("bad", { exercises: [{ name: "Bench", scheme: "3 × 5", target: 3, done: 1 }] });
    expect(isLiftKind(store.db, chosenKind(store.db, MON))).toBe(true);
    expect(sessionFor(store.db, MON).exercises.map((x) => x.name)).toEqual(["Bench"]);
  });

  test("setKind ignores a kind it doesn't know instead of throwing", () => {
    const store = localStore();
    expect(() => setKind(store, MON, "bad" as any)).not.toThrow();
    expect(store.db.log[MON]?.kind).toBeUndefined();
  });

  test("the exact backup from the report is refused and nothing renders it", () => {
    const store = localStore();
    expect(store.importBackup('{"log":{"2026-12-28":{"kind":"bad"}}}')).toBe(false);
    expect(Sync.isBackup({ log: { "2026-12-28": { kind: "bad" } } })).toBe(false);
    expect(store.db.log[MON]).toBeUndefined();
  });

  test("a real backup that also carries a bad kind imports, with the kind dropped", () => {
    const store = localStore();
    const file = { log: { [MON]: { kind: "bad" } }, lifts: [{ lift: "Bench", wt: 225, reps: 5, d: MON }] };
    expect(store.importBackup(JSON.stringify(file))).toBe(true);
    expect(store.db.lifts).toHaveLength(1);
    expect(store.db.log[MON]?.kind).toBeUndefined();
    expect(() => sessionFor(store.db, MON)).not.toThrow();
  });
});
