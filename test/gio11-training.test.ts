// QA on release 63, lifting: cards that are one exercise under two names, sets that can't be sets, and the progression
// cue after a session he stopped short.
import { describe, expect, test } from "vitest";
import type { Store } from "../src/data/store";
import type { Exercise, Lift } from "../src/data/types";
import { addExercise, cardSets, deleteSet, logLoose, logSet, progressionCue, removeExercise, setKind, undoSet, warmupsOn } from "../src/domain/training";
import { doc, localStore } from "./pr3-helpers";

const MON = "2026-12-28", LAST = "2026-12-21";
const names = (s: Store) => s.db.log[MON].exercises!.map((x) => x.name);
const card = (s: Store, name: string) => s.db.log[MON].exercises!.find((x) => x.name === name)!;
const sets = (s: Store) => s.db.lifts.map((x) => x.lift + " " + x.wt);

describe.each([["Squat", "Back Squat"], ["Bench Press", "Bench"]])("%s next to %s", (alias, name) => {
  function both() {
    const s = localStore({ log: { [MON]: { kind: "full", exercises: [{ name, scheme: "3 × 6", target: 3, done: 0 }] } } });
    addExercise(s, MON, alias, "3 × 6");
    logSet(s, MON, name, 275, 6, 10_000);
    logSet(s, MON, alias, 225, 6, 20_000);
    return s;
  }
  test("removing one leaves the other card's set, and its count, alone", () => {
    const s = both();
    expect(removeExercise(s, MON, alias)).toBe(1);
    expect(names(s)).toEqual([name]);
    expect(sets(s)).toEqual([name + " 275"]);
    expect(card(s, name).done).toBe(1);
  });
  test("the same the other way round", () => {
    const s = both();
    removeExercise(s, MON, name);
    expect(sets(s)).toEqual([alias + " 225"]);
    expect(card(s, alias).done).toBe(1);
  });
  test("each card shows and undoes only its own sets, warm-ups too", () => {
    const s = both();
    logSet(s, MON, alias, 135, 8, 30_000, { warm: true });
    expect(cardSets(s.db, MON, card(s, name)).map((x) => x.wt)).toEqual([275]);
    expect(cardSets(s.db, MON, card(s, alias)).map((x) => x.wt)).toEqual([135, 225]);
    expect(warmupsOn(s.db, name, MON)).toEqual([]);
    expect(undoSet(s, MON, name)).toBe("removed");
    expect(sets(s)).toEqual([alias + " 225", alias + " 135"]);
  });
  test("deleting a card's last set takes that card away, though the other still has sets", () => {
    const s = both();
    deleteSet(s, s.db.lifts.find((x) => x.lift === alias)!);
    expect(names(s)).toEqual([name]);
    expect(sets(s)).toEqual([name + " 275"]);
  });
  test("switching the day's type drops the untouched one, whatever the other's warm-ups", () => {
    const s = localStore({ log: { [MON]: { kind: "full", exercises: [{ name, scheme: "3 × 6", target: 3, done: 0 }, { name: alias, scheme: "3 × 6", target: 3, done: 0 }] } } });
    logSet(s, MON, alias, 135, 8, 10_000, { warm: true });
    setKind(s, MON, "arms");
    expect(names(s)).toContain(alias);
    expect(names(s)).not.toContain(name);
  });
  test("with one card, a set under either name is still its set", () => {
    const s = localStore({ log: { [MON]: { kind: "full", exercises: [{ name, scheme: "3 × 6", target: 3, done: 1 }] } }, lifts: [{ lift: alias, wt: 225, reps: 6, d: MON, ts: 1 }] });
    expect(cardSets(s.db, MON, card(s, name))).toHaveLength(1);
  });
});

describe("a new set follows the same rule as an edited one", () => {
  const BAD: [number, number][] = [[185, 0], [185, 2.5], [185, -1], [185, 1001], [185, NaN], [-5, 6], [2001, 6], [NaN, 6]];
  test.each(BAD)("%s lb × %s is refused on a card, and nothing changes", (wt, reps) => {
    const s = localStore(), before = JSON.stringify(s.db);
    expect(logSet(s, MON, "Back Squat", wt, reps, 10_000)).toMatchObject({ pr: false, invalid: true });
    expect(logLoose(s, MON, "Back Squat", wt, reps)).toMatchObject({ pr: false, invalid: true });
    expect(JSON.stringify(s.db)).toBe(before);
    expect(logSet(s, MON, "Back Squat", 185, 6, 10_100).ignored).toBeUndefined(); // the refused tap doesn't count as the first of a double tap
    expect(s.db.lifts).toHaveLength(1);
  });
  test("bodyweight and a half-pound weight are fine", () => {
    const s = localStore();
    logSet(s, MON, "Back Squat", 0, 12, 10_000);
    logLoose(s, MON, "Curl", 27.5, 10);
    expect(s.db.lifts.map((x) => x.wt)).toEqual([0, 27.5]);
  });
});

describe("Ready to progress waits for a whole last session", () => {
  const at = (n: number): Lift[] => Array.from({ length: n }, (_, i) => ({ lift: "Bench", wt: 185, reps: 8, d: LAST, ts: 1000 + i }));
  const today: Exercise = { name: "Bench", scheme: "4 × 6–8", target: 4, done: 0 };
  const cue = (n: number, last?: Partial<Exercise>) => progressionCue(doc({ lifts: at(n), log: last ? { [LAST]: { kind: "push", exercises: [{ name: "Bench", target: 4, done: n, ...last }] } } : {} }), today, MON)!;
  test("one set of 185 × 8 on a 4 × 6–8 lift isn't ready", () => {
    expect(cue(1, {})).toMatchObject({ kind: "build", text: "Finish all 4 sets before adding weight", detail: "Last: 185 lb × 8" });
    expect(cue(3).kind).toBe("build");
  });
  test("all four are", () => expect(cue(4, {})).toMatchObject({ kind: "progress", text: "Ready to progress: +5 lb" }));
  test("that day's own target counts: a cut session he finished was a whole one", () => {
    expect(cue(3, { target: 3 }).kind).toBe("progress");
    expect(cue(4, { target: 5 }).kind).toBe("build");
  });
  test("a set below the range still says hold", () => {
    expect(progressionCue(doc({ lifts: [{ lift: "Bench", wt: 185, reps: 4, d: LAST, ts: 1 }] }), today, MON)!.kind).toBe("hold");
  });
});
