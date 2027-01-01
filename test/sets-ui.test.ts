// @vitest-environment happy-dom
// The controls on a logged set, on screen: the X and its Undo toast, and tapping weight or reps to edit in place,
// on the exercise card and in the Strength log.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { store, toastMessage, today, TOAST_ACTION_MS, viewing } from "../src/data/app";
import { logSet, setsOn } from "../src/domain/training";
import { Toast } from "../src/ui/kit";
import { Train } from "../src/views/Train";

const TUE = "2026-12-29", NAME = "Incline DB Press";
let el: HTMLElement;
let start = Date.parse(TUE + "T18:00:00");
function log(sets: [number, number][], name = NAME) {
  act(() => { for (const [wt, reps] of sets) { vi.advanceTimersByTime(60_000); logSet(store, TUE, name, wt, reps); } });
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime((start += 3_600_000)); // always later than the last test's taps, or the double-tap guards swallow these
  el = document.body.appendChild(document.createElement("div"));
  act(() => { store.reset(); today.set(TUE); viewing.set(TUE); toastMessage.set(null); });
  act(() => render(h("div", {}, h(Train, {}), h(Toast, {})), el));
});
afterEach(() => { act(() => render(null, el)); document.body.innerHTML = ""; vi.useRealTimers(); vi.unstubAllGlobals(); });

const cardOf = (name = NAME) => [...el.querySelectorAll<HTMLElement>(".exercise")].find((x) => x.querySelector(".exercise-title b")!.textContent === name);
const rows = () => [...cardOf()!.querySelectorAll<HTMLElement>('.set[data-state="done"]')];
const shown = () => rows().map((r) => [...r.querySelectorAll("input")].map((i) => +i.value));
const saved = () => setsOn(store.db, NAME, TUE).map((x) => [x.wt, x.reps]);
const label = (text: string, root: HTMLElement = el) => root.querySelector<HTMLElement>(`[aria-label="${text}"]`)!;
const field = (text: string, root?: HTMLElement) => label(text, root) as HTMLInputElement;
/* a later tap, so it isn't taken for the second half of a double tap */
const tap = (b: HTMLElement) => act(() => { vi.advanceTimersByTime(1000); b.click(); });
const inRow = (row: HTMLElement, text: string) => [...row.querySelectorAll("button")].find((b) => b.textContent === text)!;
const type = (i: HTMLInputElement, v: string) => act(() => { i.value = v; i.dispatchEvent(new Event("input", { bubbles: true })); });
const focus = (i: HTMLElement) => act(() => i.focus());
const key = (i: HTMLElement, k: string) => act(() => { i.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })); });
const toastText = () => el.querySelector(".toast span")!.textContent;
const undo = () => el.querySelector<HTMLButtonElement>(".toast button");
const volume = () => [...el.querySelectorAll(".pvol li")].find((x) => x.textContent!.includes("Upper Chest"))!.querySelector("b")!.textContent;
const cue = () => cardOf()!.querySelector(".cue b")?.textContent;
const strength = () => [...el.querySelectorAll<HTMLElement>("tbody tr")];

describe("the X on a logged set", () => {
  test("every logged set has one, and sets still to do have none", () => {
    log([[70, 8], [75, 8]]);
    expect([...cardOf()!.querySelectorAll(".set-x")].map((b) => b.getAttribute("aria-label"))).toEqual(["Delete set 1, " + NAME, "Delete set 2, " + NAME]);
    expect(cardOf()!.querySelectorAll(".set")).toHaveLength(3);
  });
  test("deletes that set without asking; Undo on the toast puts it back", () => {
    const ask = vi.fn();
    vi.stubGlobal("confirm", ask);
    log([[70, 8], [75, 8], [80, 6]]);
    tap(label("Delete set 2, " + NAME));
    expect(ask).not.toHaveBeenCalled();
    expect(shown()).toEqual([[70, 8], [80, 6]]);
    expect(toastText()).toBe("Set deleted");
    tap(undo()!);
    expect(shown()).toEqual([[70, 8], [75, 8], [80, 6]]);
    expect(store.db.meta.deleted).toEqual({});
    expect(toastText()).toBe("Set restored");
    expect(undo()).toBeNull();
  });
  test("a double tap deletes one set, not the one that moves up under the finger", () => {
    log([[70, 8], [75, 8], [80, 6]]);
    tap(label("Delete set 1, " + NAME));
    act(() => { vi.advanceTimersByTime(150); label("Delete set 1, " + NAME).click(); });
    expect(saved()).toEqual([[75, 8], [80, 6]]);
  });
  test("the last set takes the exercise card away; Undo brings both back", () => {
    log([[70, 8]]);
    tap(label("Delete set 1, " + NAME));
    expect(cardOf()).toBeUndefined();
    expect(cardOf("Bench")).toBeTruthy();
    tap(undo()!);
    expect(shown()).toEqual([[70, 8]]);
  });
  test("the Undo toast goes away by itself", () => {
    log([[70, 8], [75, 8]]);
    tap(label("Delete set 1, " + NAME));
    act(() => { vi.advanceTimersByTime(TOAST_ACTION_MS - 100); });
    expect(undo()).not.toBeNull();
    act(() => { vi.advanceTimersByTime(200); });
    expect(undo()).toBeNull();
  });
});

describe("tap to edit", () => {
  test("weight, saved with Enter", () => {
    log([[70, 8], [75, 8]]);
    const wt = field("Set 1 weight");
    focus(wt);
    type(wt, "72.5");
    expect(saved()[0]).toEqual([70, 8]); // not before it is saved
    key(wt, "Enter");
    expect(saved()).toEqual([[72.5, 8], [75, 8]]);
    expect(rows()[0].hasAttribute("data-editing")).toBe(false);
  });
  test("reps, saved by leaving the row; moving between its two fields doesn't save yet", () => {
    log([[70, 8]]);
    focus(field("Set 1 weight"));
    type(field("Set 1 weight"), "75");
    focus(field("Set 1 reps"));
    expect(saved()).toEqual([[70, 8]]);
    type(field("Set 1 reps"), "10");
    act(() => field("Set 1 reps").blur());
    expect(saved()).toEqual([[75, 10]]);
    expect(toastText()).toBe("Set updated");
  });
  test("Save and Cancel by touch, where the field blurs before the button's click", () => {
    log([[70, 8]]);
    const press = (text: string) => act(() => {
      const b = inRow(rows()[0], text);
      b.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      (document.activeElement as HTMLElement).blur();
      b.click();
    });
    focus(field("Set 1 reps"));
    type(field("Set 1 reps"), "9");
    press("save");
    expect(saved()).toEqual([[70, 9]]);
    focus(field("Set 1 reps"));
    type(field("Set 1 reps"), "3");
    press("cancel");
    expect(saved()).toEqual([[70, 9]]);
    expect(field("Set 1 reps").value).toBe("9");
  });
  test("Escape cancels and shows the old value", () => {
    log([[70, 8]]);
    const wt = field("Set 1 weight");
    focus(wt);
    type(wt, "500");
    key(wt, "Escape");
    expect(saved()).toEqual([[70, 8]]);
    expect(field("Set 1 weight").value).toBe("70");
  });
  test("a value that can't be a set is refused: Enter keeps the row open, leaving it goes back", () => {
    log([[70, 8]]);
    const reps = field("Set 1 reps");
    focus(reps);
    type(reps, "0");
    key(reps, "Enter");
    expect(toastText()).toContain("Not saved");
    expect(rows()[0].hasAttribute("data-editing")).toBe(true);
    act(() => reps.blur());
    expect(saved()).toEqual([[70, 8]]);
    expect(field("Set 1 reps").value).toBe("8");
  });
  test("only looking writes nothing", () => {
    log([[70, 8]]);
    const before = JSON.stringify(store.db);
    focus(field("Set 1 weight"));
    act(() => field("Set 1 weight").blur());
    expect(JSON.stringify(store.db)).toBe(before);
  });
  test("leaving the tab mid-edit saves (iOS doesn't blur the field first)", () => {
    log([[70, 8]]);
    focus(field("Set 1 weight"));
    type(field("Set 1 weight"), "80");
    act(() => render(null, el));
    expect(saved()).toEqual([[80, 8]]);
  });
});

describe("the screen follows at once", () => {
  test("cue, best, count and the Priority Volume card after an edit, a delete and Undo", () => {
    log([[70, 8], [70, 8], [70, 8]]);
    expect([cue(), volume()]).toEqual(["Ready to progress: +2.5 lb", "3"]);
    focus(field("Set 1 weight"));
    type(field("Set 1 weight"), "90");
    key(field("Set 1 weight"), "Enter");
    expect(cue()).toBe("Build reps toward top of range");
    expect(cardOf()!.querySelector(".exercise-title small")!.textContent).toContain("best 90");
    tap(label("Delete set 1, " + NAME));
    expect(cardOf()!.querySelector(".exercise-title small")!.textContent).toContain("best 70");
    expect([cue(), volume(), cardOf()!.querySelector(".count")!.textContent]).toEqual(["Keep going — 2 of 3 sets logged", "2", "2/3"]);
    tap(undo()!);
    expect([volume(), cardOf()!.querySelector(".count")!.textContent]).toEqual(["3", "3/3"]);
  });
});

describe("the Strength log has the same controls", () => {
  const pr = () => strength().filter((r) => r.querySelector(".pr")).map((r) => field(NAME + " weight", r).value);
  test("delete with Undo, and the PR tag moves with the sets", () => {
    log([[70, 8], [90, 5]]);
    expect(pr()).toEqual(["90"]);
    tap(label(`Delete set, ${NAME} 90 × 5`));
    expect(strength()).toHaveLength(1);
    expect(saved()).toEqual([[70, 8]]);
    expect(rows()).toHaveLength(1);
    tap(undo()!);
    expect(pr()).toEqual(["90"]);
  });
  test("edit in place, also a set with no id", () => {
    act(() => store.update((db) => { db.lifts.push({ lift: "Deadlift", wt: 405, reps: 3, d: TUE, ts: store.stamp() }); }));
    const row = strength()[0], wt = field("Deadlift weight", row);
    focus(wt);
    type(wt, "415");
    key(wt, "Enter");
    expect(store.db.lifts.map((x) => [x.lift, x.wt, x.reps])).toEqual([["Deadlift", 415, 3]]);
    focus(field("Deadlift reps"));
    type(field("Deadlift reps"), "4");
    tap(inRow(strength()[0], "save"));
    expect(store.db.lifts.map((x) => [x.lift, x.wt, x.reps])).toEqual([["Deadlift", 415, 4]]);
  });
});

describe("touch targets", () => {
  const css = readFileSync(resolve(__dirname, "..", "src/styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rule = (selector: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((m) => m[1].split(",").map((s) => s.trim()).includes(selector))![2];
  const px = (selector: string, prop: string) => +(rule(selector).match(new RegExp(`(?:^|[;\\s])${prop}:\\s*([\\d.]+)px`))?.[1] ?? 0);
  test("the X is 44 by 44, the fields 44 tall at 16px (no iOS zoom), Undo 44 tall and tappable", () => {
    log([[70, 8]]);
    expect([...label("Delete set 1, " + NAME).classList]).toEqual(expect.arrayContaining(["iconbtn", "sm"]));
    expect([px(".iconbtn.sm", "width"), px(".iconbtn.sm", "height")]).toEqual([44, 44]);
    expect(rule(".set-x")).not.toMatch(/width|height|padding/);
    expect(px(".set-input", "min-height")).toBeGreaterThanOrEqual(44);
    expect(px(".set-input", "font-size")).toBeGreaterThanOrEqual(16);
    expect(px(".toast button", "min-height")).toBeGreaterThanOrEqual(44);
    expect(rule(".toast[data-action]")).toMatch(/pointer-events:\s*auto/);
  });
});
