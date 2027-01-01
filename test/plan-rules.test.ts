// The plan engine's safety rules: spacing for long runs, the weekly cap, the taper, skipped runs, red recovery, two
// devices' quality days, and records it can't read.
import { afterEach, describe, expect, test, vi } from "vitest";
import type { Store } from "../src/data/store";
import { Sync } from "../src/data/sync";
import type { Activity, Change, Doc } from "../src/data/types";
import { suggestionsFor, weekCap, type Suggestion } from "../src/domain/adapt";
import { answerSuggestion, applyChanges, undoChanges } from "../src/domain/changes";
import { setFeel } from "../src/domain/coach";
import { addDays, gapDays, mondayOf } from "../src/domain/dates";
import { planFor } from "../src/domain/run";
import { splitDay } from "../src/domain/training";
import { clone, doc } from "./pr3-helpers";
import { done, FRI, merge, miles, MON, plan, planStore, PREV, run, SAT, stackedDays, SUN, THU, TUE, types, WED } from "./plan-helpers";

const ids = (s: Store, today: string) => suggestionsFor(s, today).map((x) => x.id);
const card = (s: Store, today: string, prefix: string): Suggestion => {
  const c = suggestionsFor(s, today).find((x) => x.id.startsWith(prefix));
  if (!c) throw new Error("no " + prefix + " card, only: " + ids(s, today).join(" "));
  return c;
};
const apply = (s: Store, today: string, changes: Change[], id?: string) => { const r = applyChanges(s, today, changes, "Test", id); if (!r.ok) throw new Error(r.error); return r.undo; };
const accept = (s: Store, today: string, c: Suggestion) => apply(s, today, c.changes, c.id);
const game = (date: string, time: string, min = 90): Activity => run(date, 4, { name: "Evening Soccer", type: "Soccer", start: date + "T" + time + ":00", min });
const newest = (acts: Activity[]) => acts.sort((a, b) => (a.start! < b.start! ? 1 : -1));
const legs = (date: string, n: number) => Array.from({ length: n }, (_, i) => ({ lift: "Back Squat", wt: 275, reps: 6, d: date, ts: new Date(date + "T18:00").getTime() + i }));
const RACE = "2027-03-07";
afterEach(() => { vi.restoreAllMocks(); });

describe("a long run needs fresh legs too", () => {
  test("a game the evening before: with no safe day left it is shortened, and stays the week's long run", () => {
    const store = planStore(newest([...done(FRI), game(FRI, "19:00")])), c = card(store, FRI, "sport:");
    expect(c.reason).toContain("Long run 10 mi comes down to 7 miles");
    accept(store, FRI, c);
    expect(planFor(store.db, SAT)).toMatchObject({ type: "long", mi: 7 });
    expect(ids(store, SAT).filter((x) => x.startsWith("sport:"))).toEqual([]);
  });
  test("a game on Thursday evening: the long run moves past the 36 hours, and the week's miles stay", () => {
    const store = planStore(newest([...done(WED), game(THU, "20:30")])), c = card(store, THU, "sport:");
    accept(store, THU, c);
    expect(types(store.db, SAT, 2)).toEqual(["-", "long"]);
    expect(miles(store.db, MON)).toBe(20);
    expect(stackedDays(store.db, THU, 10)).toEqual([]);
  });
  test("heavy legs the evening before", () => {
    const store = planStore(done(FRI), { lifts: legs(FRI, 6) }), c = card(store, FRI, "legs:");
    expect(c).toMatchObject({ id: "legs:" + FRI + ":" + SAT, title: "Keep legs and the long run apart" });
    accept(store, FRI, c);
    const sat = planFor(store.db, SAT);
    expect(sat === null || sat.mi < 10).toBe(true);
  });
  test("an easy run after a game is left alone", () => {
    const store = planStore(newest([...done(WED), game(THU, "17:00", 60)]));
    expect(ids(store, THU)).toEqual([]);
    expect(planFor(store.db, FRI)?.type).toBe("easy");
  });
});

describe("the weekly cap is the cap", () => {
  /* three weeks at 16 miles: the cap is 18, and a week of 20 planned */
  const at16 = () => plan().filter((p) => p.d <= PREV).map((p) => run(p.d, p.type === "long" ? 7.5 : p.type === "easy" ? 4 : 4.5)).reverse();
  const weekOf = (extra: Partial<Doc["runPlan"]>) => planStore(at16(), { runPlan: extra });
  test("a week half a mile over it asks; a week right at it doesn't", () => {
    expect(weekCap(16)).toBe(18);
    const over = weekOf({ [SAT]: { type: "long", mi: 8.5, note: "" } });
    expect(miles(over.db, MON)).toBe(18.5);
    accept(over, MON, card(over, MON, "load:"));
    expect(miles(over.db, MON)).toBe(18);
    const at = weekOf({ [SAT]: { type: "long", mi: 8, note: "" } });
    expect(miles(at.db, MON)).toBe(18);
    expect(ids(at, MON)).toEqual([]);
  });
  test("when trimming can't get there, it says how far it gets and why", () => {
    const store = weekOf({ [WED]: { type: "tempo", mi: 14, note: "" } }), c = card(store, MON, "load:");
    accept(store, MON, c);
    const left = miles(store.db, MON);
    expect(left).toBeGreaterThan(18);
    expect(c.reason).toContain("Trimming only gets this week down to " + left);
    expect(c.reason).toContain("18 miles");
    expect(c.reason).not.toContain("come down to fit it");
  });
  /* 20 is his biggest week, so the cap is 22. Tempo 17, easy 3, long 3: nothing that may be cut */
  const stuck = () => planStore(done(PREV), { runPlan: { [WED]: { type: "tempo", mi: 17, note: "" }, [FRI]: { type: "easy", mi: 3, note: "" }, [SAT]: { type: "long", mi: 3, note: "" } } });
  test("when no run can be trimmed at all, it still warns, says why, and changes nothing", () => {
    const store = stuck(), c = card(store, MON, "load:");
    expect(miles(store.db, MON)).toBe(23);
    expect(c).toMatchObject({ id: "load:" + MON, title: "Over your weekly limit", warning: true, changes: [], lines: [{ area: "run", to: "23 miles, over the 22 mile limit" }] });
    expect(c.reason).toContain("can't be trimmed automatically, because workouts stay whole and no run drops below 3 miles");
  });
  test("dismissed, the warning stays away for that week, also on another device", () => {
    const store = stuck(), other = clone(store.db);
    store.update((db) => answerSuggestion(db, "load:" + MON, "dismissed"));
    for (const today of [MON, TUE]) expect(ids(store, today).filter((x) => x.startsWith("load:"))).toEqual([]);
    for (const db of [merge(null, store.db, other), merge(null, other, store.db)]) expect(ids(planStore(done(PREV), db), MON)).toEqual([]);
  });
  test("a week at the cap says nothing", () => {
    const store = stuck();
    store.update((db) => { db.runPlan[WED] = { type: "tempo", mi: 16, note: "" }; });
    expect(ids(store, MON)).toEqual([]);
  });
});

describe("a run he skipped", () => {
  test("keeps what it was, so a workout of his own on a day the plan left empty can be made up", () => {
    const steps = [{ k: "rep" as const, n: 4, min: 5, z: "T" as const }];
    const store = planStore(done(WED));
    apply(store, MON, [{ op: "run", date: THU, edit: { type: "interval", mi: 6, note: "hill repeats", steps } }]);
    apply(store, THU, [{ op: "run", date: THU, skip: true }]);
    expect(planFor(store.db, THU)).toBeNull();
    expect(store.db.runPlan[THU]).toMatchObject({ removed: true, skipped: true, type: "interval", mi: 6, note: "hill repeats", steps });
    expect(card(store, FRI, "missed:")).toMatchObject({ id: "missed:" + THU, reason: expect.stringContaining("hill repeats 6 mi on Thu, Jan 7 didn't happen") });
  });
  test("an edited one is judged by its edit, not by the generated plan", () => {
    const store = planStore(done(TUE));
    apply(store, MON, [{ op: "run", date: WED, edit: { type: "easy", mi: 8 } }]);
    apply(store, WED, [{ op: "run", date: WED, skip: true }]);
    expect(card(store, THU, "missed:").reason).toContain("Easy 8 mi on Wed, Jan 6 didn't happen");
  });
  test("one skipped by an older build still counts, from the generated plan", () => {
    const store = planStore(done(TUE), { runPlan: { [WED]: { removed: true, skipped: true } } });
    expect(card(store, THU, "missed:").reason).toContain("Cruise intervals 5 mi");
  });
  test("once a makeup is accepted, the same miss isn't counted again with the next one", () => {
    const store = planStore(done(TUE)), c = card(store, THU, "missed:");
    accept(store, THU, c);
    const moved = [THU, FRI, SAT, SUN].find((d) => planFor(store.db, d)?.type === "tempo")!;
    store.setStrava({ ...store.strava, acts: [run(moved, 5), ...store.strava.acts] });
    const later = suggestionsFor(store, addDays(SAT, 1)).filter((x) => x.id.startsWith("missed:"));
    for (const x of later) expect(x.id).not.toContain(WED);
  });
});

describe("the last three weeks before the race", () => {
  const taperDays = Array.from({ length: 21 }, (_, i) => addDays(RACE, i - 21));
  const weeksOf = (db: Doc) => [0, 7, 14, 21].map((n) => miles(db, addDays(mondayOf(taperDays[0]), n)));
  test.each(taperDays)("%s: whatever was missed, no card adds miles or moves a workout in", (today) => {
    const last = plan().filter((p) => p.d < today).at(-1)!;
    for (const skipped of [[last.d], plan().filter((p) => p.d < today).slice(-2).map((p) => p.d)]) {
      const store = planStore(done(addDays(today, -1), skipped)), before = weeksOf(store.db);
      for (const c of suggestionsFor(store, today).filter((x) => x.id.startsWith("missed:"))) accept(store, today, c);
      weeksOf(store.db).forEach((mi, i) => expect(mi).toBeLessThanOrEqual(before[i]));
    }
  });
  test("feeling great adds nothing either", () => {
    for (const today of taperDays) {
      const store = planStore(done(addDays(today, -1)));
      setFeel(store, today, "great", []);
      expect([today, ids(store, today).filter((x) => x.startsWith("feel:"))]).toEqual([today, []]);
    }
  });
  test("before the taper a miss is still made up", () => {
    const day = "2027-01-20", store = planStore(done(addDays(day, -1)));
    expect(gapDays(day, RACE)).toBeGreaterThan(22);
    expect(ids(store, addDays(day, 1))).toEqual(["missed:" + day]);
  });
});

describe("recovery is red on a hard day", () => {
  const red = (extra = {}, today = WED) => {
    const store = planStore(done(addDays(today, -1)), extra);
    for (let i = 3; i < 15; i++) store.health[addDays(today, -i)] = { recovery: { hrv: 60 + (i % 3), rhr: 50 } } as any;
    store.health[today] = { recovery: { hrv: 20, rhr: 70, sleepHrs: 4 } } as any;
    store.setStrava({ ...store.strava });
    return store;
  };
  test("is a card: nothing changes until he accepts, and undo brings the run and the card back", () => {
    const store = red(), before = clone(store.db), c = card(store, WED, "recovery:");
    expect(c).toMatchObject({ id: "recovery:" + WED, title: "Recovery is red today" });
    expect(c.lines[0]).toMatchObject({ label: "Wed, Jan 6", from: "Cruise intervals 5 mi", to: "Easy 3 mi" });
    expect(store.db).toEqual(before);
    const undo = accept(store, WED, c);
    expect(planFor(store.db, WED)).toMatchObject({ type: "easy", mi: 3 });
    expect(ids(store, WED).filter((x) => x.startsWith("recovery:"))).toEqual([]);
    expect(undoChanges(store, undo)).toEqual({ ok: true });
    expect(planFor(store.db, WED)).toMatchObject({ type: "tempo", mi: 5 });
    expect(ids(store, WED)).toContain(c.id);
  });
  test("dismissed, it stays away and the workout stays", () => {
    const store = red();
    store.update((db) => answerSuggestion(db, "recovery:" + WED, "dismissed"));
    expect(ids(store, WED)).toEqual([]);
    expect(planFor(store.db, WED)?.type).toBe("tempo");
  });
  test("says nothing on an easy day, before Strava has loaded, or once the run is done", () => {
    expect(ids(red({}, FRI), FRI)).toEqual([]);
    const loading = red();
    loading.setStrava({ acts: [], fetchedAt: 0, connected: null, athlete: null });
    expect(ids(loading, WED)).toEqual([]);
    const ran = red();
    ran.setStrava({ ...ran.strava, acts: [run(WED, 5), ...ran.strava.acts] });
    expect(ids(ran, WED).filter((x) => x.startsWith("recovery:"))).toEqual([]);
  });
});

describe("two quality days a week", () => {
  const toDay = (dow: number): Change[] => [{ op: "split", dow: 3, run: "none" }, { op: "split", dow, run: "quality" }];
  const quality = (db: Doc) => [1, 2, 3, 4, 5, 6, 0].filter((d) => splitDay(db, d).role === "quality");
  const apart = () => {
    const a = planStore(done(PREV)), base = clone(a.db), b = planStore(done(PREV), clone(base));
    apply(a, MON, toDay(4));
    b.db.meta.updated = a.db.meta.updated + 1000;
    apply(b, MON, toDay(2));
    return [merge(base, a.db, b.db), merge(base, b.db, a.db)];
  };
  test("made by two offline devices: a card keeps the one set last, and both devices show the same card", () => {
    const [x, y] = apart().map((db) => planStore(done(PREV), db)), c = card(x, MON, "quality:");
    expect(quality(x.db)).toEqual([2, 4]);
    expect(c.title).toBe("Two quality days a week");
    expect(c.reason).toContain("Tue was set last, so Thu goes back to no run");
    expect(ids(y, MON)).toContain(c.id);
    accept(x, MON, c);
    expect(quality(x.db)).toEqual([2]);
    expect(ids(x, MON).filter((id) => id.startsWith("quality:"))).toEqual([]);
  });
  test("dismissed: both stay, and a lift change on one of those days doesn't ask again", () => {
    const store = planStore(done(PREV), apart()[0]), c = card(store, MON, "quality:");
    store.update((db) => answerSuggestion(db, c.id, "dismissed"));
    apply(store, MON, [{ op: "split", dow: 4, lift: "arms" }]);
    expect(quality(store.db)).toEqual([2, 4]);
    expect(ids(store, MON).filter((id) => id.startsWith("quality:"))).toEqual([]);
  });
  test("a second one he chose himself is his call", () => {
    const store = planStore(done(PREV));
    apply(store, MON, [{ op: "split", dow: 1, run: "quality" }]);
    expect(quality(store.db)).toEqual([1, 3]);
    expect(ids(store, MON).filter((id) => id.startsWith("quality:"))).toEqual([]);
  });
});

describe("two hard days in a row", () => {
  /* his own split: quality on Friday, long on Saturday */
  const FRI_QUALITY: Change[] = [{ op: "split", dow: 3, run: "easy" }, { op: "split", dow: 5, run: "quality" }];
  const ownSplit = () => { const store = planStore(done(PREV)); apply(store, MON, FRI_QUALITY); return store; };
  const stack = (s: Store) => ids(s, MON).filter((x) => x.startsWith("stack:"));
  test("trimming miles or adding a note to his own layout isn't questioned", () => {
    const store = ownSplit();
    expect(types(store.db, FRI, 2)).toEqual(["tempo", "long"]);
    expect(stack(store)).toEqual([]);
    apply(store, MON, [{ op: "run", date: SAT, edit: { mi: 8 } }]);
    apply(store, MON, [{ op: "run", date: FRI, edit: { note: "on the track" } }]);
    expect(stack(store)).toEqual([]);
  });
  test("moving a run there, or making it harder, is", () => {
    const moved = planStore(done(PREV));
    apply(moved, MON, [{ op: "run", date: WED, moveTo: FRI }]);
    expect(stack(moved)).toEqual(["stack:" + FRI + ":" + SAT]);
    const harder = planStore(done(PREV));
    apply(harder, MON, [{ op: "run", date: FRI, edit: { type: "tempo" } }]);
    expect(stack(harder)).toEqual(["stack:" + FRI + ":" + SAT]);
  });
});

describe("records that can't be read", () => {
  const JUNK = [null, 5, "x", [], {}, { status: "pending" }, { status: "pending", changes: [] }, { status: "pending", title: "T", changes: [null] },
    { status: "pending", title: "T", changes: ["x"] }, { status: "pending", title: "T", changes: [{}] }, { status: "pending", changes: [{ op: "run" }] }];
  test("synced suggestions, answers and check-ins: dropped or repaired when the document loads", () => {
    const db = doc({
      suggestions: { ...Object.fromEntries(JUNK.map((x, i) => ["coach:" + i, x])), "coach:ok": { status: "pending", title: "Fine", changes: [{ op: "run", date: FRI, skip: true }] } },
      resolved: { a: null, b: 5, c: {}, d: { status: "dismissed" } },
      feel: { [MON]: "tired", [TUE]: { mood: 7, tags: "sore" }, [WED]: { mood: "great", tags: ["x", 4, null] }, [THU]: null },
    });
    expect(Object.keys(db.suggestions)).toEqual(["coach:ok"]);
    expect(db.suggestions["coach:ok"]).toMatchObject({ reason: "", created: "", ts: 0 });
    expect(db.resolved).toEqual({ d: { status: "dismissed", ts: 0 } });
    expect(db.feel).toEqual({ [TUE]: { mood: null, tags: [] }, [WED]: { mood: "great", tags: ["x"] }, [THU]: null });
    expect(Sync.normalize(clone(db))).toEqual(db);
  });
  test("one that gets past that costs its own card only, and the other cards still show", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const store = planStore(newest([...done(PREV), game(TUE, "17:00", 60)]));
    const good = ids(store, WED);
    expect(good).toEqual(["sport:" + TUE]);
    store.update((db) => {
      JUNK.slice(7).forEach((x, i) => { (db.suggestions as any)["coach:" + i] = { ts: i, ...(x as object) }; });
      (db.suggestions as any)["coach:bad-date"] = { status: "pending", title: "T", reason: "", ts: 9, changes: [{ op: "run", date: { no: 1 }, edit: { mi: {} } }, { op: "split", dow: "x" }] };
      (db.feel as any)[WED] = { mood: 4, tags: 12 };
    });
    expect(ids(store, WED)).toEqual(good);
  });
});
