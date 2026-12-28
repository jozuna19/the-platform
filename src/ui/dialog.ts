/* Modal behaviour for sheets: a stack of open dialogs where only the top one is live. It traps Tab inside
 * the top dialog, closes it on Escape, makes everything behind it inert, and on close hands focus back to
 * whatever opened it (or, if that is gone, to the dialog underneath). Sheets can also be swiped down. */

const FOCUSABLE = [
  "a[href]", "area[href]", "button:not([disabled])", 'input:not([disabled]):not([type="hidden"])', "select:not([disabled])",
  "textarea:not([disabled])", "iframe", "summary", '[contenteditable="true"]', '[tabindex]:not([tabindex="-1"])',
].join(",");

export function focusables(root: Element): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.closest("[hidden], [inert], [aria-hidden='true']"));
}

interface Entry { el: HTMLElement; close: () => void; opener: HTMLElement | null; inerted: HTMLElement[] }
const stack: Entry[] = [];
let lastActivated: HTMLElement | null = null;

export const dialogCount = () => stack.length;
const top = () => stack[stack.length - 1];

/* iOS Safari doesn't focus a tapped button, so remember the last control that was tapped as the opener */
function onActivate(e: Event) {
  const el = (e.target as Element | null)?.closest?.("button, a[href], [role='button'], input, select, textarea");
  if (el && !el.closest("[role='dialog']")) lastActivated = el as HTMLElement;
}
if (typeof document !== "undefined") document.addEventListener("pointerdown", onActivate, true);

function onKey(e: KeyboardEvent) {
  const t = top();
  if (!t) return;
  if (e.key === "Escape" || e.key === "Esc") {
    e.preventDefault();
    e.stopPropagation();
    t.close();
    return;
  }
  if (e.key !== "Tab") return;
  const items = focusables(t.el);
  const active = document.activeElement as HTMLElement | null;
  if (!items.length) { e.preventDefault(); t.el.focus(); return; }
  const first = items[0], last = items[items.length - 1];
  const inside = !!active && t.el.contains(active);
  if (e.shiftKey && (!inside || active === first || active === t.el)) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (!inside || active === last || active === t.el)) { e.preventDefault(); first.focus(); }
}

/* focus that escapes the top dialog (a click behind it, a screen reader jump) is pulled back in */
function onFocusIn(e: FocusEvent) {
  const t = top();
  const target = e.target as Node | null;
  if (t && target && !t.el.contains(target) && target !== document) t.el.focus();
}

/* everything outside `el` (siblings of it and of each ancestor) becomes inert; returns what was changed */
function inertOutside(el: HTMLElement): HTMLElement[] {
  const changed: HTMLElement[] = [];
  for (let node: HTMLElement | null = el; node && node !== document.body && node.parentElement; node = node.parentElement) {
    for (const sib of Array.from(node.parentElement.children) as HTMLElement[]) {
      if (sib === node || sib.hasAttribute("inert") || sib.tagName === "SCRIPT") continue;
      sib.setAttribute("inert", "");
      sib.setAttribute("aria-hidden", "true");
      changed.push(sib);
    }
  }
  return changed;
}
function restoreInert(list: HTMLElement[]) {
  list.forEach((el) => { el.removeAttribute("inert"); el.removeAttribute("aria-hidden"); });
}

const usable = (el: HTMLElement | null): el is HTMLElement => !!el && el.isConnected && !el.closest("[inert]") && el !== document.body;

/* opens `el` as the top modal; call the returned function when it closes or unmounts */
export function openDialog(el: HTMLElement, close: () => void, opener?: HTMLElement | null): () => void {
  const active = document.activeElement as HTMLElement | null;
  const entry: Entry = {
    el, close,
    opener: opener ?? (active && active !== document.body && !el.contains(active) ? active : lastActivated),
    inerted: inertOutside(el),
  };
  if (!stack.length) {
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("focusin", onFocusIn, true);
  }
  stack.push(entry);
  const auto = el.querySelector<HTMLElement>("[autofocus]");
  (auto || el).focus({ preventScroll: true });

  let released = false;
  return () => {
    if (released) return;
    released = true;
    const i = stack.indexOf(entry);
    const wasTop = i === stack.length - 1;
    if (i >= 0) stack.splice(i, 1);
    restoreInert(entry.inerted);
    /* whichever dialog is now on top keeps everything behind it inert (also when one under it closed first) */
    const below = top();
    if (below) below.inerted.push(...inertOutside(below.el));
    if (!stack.length) {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("focusin", onFocusIn, true);
    }
    if (!wasTop) return;
    if (usable(entry.opener)) entry.opener.focus({ preventScroll: true });
    else if (below) below.el.focus({ preventScroll: true });
  };
}

/* ---------- swipe down to close ---------- */
export const SWIPE_START_PX = 8;
export function swipeCloses(dy: number, ms: number): boolean {
  return dy > 110 || (dy > 48 && dy / Math.max(ms, 1) > 0.5);
}

/* drags on `handle` move `sheet` down; far or fast enough closes it */
export function attachSwipe(handle: HTMLElement, sheet: HTMLElement, onClose: () => void, now: () => number = () => performance.now()): () => void {
  let start: { id: number; y: number; t: number } | null = null;
  let dragging = false;

  const reset = () => {
    sheet.style.transition = "transform 0.22s cubic-bezier(0.2, 0.8, 0.2, 1)";
    sheet.style.transform = "";
    start = null;
    dragging = false;
  };
  const down = (e: PointerEvent) => {
    if (e.button > 0 || start) return;
    start = { id: e.pointerId, y: e.clientY, t: now() };
  };
  const move = (e: PointerEvent) => {
    if (!start || e.pointerId !== start.id) return;
    const dy = e.clientY - start.y;
    if (!dragging) {
      if (dy < SWIPE_START_PX) return;
      dragging = true;
      sheet.style.transition = "none";
      try { handle.setPointerCapture(e.pointerId); } catch { /* not supported */ }
    }
    e.preventDefault();
    sheet.style.transform = `translateY(${Math.max(0, dy)}px)`;
  };
  const up = (e: PointerEvent) => {
    if (!start || e.pointerId !== start.id) return;
    const dy = e.clientY - start.y, ms = now() - start.t, was = dragging;
    reset();
    if (!was) return;
    /* a drag is not a tap on whatever the finger was lifted over */
    const swallow = (c: Event) => { c.stopPropagation(); c.preventDefault(); };
    handle.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => handle.removeEventListener("click", swallow, { capture: true }), 60);
    if (swipeCloses(dy, ms)) onClose();
  };
  const cancel = () => { if (start) reset(); };

  handle.addEventListener("pointerdown", down);
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", up);
  handle.addEventListener("pointercancel", cancel);
  return () => {
    handle.removeEventListener("pointerdown", down);
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", up);
    handle.removeEventListener("pointercancel", cancel);
  };
}
