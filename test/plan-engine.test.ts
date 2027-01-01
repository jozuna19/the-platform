// The adaptive plan engine: what sets off a suggestion, what it suggests, and that nothing changes until he accepts.
import { describe, expect, test } from "vitest";
import { createStore, type Store } from "../src/data/store";
import type { Activity, Doc } from "../src/data/types";
import { legSetsDone, LEGS_GAP_H, SPORT_GAP_H, suggestionsFor, weekCap, WEEK_CAP, type Suggestion } from "../src/domain/adapt";
import { answerSuggestion, applyChanges, undoChanges } from "../src/domain/changes";
import { runAction, setFeel } from "../src/domain/coach";
import { addDays, mondayOf } from "../src/domain/dates";
import { curZones, planFor, setRun } from "../src/domain/run";
import { prefill, sessionFor } from "../src/domain/training";
import { clone, doc } from "./pr3-helpers";
import { done, FRI, merge, miles, MON, ON_PACE, plan, planStore, PREV, profile, run, SAT, stackedDays, SUN, THU, TUE, types, WED } from "./plan-helpers";

const ids = (s: Store, today: string) => suggestionsFor(s, today).map((x) => x.id);
const card = (s: Store, today: string, prefix: string): Suggestion => {
  const c = suggestionsFor(s, today).find((x) => x.id.startsWith(prefix));
  if (!c) throw new Error("no " + prefix + " card, only: " + ids(s, today).join(" "));
  return c;
};
const accept = (s: Store, today: string, c: Suggestion) => {
  const r = applyChanges(s, today, c.changes, c.title, c.id);
  if (!r.ok) throw new Error(r.error);
  return r.undo;
};
const dismiss = (s: Store, id: string) => s.update((db) => answerSuggestion(db, id, "dismissed"));
const soccer = (date: string, time = "18:00", min = 90): Activity => run(date, 4, { name: "Evening Soccer", type: "Soccer", start: date + "T" + time + ":00", min });
const withActs = (acts: Activity[], extra = {}) => planStore(acts.sort((a, b) => (a.start! < b.start! ? 1 : -1)), extra);
const legs = (date: string, n: number, time = "18:00") =>
  Array.from({ length: n }, (_, i) => ({ lift: "Back Squat", wt: 275, reps: 6, d: date, ts: new Date(date + "T" + time).getTime() + i }));

describe("when everything goes to plan", () => {
  test("no cards on any day of a normal week", () => {
    for (let i = 0; i < 7; i++) {
      const today = addDays(MON, i), store = planStore(done(addDays(today, -1)));
      expect([today, ids(store, today)]).toEqual([today, []]);
    }
  });
  test("a card only suggests: the plan is untouched until he accepts", () => {
    const store = withActs([...done(PREV), soccer(TUE)]), before = clone(store.db);
    expect(suggestionsFor(store, WED).length).toBeGreaterThan(0);
    expect(store.db).toEqual(before);
  });
});

describe("missed runs", () => {
  const missedWed = () => planStore(done(addDays(WED, -1)));
  test("a missed workout moves to a day with room, never next to another hard day", () => {
    const store = missedWed(), c = card(store, THU, "missed:");
    expect(c).toMatchObject({ id: "missed:" + WED, title: "Missed workout", src: "plan" });
    expect(c.reason).toContain("Cruise intervals 5 mi on Wed, Jan 6 didn't happen");
    expect(c.lines).toEqual([{ area: "run", label: "Thu, Jan 7", from: "No run", to: "Cruise intervals 5 mi" }]);
    accept(store, THU, c);
    expect(types(store.db, MON)).toEqual(["-", "-", "tempo", "tempo", "easy", "long", "-"]); // Wed stays on record as missed
    expect(stackedDays(store.db, THU, 7)).toEqual([]);
    expect(planFor(store.db, THU)!.steps).toEqual(plan()[0].steps);
  });
  test("with no day free of hard neighbours, a little is spread over easy runs instead of crammed", () => {
    const store = planStore(done(THU, [WED])), c = card(store, FRI, "missed:");
    expect(c.title).toBe("Missed run");
    accept(store, FRI, c);
    expect(stackedDays(store.db, FRI, 10)).toEqual([]);
    expect(planFor(store.db, FRI)).toMatchObject({ type: "easy", mi: 6 }); // +1, not +5
  });
  test("a missed long run comes back shorter within three days, or not at all", () => {
    const store = planStore(done(FRI)), c = card(store, SUN, "missed:");
    expect(c.title).toBe("Missed long run");
    accept(store, SUN, c);
    expect(planFor(store.db, SUN)).toMatchObject({ type: "long", mi: 8.5 });
    expect(stackedDays(store.db, SUN, 7)).toEqual([]);
  });
  test("several missed runs bring the next week down; nothing is made up", () => {
    const store = planStore(done(TUE)), before = clone(store.db), c = card(store, SAT, "missed:");
    expect(c).toMatchObject({ id: "missed:" + WED + "," + FRI, title: "Ease back in" });
    accept(store, SAT, c);
    const week = (db: Doc) => Array.from({ length: 7 }, (_, i) => planFor(db, addDays(SAT, i))?.mi || 0);
    week(store.db).forEach((mi, i) => expect(mi).toBeLessThanOrEqual(week(before)[i]));
    const sum = (x: number[]) => x.reduce((a, b) => a + b, 0);
    expect(sum(week(store.db))).toBe(sum(week(before)) - 3); // 15% of 20
  });
  test("running it a day late, or most of it, isn't missing it", () => {
    expect(ids(withActs([...done(TUE), run(THU, 5)]), FRI)).toEqual([]);
    expect(ids(withActs([...done(TUE), run(WED, 4)]), THU)).toEqual([]);
  });
  test("a run he skipped on purpose counts, even without Strava; an unknown one doesn't", () => {
    const store = planStore(null);
    expect(ids(store, THU)).toEqual([]); // Strava isn't connected: can't say he missed it
    store.update((db) => setRun(db, WED, { removed: true, skipped: true }));
    expect(ids(store, THU)).toEqual(["missed:" + WED]);
  });
  test("before Strava has loaded nothing counts as missed", () => {
    const store = planStore([]);
    store.setStrava({ acts: [], fetchedAt: 0, connected: true, athlete: null });
    expect(ids(store, THU)).toEqual([]);
  });
});

describe("field sports and heavy legs", () => {
  test("the spacing rules sit inside 24 to 36 hours", () => {
    for (const h of [SPORT_GAP_H, LEGS_GAP_H]) { expect(h).toBeGreaterThanOrEqual(24); expect(h).toBeLessThanOrEqual(36); }
  });
  test("soccer the evening before a quality run: it moves past the 36 hours", () => {
    const store = withActs([...done(PREV), soccer(TUE, "17:00", 60)]), c = card(store, WED, "sport:");
    expect(c).toMatchObject({ id: "sport:" + TUE, title: "Give your legs a day" });
    expect(c.reason).toContain("You played on Tue, Jan 5");
    expect(c.lines).toEqual(expect.arrayContaining([
      { area: "run", label: "Wed, Jan 6", from: "Cruise intervals 5 mi", to: "No run" }, { area: "run", label: "Thu, Jan 7", from: "No run", to: "Cruise intervals 5 mi" },
    ]));
    accept(store, WED, c);
    expect(stackedDays(store.db, WED, 7)).toEqual([]);
    expect(miles(store.db, MON)).toBe(20);
  });
  test("a late game leaves no safe day that week, so the quality run turns easy", () => {
    const store = withActs([...done(PREV), soccer(TUE, "20:00", 90)]);
    accept(store, WED, card(store, WED, "sport:"));
    expect(planFor(store.db, WED)).toMatchObject({ type: "easy", mi: 4 });
    expect(types(store.db, THU, 3)).toEqual(["-", "easy", "long"]);
  });
  test("soccer the day before heavy legs: a set less of each exercise", () => {
    const store = withActs([...done(SAT), soccer(SUN)]), c = card(store, SUN, "sport:"), monday = addDays(SUN, 1);
    const sets = () => sessionFor(store.db, monday).exercises.map((x) => x.target);
    const before = sets();
    expect(c.reason).toContain("Lower drops a set per exercise");
    accept(store, SUN, c);
    expect(sets()).toEqual(before.map((n) => n - 1));
    expect(sessionFor(store.db, addDays(monday, 7)).exercises.map((x) => x.target)).toEqual(before); // one day only
  });
  test("soccer with nothing hard after it changes nothing", () => {
    expect(ids(withActs([...done(WED), soccer(THU, "17:00", 60)]), THU)).toEqual([]); // the long run is 37 hours away
  });
  test("soccer from the Apple Watch counts the same", async () => {
    const data = new Map([["platform.v2", JSON.stringify(doc({ runProfile: profile(), genPlan: plan() }))], ["platform.cfg", JSON.stringify({ url: "https://api.test", tok: "t" })]]);
    let cloud = JSON.parse(data.get("platform.v2")!);
    const store = createStore({
      storage: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) },
      fetch: (async (url: string, init?: RequestInit) => {
        if (url.endsWith("/health")) return new Response(JSON.stringify({ [TUE]: { workouts: [{ type: "Outdoor Soccer", kcal: 700, min: 90, start: TUE + " 18:00:00 -0500" }] } }));
        if (init?.method === "PUT") cloud = JSON.parse(String(init.body));
        return new Response(JSON.stringify(cloud));
      }) as typeof fetch,
      setTimeout: () => 0, clearTimeout: () => {},
    });
    await store.pullHealth();
    expect(ids(store, WED)).toEqual([]); // silent until the first sync: this copy may be old
    await store.syncNow();
    expect(ids(store, WED)).toEqual(["sport:" + TUE]);
  });
  test("heavy legs logged the evening before a quality run", () => {
    const store = planStore(done(PREV), { lifts: legs(TUE, 6) }), c = card(store, TUE, "legs:");
    expect(legSetsDone(store.db, TUE)).toBe(6);
    expect(c).toMatchObject({ id: "legs:" + TUE + ":" + WED, title: "Keep legs and speed apart" });
    accept(store, TUE, c);
    expect(types(store.db, WED, 4)).toEqual(["-", "tempo", "easy", "long"]);
  });
  test("a couple of leg sets, or Monday legs with two nights between, are fine", () => {
    expect(ids(planStore(done(PREV), { lifts: legs(TUE, 3) }), TUE)).toEqual([]);
    expect(ids(planStore(done(PREV), { lifts: legs(MON, 12) }), TUE)).toEqual([]);
  });
});

describe("how he feels", () => {
  const feeling = (mood: string, tags: string[], today: string, extra = {}) => {
    const store = planStore(done(addDays(today, -1)), extra);
    setFeel(store, today, mood, tags);
    return store;
  };
  test("tired: the quality run turns easy and short, and the next lift drops a set", () => {
    const store = feeling("tired", [], WED), c = card(store, WED, "feel:");
    expect(c).toMatchObject({ id: "feel:" + WED + ":back", title: "Back off a little" });
    expect(c.reason).toContain("You checked in as tired");
    accept(store, WED, c);
    expect(planFor(store.db, WED)).toMatchObject({ type: "easy", mi: 4 });
    expect(sessionFor(store.db, THU).exercises[0].target).toBe(sessionFor(doc(), THU).exercises[0].target - 1);
  });
  test("sore, said to the Coach, sets it off too", () => {
    const store = planStore(done(PREV));
    expect(runAction(store, MON, { tool: "log_feel", input: { mood: "sore" } }).status).toBe("applied");
    expect(store.db.feel[MON]).toMatchObject({ mood: "tired", tags: ["sore legs"] });
    expect(card(store, MON, "feel:").lines.every((x) => x.area === "lift" && x.label.startsWith("Mon, Jan 4"))).toBe(true);
  });
  test("great: a small step, half a mile, and only on lifts that earned it", () => {
    const earned = Array.from({ length: 4 }, (_, i) => ({ lift: "Bench", wt: 195, reps: 6, d: addDays(THU, -9), ts: i + 1 }));
    const store = feeling("great", [], TUE, { lifts: earned }), c = card(store, TUE, "feel:");
    expect(c.id).toBe("feel:" + TUE + ":up");
    expect(c.lines.filter((x) => x.area === "lift").map((x) => x.label)).toEqual(["Tue, Jan 5 · Bench"]);
    accept(store, TUE, c);
    const bench = sessionFor(store.db, TUE).exercises.find((x) => x.name === "Bench")!;
    expect(prefill(store.db, bench, TUE, 0).wt).toBe(200);
  });
  test("great on a run day adds half a mile, inside the weekly cap", () => {
    const store = feeling("great", [], FRI);
    accept(store, FRI, card(store, FRI, "feel:"));
    expect(planFor(store.db, FRI)!.mi).toBe(5.5);
    expect(miles(store.db, MON)).toBeLessThanOrEqual(weekCap(20));
  });
  test("great never adds to a week already at its cap", () => {
    const store = feeling("great", [], FRI, { runPlan: { [SAT]: { type: "long", mi: 12, note: "" } } });
    expect(suggestionsFor(store, FRI).flatMap((c) => c.lines).filter((x) => x.area === "run")).toEqual([]);
  });
  test("good changes nothing", () => { expect(ids(feeling("good", [], WED), WED)).toEqual([]); });
});

describe("Strava effort against the plan", () => {
  const zones = () => { const s = planStore(done(PREV)); return curZones(s.db, s.strava, MON)!; };
  /* the last runs before today, each with this pace and heart rate; one old run sets his max heart rate */
  const effort = (paceSec: number, hr: number) => withActs([
    ...done(PREV).filter((a) => a.date < "2026-12-30").map((a) => ({ ...a, maxHr: 190 })),
    ...plan().filter((p) => p.d >= "2026-12-30" && p.d <= FRI && p.type !== "tempo").map((p) => run(p.d, p.mi, { paceSec, hr, maxHr: 170 })), run("2026-12-30", 5, ON_PACE), run(WED, 5, ON_PACE),
  ]);
  test("easy runs that cost too much: slower paces and a lighter week, never more", () => {
    const store = effort(zones().E[1], 165), before = clone(store.db), c = card(store, SAT, "effort:");
    expect(c).toMatchObject({ id: "effort:" + mondayOf(SAT) + ":back", title: "Ease the paces" });
    const easy = curZones(store.db, store.strava, SAT)!.E[0];
    accept(store, SAT, c);
    expect(curZones(store.db, store.strava, SAT)!.E[0] - easy).toBeCloseTo(10, 0);
    for (let i = 0; i < 7; i++) expect(planFor(store.db, addDays(SAT, i))?.mi || 0).toBeLessThanOrEqual(planFor(before, addDays(SAT, i))?.mi || 0);
    expect(planFor(store.db, SAT)!.mi).toBeLessThan(10);
  });
  test("easy runs that came easy: 5 seconds a mile at most, and half a mile at most", () => {
    const store = effort(zones().E[0], 130), c = card(store, SAT, "effort:");
    expect(c.id).toMatch(/:up$/);
    const before = miles(store.db, addDays(MON, 7)), easy = curZones(store.db, store.strava, SAT)!.E[0];
    accept(store, SAT, c);
    expect(easy - curZones(store.db, store.strava, SAT)!.E[0]).toBeCloseTo(5, 0);
    expect(miles(store.db, addDays(MON, 7)) - before).toBeLessThanOrEqual(0.5);
  });
  test("runs at the right effort say nothing", () => {
    const [fast, slow] = zones().E;
    expect(ids(effort((fast + slow) / 2 + 5, 148), SAT)).toEqual([]);
  });
});

describe("weekly mileage cap", () => {
  const small = (last: string) => plan().filter((p) => p.d <= last).map((p) => run(p.d, p.type === "long" ? 7 : p.type === "easy" ? 3.5 : 4.5)).reverse();
  test("10%, or two miles for a small base", () => {
    expect(WEEK_CAP).toBe(1.1);
    expect(weekCap(40)).toBeCloseTo(44);
    expect(weekCap(10)).toBe(12);
  });
  test("a week planned far above what he has been running comes down to the cap", () => {
    const store = planStore(small(PREV)), c = card(store, MON, "load:");
    expect(c).toMatchObject({ id: "load:" + MON, title: "A big jump in miles" });
    expect(c.reason).toContain("comes to 20 miles. Your biggest recent week was 15");
    accept(store, MON, c);
    expect(miles(store.db, MON)).toBeLessThanOrEqual(weekCap(15));
    expect(planFor(store.db, WED)!.mi).toBe(5); // the workout keeps its structure
  });
  test("a made-up run never pushes the week over the cap", () => {
    const store = planStore(done(TUE), { runPlan: { [FRI]: { type: "easy", mi: 7, note: "" } } }); // 22 without Wednesday... full
    accept(store, THU, card(store, THU, "missed:"));
    expect(miles(store.db, MON) - 5).toBeLessThanOrEqual(weekCap(20)); // Wednesday's 5 were never run
  });
});

describe("moving a run by hand", () => {
  const moved = () => {
    const store = planStore(done(PREV));
    expect(applyChanges(store, MON, [{ op: "run", date: SAT, moveTo: THU }], "Move a run").ok).toBe(true);
    return store;
  };
  test("onto the day after a quality run: the quality run is the one that moves", () => {
    const store = moved(), c = card(store, MON, "stack:");
    expect(c).toMatchObject({ id: "stack:" + WED + ":" + THU, title: "Two hard days in a row" });
    accept(store, MON, c);
    expect(stackedDays(store.db, MON, 7)).toEqual([]);
    expect(planFor(store.db, THU)).toMatchObject({ type: "long", mi: 10 }); // his move stands
    expect(miles(store.db, MON)).toBe(20);
  });
  test("to a day with easy neighbours says nothing", () => {
    const store = planStore(done(PREV));
    applyChanges(store, MON, [{ op: "run", date: SAT, moveTo: SUN }], "Move a run");
    expect(ids(store, MON)).toEqual([]);
  });
});

describe("answering a card", () => {
  const setup = () => withActs([...done(PREV), soccer(TUE)]);
  test("accepted: applied once and gone; undo puts the plan and the card back", () => {
    const store = setup(), before = types(store.db, MON), c = card(store, WED, "sport:");
    const undo = accept(store, WED, c);
    expect(types(store.db, MON)).not.toEqual(before);
    expect(ids(store, WED)).toEqual([]);
    expect(store.db.resolved[c.id].status).toBe("accepted");
    expect(undoChanges(store, undo)).toEqual({ ok: true });
    expect(types(store.db, MON)).toEqual(before);
    expect(ids(store, WED)).toEqual([c.id]);
  });
  test("dismissed: never back for the same trigger, even after a reload or the next day", () => {
    const store = setup(), c = card(store, WED, "sport:");
    dismiss(store, c.id);
    expect(ids(store, WED)).toEqual([]);
    const again = planStore([...store.strava.acts], clone(store.db));
    expect(ids(again, WED)).toEqual([]);
    expect(ids(again, TUE)).toEqual([]);
  });
  test("a new trigger still asks", () => {
    const store = withActs([...done(PREV), soccer(TUE), soccer(SUN)]);
    dismiss(store, "sport:" + TUE);
    expect(ids(store, SUN)).toContain("sport:" + SUN);
  });
  test("a dismissed miss stays dismissed when an older miss leaves the window", () => {
    const store = planStore(done(TUE)), c = card(store, SAT, "missed:");
    dismiss(store, c.id);
    store.setStrava({ ...store.strava, acts: [...store.strava.acts, run(WED, 5)] }); // Wednesday's run turns up late
    expect(ids(store, SAT).filter((x) => x.startsWith("missed:"))).toEqual([]);
  });
  test("two cards never fight over the same day", () => {
    const store = withActs([...done(PREV), soccer(TUE)]);
    setFeel(store, WED, "tired", ["sore legs"]);
    const days = suggestionsFor(store, WED).map((c) => c.changes.flatMap((x) => (x.op === "run" ? [x.date, x.moveTo] : x.op === "lift" ? [x.date + "L"] : [])).filter(Boolean));
    expect(new Set(days.flat()).size).toBe(days.flat().length);
  });
  test("a dismissal on the phone clears the card on the laptop", () => {
    const phone = setup(), base = clone(phone.db), c = card(phone, WED, "sport:");
    dismiss(phone, c.id);
    const laptop = clone(base);
    laptop.weights.push({ d: WED, v: 230 });
    laptop.meta.updated = phone.db.meta.updated + 50;
    for (const merged of [merge(base, laptop, phone.db), merge(base, phone.db, laptop)]) {
      expect(merged.weights).toHaveLength(1);
      expect(ids(planStore([...phone.strava.acts], merged), WED)).toEqual([]);
    }
  });
  test("accepted on one device, dismissed on the other: the change is in the plan, so it reads accepted", () => {
    const a = setup(), base = clone(a.db), c = card(a, WED, "sport:");
    const b = planStore([...a.strava.acts], clone(base));
    accept(a, WED, c);
    dismiss(b, c.id);
    b.db.resolved[c.id].ts += 1000;
    for (const merged of [merge(base, a.db, b.db), merge(base, b.db, a.db)]) {
      expect(merged.resolved[c.id].status).toBe("accepted");
      expect(planFor(merged, WED)?.type).not.toBe("tempo");
    }
  });
});
