// @vitest-environment happy-dom
// QA on release 63, on screen: Add a run asks before it replaces one, the logger refuses a set that can't be one, changed
// food words drop the old result, and the plan steps show his mileage now.
import { h, render, type ComponentChild } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { store, toastMessage, today, viewing } from "../src/data/app";
import { addDays } from "../src/domain/dates";
import { allPlan, planFor, rebuildRunPlan } from "../src/domain/run";
import { AiFoodSheet } from "../src/views/foodSheets";
import { Onboarding } from "../src/views/Onboarding";
import { PlanSheet } from "../src/views/sheets";
import { Train } from "../src/views/Train";
import { FRI, MON, plan, profile, run, SUN, TUE } from "./plan-helpers";

let el: HTMLElement;
beforeEach(() => {
  el = document.body.appendChild(document.createElement("div"));
  act(() => { store.reset(); today.set(MON); viewing.set(MON); toastMessage.set(null); store.setStrava({ acts: [], fetchedAt: 0, connected: null, athlete: null }); });
});
afterEach(() => { act(() => render(null, el)); document.body.innerHTML = ""; vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const show = (view: ComponentChild) => act(() => render(view, el));
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent!.trim().startsWith(text))!;
const click = (text: string) => act(() => button(text).click());
const field = (label: string) => document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
const type = (i: HTMLInputElement, v: string) => act(() => { i.value = v; i.dispatchEvent(new Event("input", { bubbles: true })); });
const submit = (form: HTMLFormElement) => act(() => { form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
const message = () => JSON.stringify(toastMessage.get());

describe("Add a run", () => {
  function add(date: string, mi = "3") {
    act(() => store.update((db) => { db.runProfile = profile(); db.genPlan = plan(); }));
    show(h(PlanSheet, { d: undefined }));
    type(document.querySelector<HTMLInputElement>('input[type="date"]')!, date);
    type(document.querySelector<HTMLInputElement>('input[type="number"]')!, mi);
    submit(document.querySelector("form")!);
  }
  test("never on race day", () => {
    const ask = vi.fn(() => true);
    vi.stubGlobal("confirm", ask);
    add("2027-03-07");
    expect(planFor(store.db, "2027-03-07")).toMatchObject({ type: "race", mi: 26.2 });
    expect(message()).toContain("is race day. Pick another day.");
    expect(ask).not.toHaveBeenCalled();
  });
  test("asks before it replaces a planned run", () => {
    const ask = vi.fn(() => false);
    vi.stubGlobal("confirm", ask);
    add(FRI);
    expect(ask).toHaveBeenCalledWith(expect.stringContaining("already has Easy 5 mi. Replace it?"));
    expect(planFor(store.db, FRI)!.mi).toBe(5);
    ask.mockReturnValue(true);
    submit(document.querySelector("form")!);
    expect(planFor(store.db, FRI)!.mi).toBe(3);
  });
  test("an open day just takes it", () => {
    const ask = vi.fn();
    vi.stubGlobal("confirm", ask);
    add(SUN);
    expect(ask).not.toHaveBeenCalled();
    expect(planFor(store.db, SUN)).toMatchObject({ type: "easy", mi: 3 });
  });
});

describe("a set that can't be one", () => {
  const LIMITS = "Not saved. Weight is 0 to 2000 lb, reps 1 to 1000";
  test("LOG SET says why and logs nothing", () => {
    act(() => { today.set(TUE); viewing.set(TUE); });
    show(h(Train, {}));
    const cards = [...document.querySelectorAll<HTMLElement>(".exercise")], reps = cards[0].querySelectorAll<HTMLInputElement>(".logger input")[1];
    const tap = () => act(() => cards[0].querySelector<HTMLButtonElement>(".log-set")!.click());
    const clock = vi.spyOn(Date, "now");
    let now = Date.parse("2027-03-01T12:00:00Z");
    for (const bad of ["0", "2.5"]) {
      clock.mockReturnValue((now += 60_000));
      type(reps, bad);
      tap();
      expect(store.db.lifts, bad).toEqual([]);
      expect(message(), bad).toContain(LIMITS);
    }
    clock.mockReturnValue((now += 60_000));
    type(reps, "6");
    tap();
    expect(store.db.lifts.map((x) => x.reps)).toEqual([6]);
  });
  test("the Strength log's form keeps what he typed", () => {
    show(h(Train, {}));
    const form = field("Lift name").closest("form")!;
    type(field("Lift name"), "Curl");
    type(form.querySelector('[aria-label="Weight"]')!, "30");
    type(form.querySelector('[aria-label="Reps"]')!, "2.5");
    submit(form);
    expect(store.db.lifts).toEqual([]);
    expect(message()).toContain(LIMITS);
    expect(field("Lift name").value).toBe("Curl");
    type(form.querySelector('[aria-label="Reps"]')!, "10");
    submit(form);
    expect(store.db.lifts.map((x) => [x.lift, x.wt, x.reps])).toEqual([["Curl", 30, 10]]);
  });
});

describe("Talk or type what you ate", () => {
  const egg = { items: [{ name: "Egg", qty: 1, unit: "", cal: 70, protein: 6, carbs: 0, fat: 5 }] };
  function open() {
    const answers: ((x: unknown) => void)[] = [];
    vi.spyOn(store, "connected").mockReturnValue(true);
    const api = vi.spyOn(store, "api").mockImplementation((() => new Promise((r) => answers.push(r))) as never);
    show(h(AiFoodSheet, { day: MON }));
    const answer = (x: unknown = egg) => act(async () => { answers.shift()!(x); await Promise.resolve(); });
    return { api, answer };
  }
  test("words changed after the result: it can't be added any more", async () => {
    const { answer } = open();
    type(field("What you ate"), "1 egg");
    click("Parse it");
    await answer();
    expect(button("Add all 1 to log")).toBeTruthy();
    type(field("What you ate"), "2 eggs");
    expect(button("Add all")).toBeUndefined();
    expect(button("Parse it").disabled).toBe(false);
  });
  test("words changed while it was looking: that answer is dropped, and the next one counts", async () => {
    const { api, answer } = open();
    type(field("What you ate"), "1 egg");
    click("Parse it");
    type(field("What you ate"), "2 eggs");
    await answer();
    expect(button("Add all")).toBeUndefined();
    click("Parse it");
    expect(api).toHaveBeenLastCalledWith("/ai/parse", { text: "2 eggs" });
    await answer({ items: [{ ...egg.items[0], qty: 2, cal: 140 }] });
    click("Add all 1 to log");
    expect(store.db.food[MON].map((x) => x.cal)).toEqual([140]);
  });
  test("unchanged words keep their result", async () => {
    const { answer } = open();
    type(field("What you ate"), "1 egg");
    click("Parse it");
    await answer();
    type(field("What you ate"), "1 egg ");
    expect(button("Add all 1 to log")).toBeTruthy();
  });
});

describe("Rebuild my plan", () => {
  const LATER = "2027-01-25", ref = { m: 5000, sec: 1800, label: "5K in 30:00", dist: "5K", manual: true, date: "2026-09-10" };
  function steps(acts = [] as ReturnType<typeof run>[]) {
    act(() => {
      store.update((db) => { db.runProfile = profile({ ref }); });
      rebuildRunPlan(store, "2026-12-28");
      store.setStrava({ acts, fetchedAt: acts.length ? 1 : 0, connected: acts.length ? true : null, athlete: null });
      today.set(LATER);
    });
    show(h(Onboarding, {}));
  }
  const longs = () => allPlan(store.db).filter((p) => p.d >= LATER && p.type === "long").map((p) => p.mi);
  const through = (n: number) => { for (let i = 0; i < n; i++) click("Next"); };
  test("every default accepted: the build goes on, and the old 5K keeps its day", () => {
    steps();
    through(4);
    expect(document.body.textContent).toContain("From the last weeks of your plan.");
    expect(document.body.textContent).not.toContain("Strava. Adjust");
    through(1);
    click("Rebuild my plan");
    expect(longs()).toEqual([16, 18, 20, 16, 12]);
    expect(store.db.runProfile!.ref).toEqual(ref);
  });
  test("with Strava the step shows those miles, past 14 too", () => {
    steps([1, 2, 3, 4].flatMap((w) => [run(addDays(LATER, -7 * w + 2), 9), run(addDays(LATER, -7 * w + 5), 16)]));
    through(4);
    expect(document.body.textContent).toContain("Pulled from your last weeks on Strava.");
    const shown = () => [...document.querySelectorAll<HTMLInputElement>(".stepper input")].map((x) => +x.value);
    expect(shown()).toEqual([25, 16]);
    act(() => document.querySelectorAll<HTMLButtonElement>(".stepper")[1].querySelectorAll("button")[1].click());
    expect(shown()).toEqual([25, 16.5]);
    through(1);
    click("Rebuild my plan");
    expect(store.db.runProfile).toMatchObject({ weeklyMi: 25, longMi: 16.5 });
    expect(longs()[0]).toBe(16.5); // the number he set himself
  });
});
