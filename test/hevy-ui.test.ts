// @vitest-environment happy-dom
// On screen: warm-up and RPE controls, supersets, the strength graphs, the streak card and calendar, and the Strava
// setting with its re-authorize prompt.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { boot, finishedWorkout, pullStrava, sheet, store, toastMessage, today, viewing } from "../src/data/app";
import { HOLD_MS, postingOn } from "../src/domain/stravaPost";
import { toggleSuperset } from "../src/domain/supersets";
import { logSet, setsOn } from "../src/domain/training";
import { Toast } from "../src/ui/kit";
import { SettingsSheet, StreakSheet, SupersetSheet } from "../src/views/sheets";
import { Today } from "../src/views/Today";
import { Train } from "../src/views/Train";

const TUE = "2026-12-29", NAME = "Incline DB Press";
let el: HTMLElement;
let start = Date.parse(TUE + "T18:00:00-05:00");
const show = (...views: [any, object?][]) => act(() => render(h("div", {}, ...views.map(([v, p]) => h(v, p || {})), h(Toast, {})), el));
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime((start += 60_000 * 10));
  el = document.body.appendChild(document.createElement("div"));
  act(() => { store.reset(); store.setStrava({ acts: [], fetchedAt: 0, connected: null, athlete: null }); today.set(TUE); viewing.set(TUE); toastMessage.set(null); sheet.set(null); });
});
afterEach(() => { act(() => render(null, el)); document.body.innerHTML = ""; vi.useRealTimers(); vi.unstubAllGlobals(); });

const $ = (sel: string, root: ParentNode = el) => root.querySelector<HTMLElement>(sel)!;
const all = (sel: string, root: ParentNode = el) => [...root.querySelectorAll<HTMLElement>(sel)];
const label = (text: string, root: ParentNode = el) => $(`[aria-label="${text}"]`, root);
const button = (text: string, root: ParentNode = el) => all("button", root).find((b) => b.textContent!.trim() === text)!;
const tap = (b: HTMLElement) => act(() => { vi.advanceTimersByTime(1000); b.click(); });
const choose = (s: HTMLElement, v: string) => act(() => { (s as HTMLSelectElement).value = v; s.dispatchEvent(new Event("change", { bubbles: true })); });
const type = (i: HTMLElement, v: string) => act(() => { (i as HTMLInputElement).value = v; i.dispatchEvent(new Event("input", { bubbles: true })); });
const cardOf = (name = NAME) => all(".exercise").find((x) => $(".exercise-title b", x).textContent === name)!;
const rows = () => all('.set[data-state="done"]', cardOf()).map((r) => r.querySelector(".set-n")!.textContent);
const log = (wt: number, reps: number, marks = {}, d = TUE, name = NAME) => act(() => { vi.advanceTimersByTime(60_000); logSet(store, d, name, wt, reps, Date.now(), marks); });
const saved = () => setsOn(store.db, NAME, TUE).map((x) => [x.wt, x.reps, !!x.warm, x.rpe ?? null]);

describe("warm-up and RPE", () => {
  beforeEach(() => show([Train]));
  test("log a warm-up, then a working set with RPE; the controls start clean each time", () => {
    tap(label("Next set is a warm-up", cardOf()));
    expect(label("Next set is a warm-up", cardOf()).getAttribute("aria-pressed")).toBe("true");
    tap(button("LOG WARM-UP", cardOf()));
    expect([rows(), $(".count", cardOf()).textContent]).toEqual([["W1"], "0/3"]);
    expect(label("Next set is a warm-up", cardOf()).getAttribute("aria-pressed")).toBe("false");
    choose(label("Next set RPE", cardOf()), "8.5");
    tap(button("LOG SET", cardOf()));
    expect(saved().map((x) => x.slice(2))).toEqual([[true, null], [false, 8.5]]);
    expect([rows(), $(".count", cardOf()).textContent, $(".set-rpe", cardOf()).textContent]).toEqual([["W1", "1"], "1/3", "RPE8.5"]);
    expect((label("Next set RPE", cardOf()) as HTMLSelectElement).value).toBe("");
  });
  test("edit both on a logged row; the X and tap-to-edit still work", () => {
    log(70, 8); log(75, 8);
    act(() => label("Set 1 weight").focus());
    const row = all(".set[data-editing]")[0];
    tap(label("Set 1 is a warm-up", row));
    expect(saved()[0]).toEqual([70, 8, true, null]); // each mark is saved as it is tapped, and the row stays open
    choose(label("Warm-up 1 RPE", row), "6");
    expect(saved()[0]).toEqual([70, 8, true, 6]);
    type(label("Warm-up 1 weight", row), "45");
    tap(button("save", row));
    expect(saved()).toEqual([[45, 8, true, 6], [75, 8, false, null]]);
    expect([rows(), $(".count", cardOf()).textContent]).toEqual([["W1", "1"], "1/3"]);
    tap(label("Delete warm-up 1, " + NAME));
    expect(saved()).toEqual([[75, 8, false, null]]);
    tap(button("Undo"));
    expect(saved()).toEqual([[45, 8, true, 6], [75, 8, false, null]]);
  });
  /* a tap as iOS does it: the field loses focus during the press, and the button never gets it */
  const press = (b: HTMLElement) => act(() => {
    vi.advanceTimersByTime(1000);
    b.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    (document.activeElement as HTMLElement).blur();
    b.click();
  });
  test("iPhone: a mark is saved by the tap itself, with what was typed before it", () => {
    log(70, 8); log(75, 8);
    act(() => label("Set 1 weight").focus());
    type(label("Set 1 weight"), "45");
    press(label("Set 1 is a warm-up"));
    expect(saved()).toEqual([[45, 8, true, null], [75, 8, false, null]]);
    expect([rows(), $(".count", cardOf()).textContent]).toEqual([["W1", "1"], "1/3"]);
    press(label("Warm-up 1 is a warm-up")); // and off again
    expect([saved()[0], $(".count", cardOf()).textContent]).toEqual([[45, 8, false, null], "2/3"]);
    press(button("cancel")); // nothing is left to cancel
    expect(saved()).toEqual([[45, 8, false, null], [75, 8, false, null]]);
    expect($("[data-editing]")).toBeNull();
  });
  test("a mark tapped next to a value that can't be a set: the mark is saved, the value isn't", () => {
    log(70, 8);
    act(() => label("Set 1 reps").focus());
    type(label("Set 1 reps"), "0");
    press(label("Set 1 is a warm-up"));
    expect([saved(), (label("Warm-up 1 reps") as HTMLInputElement).value]).toEqual([[[70, 8, true, null]], "0"]);
  });
  test("a set without an id: marked and unmarked by touch, the card's count follows", () => {
    act(() => store.update((db) => {
      db.lifts.push({ lift: NAME, wt: 70, reps: 8, d: TUE, ts: 1 });
      db.log[TUE] = { kind: "push", exercises: [{ name: NAME, scheme: "3 × 8", target: 3, done: 1 }] };
    }));
    act(() => label("Set 1 weight").focus());
    press(label("Set 1 is a warm-up"));
    expect([rows(), $(".count", cardOf()).textContent]).toEqual([["W1"], "0/3"]);
    act(() => label("Warm-up 1 weight").focus());
    press(label("Warm-up 1 is a warm-up"));
    expect([rows(), $(".count", cardOf()).textContent, saved()]).toEqual([["1"], "1/3", [[70, 8, false, null]]]);
  });
  test("undo set removes a warm-up from the Strength log, and only says so when a set went", () => {
    type(label("Lift name"), NAME); type(label("Weight"), "40"); type(label("Reps"), "10");
    tap(label("This set is a warm-up"));
    tap(label("Save lift"));
    expect(rows()).toEqual(["W1"]);
    tap(button("undo set", cardOf()));
    expect([saved(), $(".toast").textContent, button("undo set", cardOf())]).toEqual([[], "Set removed", undefined]);
    act(() => store.update((db) => { db.log[TUE] = { kind: "push", exercises: [{ name: NAME, scheme: "3 × 8", target: 3, done: 1 }] }; }));
    tap(button("undo set", cardOf()));
    expect([$(".toast").textContent, $(".count", cardOf()).textContent]).toEqual(["Last set unchecked", "0/3"]);
  });
  test("Strength log: shown on the row, editable there, no PR for a warm-up; its form takes them too", () => {
    log(70, 8, { rpe: 9 }); log(100, 1, { warm: true });
    const body = () => all("table tbody").map((b) => b.textContent);
    expect(body()[0]).toContain("Warm-up");
    expect(body()[0]).not.toContain("PR");
    expect(body()[1]).toContain("PR");
    expect(body()[1]).toContain("RPE 9");
    act(() => label(NAME + " weight", all("table tbody")[0]).focus());
    tap(label(NAME + " is a warm-up", all("table tbody")[0]));
    tap(button("save", all("table tbody")[0]));
    expect(saved()).toEqual([[70, 8, false, 9], [100, 1, false, null]]);
    type(label("Lift name"), "Deadlift"); type(label("Weight"), "405"); type(label("Reps"), "3");
    choose(label("This set RPE"), "8");
    tap(label("Save lift"));
    expect(store.db.lifts.at(-1)).toMatchObject({ lift: "Deadlift", wt: 405, reps: 3, rpe: 8 });
  });
});

describe("supersets", () => {
  test("group from the sheet; Train frames the cards together and can ungroup", () => {
    show([Train]);
    tap(label("Superset " + NAME));
    expect(sheet.get()).toEqual({ id: "superset", props: { day: TUE, name: NAME } });
    const other = all(".exercise-title b").map((b) => b.textContent!).find((n) => n !== NAME)!;
    show([Train], [SupersetSheet, { day: TUE, name: NAME }]);
    tap(all('[role="dialog"] .chip').find((c) => c.textContent === other)!);
    const group = $(".superset");
    expect(all(".exercise-title b", group).map((b) => b.textContent).sort()).toEqual([NAME, other].sort());
    expect([$("header .eyebrow", group).textContent, all(".exercise .tag", group).map((t) => t.textContent)]).toEqual(["Superset A", ["A1", "A2"]]);
    tap(button("ungroup"));
    expect($(".superset")).toBeNull();
  });
  test("sets log on a grouped card as on any other", () => {
    act(() => toggleSuperset(store, TUE, NAME, "Bench"));
    show([Train]);
    tap(button("LOG SET", cardOf()));
    expect([rows(), saved().length]).toEqual([["1"], 1]);
  });
});

describe("strength graphs", () => {
  test("none until something is logged, and none for warm-ups alone", () => {
    log(70, 8, { warm: true });
    show([Train]);
    expect($(".trend-chart")).toBeNull();
  });
  test("both graphs for the exercise, a point a day, and a touch reads out that day", () => {
    log(70, 8, {}, "2026-12-15"); log(80, 8, {}, "2026-12-22"); log(90, 5, {}, TUE);
    show([Train]);
    const [e, best] = all(".trend-chart");
    expect([e.querySelectorAll("circle").length, best.querySelectorAll("circle").length]).toEqual([3, 3]);
    expect([$("figcaption", e).textContent, $("figcaption", best).textContent]).toEqual(["Estimated 1RM105 lb · Dec 29", "Best set90 lb × 5 · Dec 29"]);
    expect($("svg", best).getAttribute("aria-label")).toContain("highest 90 lb × 5 on Dec 29, 3 days logged");
    const svg = $("svg", best);
    svg.getBoundingClientRect = () => ({ left: 0, width: 320 }) as DOMRect;
    act(() => { svg.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 40 })); });
    expect($("figcaption", best).textContent).toBe("Best set70 lb × 8 · Dec 15");
  });
  test("another exercise can be picked", () => {
    log(70, 8); log(0, 11, {}, "2026-12-27", "Pull-up");
    act(() => store.update((db) => { db.lifts.push({ lift: "Pull-up", wt: 0, reps: 11, d: "2026-12-27", ts: 1 }); }));
    show([Train]);
    choose(label("Exercise to graph"), "Pull-up");
    expect(all(".trend-chart figcaption").map((x) => x.textContent)).toEqual(["Best set11 reps · Dec 27"]);
  });
});

describe("streaks", () => {
  const streak = (name: string) => $(`[data-streak="${name}"]`).textContent;
  beforeEach(() => act(() => store.update((db) => {
    for (const d of ["2026-12-27", "2026-12-28", TUE]) db.lifts.push({ lift: "Bench", wt: 185, reps: 5, d, ts: 1 });
    db.lifts.push({ lift: "Bench", wt: 95, reps: 5, d: "2026-12-26", ts: 1, warm: true });
    db.runs.push({ mi: 3, t: "30", d: "2026-12-20" }, { mi: 3, t: "30", d: "2026-12-21" }, { mi: 3, t: "30", d: TUE });
  })));
  test("current and best on Today, with the calendar a tap away", () => {
    show([Today]);
    expect([streak("lift"), streak("run"), streak("either")]).toEqual(["3Liftbest 3", "1Runbest 2", "3Eitherbest 3"]);
    tap(label("Streak calendar"));
    expect(sheet.get()!.id).toBe("streaks");
  });
  test("the calendar marks lifts and runs, goes back a month, and opens a day", () => {
    show([StreakSheet]);
    const day = (n: number) => all(".streakcal button")[n - 1];
    expect(day(29).getAttribute("aria-label")).toMatch(/, lifted, ran$/);
    expect(day(28).getAttribute("aria-label")).toMatch(/, lifted$/);
    expect(day(20).getAttribute("aria-label")).toMatch(/, ran$/);
    expect(day(26).getAttribute("aria-label")).not.toMatch(/lifted/);
    expect([all(".lift", day(29)).length, all(".run", day(29)).length, all("b", day(26)).length]).toEqual([1, 1, 0]);
    tap(label("Previous month"));
    expect([$("h4").textContent, all(".streakcal button").length]).toEqual(["November 2026", 30]);
    tap(day(5));
    expect(viewing.get()).toBe("2026-11-05");
  });
});

describe("posting to Strava", () => {
  const asked: { url: string; body: any }[] = [];
  const box = () => $('input[type="checkbox"]') as HTMLInputElement;
  const flip = () => act(() => { box().checked = !box().checked; box().dispatchEvent(new Event("change", { bubbles: true })); });
  let answers: Record<string, unknown> = {}; // by path; anything else fails
  beforeEach(async () => {
    asked.length = 0;
    answers = {};
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      asked.push({ url, body: init.body ? JSON.parse(init.body as string) : null });
      if (url.endsWith("/state")) return new Response(init.method === "PUT" ? "{}" : JSON.stringify(store.db));
      const known = Object.keys(answers).find((k) => url.includes(k));
      if (known) return new Response(JSON.stringify(answers[known]));
      return new Response("{}", { status: 500 });
    });
    window.fetch = globalThis.fetch;
    await act(async () => { await store.connect("https://api.test", "t"); });
  });
  afterEach(async () => { await act(async () => { await store.connect("", ""); }); });
  const strava = (canPost: boolean) => act(() => store.setStrava({ acts: [], fetchedAt: 1, connected: true, athlete: null, canPost }));

  test("off by default, and no prompt while it is off", () => {
    strava(false);
    show([SettingsSheet]);
    expect([box().checked, postingOn(store.db)]).toEqual([false, false]);
    expect(button("Re-authorize Strava")).toBeUndefined();
  });
  test("without the permission the switch stays off, however often it is tapped, and he is asked for it", async () => {
    strava(false);
    show([SettingsSheet]);
    for (let i = 0; i < 2; i++) {
      flip();
      expect([box().checked, postingOn(store.db)]).toEqual([false, false]);
    }
    expect($('[role="alert"]').textContent).toContain("so this stays off");
    await act(async () => { button("Re-authorize Strava").click(); await vi.advanceTimersByTimeAsync(10); });
    expect(asked.find((x) => x.url.endsWith("/strava/connect"))!.body).toEqual({ write: true });
    strava(true); // the permission alone doesn't turn it on
    expect([button("Re-authorize Strava"), box().checked, postingOn(store.db)]).toEqual([undefined, false, false]);
    flip();
    expect([box().checked, postingOn(store.db)]).toEqual([true, true]);
    flip();
    expect(postingOn(store.db)).toBe(false);
  });
  test("the permission is found gone on a pull: the switch goes off and he is asked", async () => {
    strava(true);
    show([SettingsSheet]);
    flip();
    answers["/strava/activities"] = { connected: true, acts: [], fetchedAt: 2, canPost: false };
    await act(async () => { await pullStrava(); });
    expect([box().checked, postingOn(store.db), $(".toast").textContent]).toEqual([false, false, "Strava posting is off. It needs permissionRe-authorize"]);
  });
  test("back from Strava after asking for the permission: granted, he still turns it on himself; refused, he is asked again", async () => {
    show([SettingsSheet]);
    for (const canPost of [true, false]) {
      answers["/strava/activities"] = { connected: true, acts: [], fetchedAt: 2, canPost };
      localStorage.setItem("platform.stravaWrite", "1");
      history.replaceState({}, "", "?strava=connected");
      await act(async () => { boot(); await vi.advanceTimersByTimeAsync(100); });
      expect(postingOn(store.db)).toBe(false);
      expect($(".toast").textContent).toBe(canPost ? "Strava can post nowTurn on" : "Strava can't post yetRe-authorize");
      if (canPost) { tap(button("Turn on")); expect([postingOn(store.db), box().checked]).toEqual([true, true]); flip(); }
    }
  });
  const finish = (ms: number) => act(async () => { button("Finish workout").click(); await vi.advanceTimersByTimeAsync(ms); });
  const posts = () => asked.filter((x) => x.url.endsWith("/strava/post")).map((x) => x.body.key);
  test("with both, Finish posts in the background after the wait; a failure shows nothing and keeps the workout", async () => {
    strava(true);
    show([Train], [SettingsSheet]);
    flip();
    tap(button("LOG SET", cardOf()));
    await finish(2000);
    expect([posts(), $(".toast").textContent]).toEqual([[], "Workout logged"]);
    await act(async () => { await vi.advanceTimersByTimeAsync(HOLD_MS); });
    expect(posts()).toEqual(["lift:" + TUE]);
    expect([$(".toast").textContent, store.status, store.db.log[TUE].finished]).toEqual(["", "ok", true]);
  });
  test("reopened during the wait: nothing is posted", async () => {
    strava(true);
    show([Train], [SettingsSheet]);
    flip();
    tap(button("LOG SET", cardOf()));
    await finish(60_000);
    await act(async () => { button("Workout finished · reopen").click(); await vi.advanceTimersByTimeAsync(HOLD_MS * 2); });
    expect(posts()).toEqual([]);
  });
  test("the summary card: the finished workout's numbers without its warm-ups, and where the post stands", async () => {
    strava(true);
    show([Train], [SettingsSheet]);
    flip();
    log(40, 10, { warm: true }); log(70, 8); log(70, 7);
    expect($(".summary")).toBeNull();
    await finish(2000);
    const stats = () => all(".summary .stat").map((x) => x.textContent);
    expect([stats(), $(".summary .tag").textContent]).toEqual([["1exercise", "2sets", "1,050lb total"], "Posts in about 10 min"]);
    expect($(".summary .kv").textContent).toBe(NAME + ": 70 lb × 8, 7");
    act(() => store.setStrava({ ...store.strava, acts: [{ id: 1, name: "Push workout", type: "WeightTraining", date: TUE, mi: 0, min: 20, paceSec: null as never, elevFt: 0 }] }));
    expect([stats()[1], $(".summary .tag").textContent]).toEqual(["2sets", "On Strava"]);
  });
  test("with the setting off, Finish sends nothing to Strava", async () => {
    strava(true);
    await act(async () => { finishedWorkout(); await vi.advanceTimersByTimeAsync(2000); });
    expect(asked.some((x) => x.url.includes("/strava/"))).toBe(false);
  });
});
