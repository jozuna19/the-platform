// @vitest-environment happy-dom
// PR 2: sheets are real modal dialogs: focus trap, Escape, inert background, focus restore, nesting, swipe down.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { attachSwipe, dialogCount, focusables, openDialog, swipeCloses } from "../src/ui/dialog";

function page() {
  document.body.innerHTML = `
    <div id="app">
      <header><button id="opener">Open</button><button id="other">Other</button></header>
      <main><input id="field"></main>
      <div id="layer"></div>
    </div>`;
  return document.getElementById("layer")!;
}
function dialog(host: HTMLElement, id: string, inner = `<button class="a">A</button><input class="b"><button class="c">C</button>`) {
  const scrim = document.createElement("div");
  scrim.className = "scrim";
  scrim.innerHTML = `<div class="sheet" role="dialog" aria-modal="true" tabindex="-1" id="${id}">${inner}</div>`;
  host.appendChild(scrim);
  return scrim.firstElementChild as HTMLElement;
}
const key = (k: string, shift = false) => {
  const e = new KeyboardEvent("keydown", { key: k, shiftKey: shift, bubbles: true, cancelable: true });
  (document.activeElement || document.body).dispatchEvent(e);
  return e;
};
const active = () => document.activeElement as HTMLElement;

let releases: (() => void)[] = [];
beforeEach(() => { releases = []; });
afterEach(() => { releases.reverse().forEach((r) => r()); document.body.innerHTML = ""; });
const open = (el: HTMLElement, close: () => void = () => {}, opener?: HTMLElement | null) => { const r = openDialog(el, close, opener); releases.push(r); return r; };

describe("modal dialogs", () => {
  test("focus moves into the dialog and Tab / Shift+Tab stay inside it", () => {
    const layer = page();
    document.getElementById("opener")!.focus();
    const d = dialog(layer, "one");
    open(d);
    expect(active()).toBe(d);
    const [a, , c] = focusables(d);
    key("Tab");
    expect(active()).toBe(a);
    c.focus();
    expect(key("Tab").defaultPrevented).toBe(true);
    expect(active()).toBe(a);
    expect(key("Tab", true).defaultPrevented).toBe(true);
    expect(active()).toBe(c);
  });

  test("a dialog with nothing focusable keeps focus on itself", () => {
    const layer = page();
    const d = dialog(layer, "empty", "<p>Just text</p>");
    open(d);
    expect(key("Tab").defaultPrevented).toBe(true);
    expect(active()).toBe(d);
  });

  test("Escape closes it, and focus goes back to the button that opened it", () => {
    const layer = page();
    const opener = document.getElementById("opener")!;
    opener.focus();
    const d = dialog(layer, "one");
    let release: () => void = () => {};
    const close = vi.fn(() => { d.parentElement!.remove(); release(); });
    release = open(d, close);
    key("Escape");
    expect(close).toHaveBeenCalledTimes(1);
    expect(active()).toBe(opener);
    expect(dialogCount()).toBe(0);
  });

  test("a tapped opener is remembered even when the browser didn't focus it (iOS Safari)", () => {
    const layer = page();
    const opener = document.getElementById("opener")!;
    opener.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    (document.activeElement as HTMLElement)?.blur?.();
    const d = dialog(layer, "one");
    const release = open(d);
    release();
    expect(active()).toBe(opener);
  });

  test("everything behind the dialog is inert and hidden from assistive tech, and restored on close", () => {
    const layer = page();
    const header = document.querySelector("header")!, main = document.querySelector("main")!;
    main.setAttribute("inert", ""); // already inert for some other reason: must stay that way
    const d = dialog(layer, "one");
    const release = open(d);
    expect(header.hasAttribute("inert")).toBe(true);
    expect(header.getAttribute("aria-hidden")).toBe("true");
    expect(d.closest("[inert]")).toBeNull();
    release();
    expect(header.hasAttribute("inert")).toBe(false);
    expect(header.hasAttribute("aria-hidden")).toBe(false);
    expect(main.hasAttribute("inert")).toBe(true);
  });

  test("focus that escapes to the page is pulled back into the dialog", () => {
    const layer = page();
    const d = dialog(layer, "one");
    open(d);
    document.getElementById("other")!.focus();
    expect(d.contains(active())).toBe(true);
  });

  test("nested dialogs: only the top one reacts, and closing it returns to the one underneath", () => {
    const layer = page();
    document.getElementById("opener")!.focus();
    const first = dialog(layer, "first");
    const closeFirst = vi.fn();
    open(first, closeFirst);
    const inner = first.querySelector<HTMLElement>(".c")!;
    inner.focus();
    const second = dialog(layer, "second");
    const closeSecond = vi.fn();
    const releaseSecond = open(second, closeSecond);
    expect(first.parentElement!.hasAttribute("inert")).toBe(true);
    key("Escape");
    expect(closeSecond).toHaveBeenCalledTimes(1);
    expect(closeFirst).not.toHaveBeenCalled();
    second.parentElement!.remove();
    releaseSecond();
    expect(first.parentElement!.hasAttribute("inert")).toBe(false);
    expect(active()).toBe(inner);
    key("Escape");
    expect(closeFirst).toHaveBeenCalledTimes(1);
  });

  test("if the opener is gone, focus falls back to the dialog underneath", () => {
    const layer = page();
    const first = dialog(layer, "first");
    open(first);
    const temp = first.querySelector<HTMLElement>(".a")!;
    temp.focus();
    const second = dialog(layer, "second");
    const release = open(second);
    temp.remove();
    release();
    expect(active()).toBe(first);
  });

  test("the lower dialog closing first keeps the page behind the top one inert", () => {
    const layer = page();
    const header = document.querySelector("header")!;
    const first = dialog(layer, "first"), releaseFirst = open(first);
    const second = dialog(layer, "second");
    open(second);
    releaseFirst();
    expect(header.hasAttribute("inert")).toBe(true);
    expect(dialogCount()).toBe(1);
  });

  test("closing twice is harmless and the key listeners go away with the last dialog", () => {
    const layer = page();
    const d = dialog(layer, "one");
    const close = vi.fn();
    const release = open(d, close);
    release();
    release();
    expect(dialogCount()).toBe(0);
    key("Escape");
    expect(close).not.toHaveBeenCalled();
  });
});

describe("swipe down to close", () => {
  test("the decision: far enough, or a quick flick", () => {
    expect(swipeCloses(120, 600)).toBe(true);
    expect(swipeCloses(60, 80)).toBe(true);
    expect(swipeCloses(60, 400)).toBe(false);
    expect(swipeCloses(20, 10)).toBe(false);
    expect(swipeCloses(-200, 100)).toBe(false);
  });

  function setup() {
    document.body.innerHTML = `<div class="sheet"><header class="sheet-head"><button id="x">Close</button></header></div>`;
    const sheet = document.querySelector<HTMLElement>(".sheet")!, head = document.querySelector<HTMLElement>(".sheet-head")!;
    let t = 0;
    const onClose = vi.fn();
    const detach = attachSwipe(head, sheet, onClose, () => t);
    const ptr = (type: string, y: number) => head.dispatchEvent(new PointerEvent(type, { pointerId: 1, clientY: y, button: 0, bubbles: true, cancelable: true }));
    return { sheet, head, onClose, detach, ptr, at: (ms: number) => { t = ms; } };
  }

  test("dragging the header moves the sheet and a long drag closes it", () => {
    const s = setup();
    s.ptr("pointerdown", 100);
    s.at(50); s.ptr("pointermove", 160);
    expect(s.sheet.style.transform).toBe("translateY(60px)");
    s.at(600); s.ptr("pointermove", 240);
    s.ptr("pointerup", 240);
    expect(s.onClose).toHaveBeenCalledTimes(1);
  });

  test("a short slow drag springs back", () => {
    const s = setup();
    s.ptr("pointerdown", 100);
    s.at(400); s.ptr("pointermove", 140);
    s.ptr("pointerup", 140);
    expect(s.onClose).not.toHaveBeenCalled();
    expect(s.sheet.style.transform).toBe("");
  });

  test("a tap on a header button is still a tap, and dragging up doesn't move the sheet", () => {
    const s = setup();
    const click = vi.fn();
    document.getElementById("x")!.addEventListener("click", click);
    s.ptr("pointerdown", 100);
    s.ptr("pointermove", 103);
    s.ptr("pointerup", 103);
    document.getElementById("x")!.click();
    expect(click).toHaveBeenCalledTimes(1);
    expect(s.sheet.style.transform).toBe("");
    s.ptr("pointerdown", 100);
    s.ptr("pointermove", 20);
    expect(s.sheet.style.transform).toBe("");
    s.ptr("pointercancel", 20);
  });

  test("detaching removes the listeners", () => {
    const s = setup();
    s.detach();
    s.ptr("pointerdown", 100);
    s.ptr("pointermove", 400);
    s.ptr("pointerup", 400);
    expect(s.onClose).not.toHaveBeenCalled();
    expect(s.sheet.style.transform).toBe("");
  });
});

describe("Sheet component", () => {
  test("is a labelled modal dialog that closes on Escape and gives focus back", async () => {
    const { Sheet } = await import("../src/ui/kit");
    document.body.innerHTML = `<div id="app"><button id="opener">Open</button><div id="root"></div></div>`;
    const opener = document.getElementById("opener")!;
    opener.focus();
    const root = document.getElementById("root")!;
    const onClose = vi.fn(() => act(() => render(null, root)));
    await act(() => render(h(Sheet, { title: "Settings", sub: "Cloud sync", onClose, children: h("button", { id: "inside" }, "Inside") }), root));
    const d = document.querySelector<HTMLElement>("[role=dialog]")!;
    expect(d.getAttribute("aria-modal")).toBe("true");
    expect(document.getElementById(d.getAttribute("aria-labelledby")!)!.textContent).toBe("Settings");
    expect(document.getElementById(d.getAttribute("aria-describedby")!)!.textContent).toBe("Cloud sync");
    expect(d.querySelector(".sheet-grab")).toBeTruthy();
    expect(document.documentElement.classList.contains("locked")).toBe(true);
    expect(active()).toBe(d);
    key("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(document.documentElement.classList.contains("locked")).toBe(false);
    expect(active()).toBe(opener);
  });
});
