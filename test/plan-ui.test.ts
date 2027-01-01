// @vitest-environment happy-dom
// On screen: a 4th lift day added through the Coach, the suggestion card (Accept, Undo, Dismiss), and the
// weekly split editor in Settings.
import { h, render, type ComponentChild } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { offerUndo, store, toastMessage, today, undoable, viewing } from "../src/data/app";
import type { Activity } from "../src/data/types";
import { chatContext, runAction } from "../src/domain/coach";
import { planFor } from "../src/domain/run";
import { splitDay, splitText } from "../src/domain/training";
import { WeekStrip } from "../src/ui/WeekStrip";
import { CoachSheet } from "../src/views/Coach";
import { Run } from "../src/views/Run";
import { SettingsSheet } from "../src/views/sheets";
import { PlanUpdates, UndoBar } from "../src/views/suggestions";
import { PriorityVolume, Train } from "../src/views/Train";
import { Today } from "../src/views/Today";
import { done, FRI, MON, plan, PREV, profile, run, SAT, THU, TUE, WED } from "./plan-helpers";

let el: HTMLElement;
function setup(day: string, acts: Activity[] = done(PREV)) {
  act(() => {
    store.reset();
    today.set(day);
    viewing.set(day);
    undoable.set(null);
    store.setStrava({ acts, fetchedAt: 1, connected: true, athlete: null });
    store.update((db) => { db.runProfile = profile(); db.genPlan = plan(); });
  });
}
beforeEach(() => { el = document.body.appendChild(document.createElement("div")); });
afterEach(() => { act(() => render(null, el)); document.body.innerHTML = ""; });
const show = (view: ComponentChild) => act(() => render(view, el));
const coach = (tool: string, input: any) => { let r: any; act(() => { r = runAction(store, today.get(), { tool, input }); }); return r; };
const all = (sel: string) => [...el.querySelectorAll(sel)].map((x) => x.textContent!.trim());
const button = (text: string) => [...el.querySelectorAll("button")].find((b) => b.textContent!.trim() === text)!;
const click = (text: string) => act(() => button(text).click());
const strip = () => [...el.querySelectorAll(".week-days .day")].map((d) => [...d.querySelectorAll(".day-k, .day-k2")].map((x) => x.textContent));
const planned = (muscle: string) => { const row = [...el.querySelectorAll(".pvol li")].find((x) => x.textContent!.includes(muscle))!; return +row.textContent!.match(/([\d.]+) planned/)![1]; };

const ARMS = { name: "Beach Day", weekday: "Fri", exercises: [{ name: "Lateral Raise", sets: 4, reps: "12-15", weight: 20, muscles: ["lateralDelts"] }, { name: "Biceps Curl", sets: 3, reps: 10, weight: 30, muscles: ["biceps"] }], apply_now: true };

describe.each([["Beach Day"], ["Pump Club"]])("a 4th lift day on Friday through the Coach: %s", (name) => {
  test("Today, the week strip, Train, priority volume and the coach all have it; rename and remove follow", () => {
    setup(FRI, done(THU));
    show(h(PriorityVolume, { day: FRI }));
    const before = [planned("Lateral Delts"), planned("Biceps")];
    expect(coach("add_training_day", { ...ARMS, name }).status).toBe("applied");
    expect([planned("Lateral Delts"), planned("Biceps")]).toEqual([before[0] + 4, before[1] + 3]);

    show(h(Today, {}));
    expect(all(".session b")).toEqual(expect.arrayContaining([name, "Easy 5 mi"]));
    expect(all(".session b")).toHaveLength(2);
    expect(strip()[4]).toHaveLength(2);
    expect(strip()[4][1]).toBe("Easy");
    expect(strip().filter((_, i) => i !== 4)).toEqual([["Lower"], ["Push"], ["Tempo"], ["Pull"], ["Long"], ["Rest"]]);

    show(h(Train, {}));
    expect(all(".kind-name")).toEqual([name]);
    expect(all(".exercise-title b")).toEqual(["Lateral Raise", "Biceps Curl"]);
    expect(el.textContent).toContain("Easy 5 mi · open Run");
    click("change day");
    expect(all(".kind b")).toContain(name);
    expect(chatContext(store, FRI).next7Days[0]).toMatchObject({ lift: name, run: { miles: 5 } });

    coach("rename_training_day", { day: name, name: "Delts Day", apply_now: true });
    expect(all(".kind-name")).toEqual(["Delts Day"]);
    expect(all(".kind b")).not.toContain(name);
    coach("remove_training_day", { day: "Delts Day", apply_now: true });
    expect(all(".kind-name")).toEqual(["Run day"]);
    expect(all(".kind b")).not.toContain("Delts Day");
    expect(planned("Lateral Delts")).toBe(before[0]);
    show(h(WeekStrip, {}));
    expect(strip()[4]).toEqual(["Easy"]);
  });
});

const TO_THU = { changes: [{ weekday: "Wed", run: "none" }, { weekday: "Thu", run: "quality" }], apply_now: true };
describe("a lift and a quality run on one day", () => {
  test("moved on Thursday itself: a missed Wednesday workout is offered for today, not added behind his back", () => {
    setup(THU);
    coach("edit_split", TO_THU);
    show(h(Today, {}));
    expect(all(".session b")).toEqual(["Pull"]);
    expect(all(".suggestion .card-lead")).toEqual(["Missed workout"]);
    click("Accept");
    expect(all(".session b")).toEqual(expect.arrayContaining(["Pull", "Cruise intervals 5 mi"]));
  });
  test("show together everywhere, and the day is done only when both are", () => {
    setup(MON);
    coach("edit_split", TO_THU);
    act(() => { today.set(THU); viewing.set(THU); });
    show(h(Today, {}));
    expect(all(".session b")).toEqual(expect.arrayContaining(["Pull", "Cruise intervals 5 mi"]));
    expect(strip().slice(2, 4)).toEqual([["Rest"], ["Pull", "Tempo"]]);
    const isDone = () => el.querySelectorAll(".week-days .day")[3].hasAttribute("data-done");
    act(() => store.setStrava({ ...store.strava, acts: [run(THU, 5), ...done(PREV)] }));
    expect(isDone()).toBe(false);
    act(() => store.update((db) => { db.log[THU] = { kind: "pull", finished: true, exercises: [] } as any; }));
    expect(isDone()).toBe(true);
    show(h(Run, {}));
    expect(all(".runcard .kind-name")[0]).toContain("Cruise intervals");
  });
});

describe("the suggestion card", () => {
  const soccer = () => setup(WED, [run(TUE, 4, { type: "Soccer", name: "Soccer", start: TUE + "T17:00:00", min: 60 }), ...done(PREV)]);
  const Page = () => h("div", {}, h(Today, {}), h(UndoBar, { inline: false }));
  test("Today: reason, before and after; Accept applies it, Undo takes it back", () => {
    soccer();
    show(h(Page, {}));
    const card = el.querySelector(".suggestion")!;
    expect(card.textContent).toContain("Plan update suggested");
    expect(card.textContent).toContain("You played on Tue, Jan 5");
    expect(all(".changes li")[0]).toContain("Cruise intervals 5 mi");
    expect(el.querySelector(".undobar")).toBeNull();
    expect(planFor(store.db, WED)?.type).toBe("tempo");
    click("Accept");
    expect(planFor(store.db, WED)).toBeNull();
    expect(planFor(store.db, THU)?.type).toBe("tempo");
    expect(el.querySelector(".suggestion")).toBeNull();
    expect(el.querySelector(".undobar")!.textContent).toContain("Saved: Give your legs a day");
    click("Undo");
    expect(planFor(store.db, WED)?.type).toBe("tempo");
    expect(el.querySelector(".undobar")).toBeNull();
    expect(el.querySelector(".suggestion")).not.toBeNull();
  });
  test("Dismiss leaves the plan alone and the card doesn't come back", () => {
    soccer();
    show(h(Page, {}));
    click("Dismiss");
    expect(planFor(store.db, WED)?.type).toBe("tempo");
    show(null);
    show(h(Page, {}));
    expect(el.querySelector(".suggestion")).toBeNull();
    expect(el.querySelector(".undobar")).toBeNull();
  });
  test("a week over the limit that can't be trimmed: a warning on Today and Run with only Dismiss", () => {
    setup(MON);
    act(() => store.update((db) => { db.runPlan = { [WED]: { type: "tempo", mi: 17, note: "" }, [FRI]: { type: "easy", mi: 3, note: "" }, [SAT]: { type: "long", mi: 3, note: "" } }; }));
    expect(chatContext(store, MON).pendingSuggestions).toEqual([expect.objectContaining({ title: "Over your weekly limit", wouldChange: "nothing" })]);
    for (const view of [Today, Run]) {
      show(h(view, {}));
      expect(all(".suggestion .card-lead")).toEqual(["Over your weekly limit"]);
      expect(all(".suggestion button")).toEqual(["Dismiss"]);
    }
    click("Dismiss");
    expect(all(".suggestion")).toEqual([]);
    show(h(Today, {}));
    expect(all(".suggestion")).toEqual([]);
    expect(planFor(store.db, WED)?.mi).toBe(17);
  });
  test("on a phone with full storage, Accept says it isn't saved until the cloud has it", async () => {
    soccer();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", async () => { throw new TypeError("offline"); });
    await act(async () => { await store.connect("https://api.test", "t"); });
    await act(async () => { await store.syncNow(); });
    const saved = vi.spyOn(store, "saved", "get").mockReturnValue(false); // the full storage itself: plan-save.test.ts
    try {
      // the engine waits for a first sync, so this is the Coach's card
      coach("edit_split", { changes: [{ weekday: "Tue", lift: "Pull" }] });
      show(h(Page, {}));
      click("Accept");
      expect(splitDay(store.db, 2).text).toBe("Pull");
      expect(toastMessage.get()!.text).toBe("Changed on this screen only until sync works");
      expect(el.querySelector(".undobar")!.textContent).toContain("Not saved yet: Weekly split");
      expect(el.querySelector(".undobar")!.textContent).not.toContain("Saved:");
      click("Undo");
      expect(toastMessage.get()!.text).toBe("Undone on this screen only. It isn't saved yet.");
    } finally {
      saved.mockRestore();
      await act(async () => { await store.connect("", ""); });
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });
  test("shows on the tabs it is about", () => {
    soccer();
    show(h(Run, {}));
    expect(all(".suggestion .card-lead")).toEqual(["Give your legs a day"]);
    show(h(Train, {}));
    expect(all(".suggestion")).toEqual([]); // a run change only
    coach("edit_program", { day: "Push", changes: [{ action: "set", exercise: "Bench", weight: 205 }], reason: "Bench is moving." });
    expect(all(".suggestion .card-lead")).toEqual(["Push program"]);
    show(h(PlanUpdates, { coach: true }));
    expect(all(".suggestion .card-lead")).toEqual(["Push program"]);
    expect(el.textContent).toContain("Rocky");
  });
  test("the Coach sheet shows its own card, and Undo after a change he asked for right now", () => {
    setup(MON);
    coach("edit_split", { changes: [{ weekday: "Tue", lift: "Pull" }] });
    show(h(CoachSheet, { send: undefined }));
    expect(all(".suggestion .card-lead")).toEqual(["Weekly split"]);
    const r = coach("skip_run", { date: FRI, apply_now: true });
    act(() => offerUndo([r.undo]));
    expect(planFor(store.db, FRI)).toBeNull();
    click("Undo");
    expect(planFor(store.db, FRI)?.mi).toBe(5);
  });
});

describe("the weekly split in Settings", () => {
  const select = (label: string) => el.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  const pick = (label: string, value: string) => act(() => { const s = select(label); s.value = value; s.dispatchEvent(new Event("change", { bubbles: true })); });
  test("shows the stored split, saves both halves of a day, and can be undone", () => {
    setup(MON);
    show(h(SettingsSheet, {}));
    expect([select("Thursday lift").value, select("Thursday run").value, select("Wednesday run").value]).toEqual(["pull", "none", "quality"]);
    expect(button("Save weekly split")).toBeUndefined();
    pick("Wednesday run", "none");
    pick("Thursday run", "quality");
    expect(splitDay(store.db, 4).role).toBe("none"); // not until he saves
    click("Save weekly split");
    expect(splitText(store.db)).toBe("Mon Lower, Tue Push, Wed Rest, Thu Pull + Tempo run, Fri Easy run, Sat Long run, Sun Rest");
    expect(planFor(store.db, THU)?.type).toBe("tempo");
    click("Undo");
    expect(splitDay(store.db, 4).text).toBe("Pull");
    expect(select("Thursday run").value).toBe("none");
  });
  test("says why a split can't be saved, and lists lift days he made", () => {
    setup(MON);
    coach("add_training_day", { ...ARMS, name: "Pump Club", weekday: undefined });
    show(h(SettingsSheet, {}));
    expect([...select("Friday lift").options].map((o) => o.textContent)).toContain("Pump Club");
    pick("Sunday run", "long");
    click("Save weekly split");
    expect(el.querySelector(".form-error")!.textContent).toContain("one long run");
    expect(splitDay(store.db, 0).text).toBe("Rest");
    click("Cancel");
    expect(select("Sunday run").value).toBe("none");
  });
});
