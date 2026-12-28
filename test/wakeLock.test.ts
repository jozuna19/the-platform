// PR 2: Screen Wake Lock during workouts, guarded for browsers without it.
import { describe, expect, test, vi } from "vitest";
import { createWakeLock, wantWakeLock, WORKOUT_IDLE_MS, type WakeDocument } from "../src/ui/wakeLock";

function sentinel() {
  const s = { released: false, listeners: [] as (() => void)[], release: vi.fn(async () => { if (s.released) return; s.released = true; s.listeners.forEach((fn) => fn()); }), addEventListener: (_: "release", fn: () => void) => s.listeners.push(fn) };
  return s;
}
function env(opts: { refuse?: boolean } = {}) {
  const issued: ReturnType<typeof sentinel>[] = [];
  const request = vi.fn(async () => { if (opts.refuse) throw new DOMException("denied", "NotAllowedError"); const s = sentinel(); issued.push(s); return s; });
  const listeners = new Set<() => void>();
  const doc: WakeDocument & { visibilityState: string } = {
    visibilityState: "visible",
    addEventListener: (_t, fn) => void listeners.add(fn),
    removeEventListener: (_t, fn) => void listeners.delete(fn),
  };
  const setVisible = (v: boolean) => { doc.visibilityState = v ? "visible" : "hidden"; listeners.forEach((fn) => fn()); };
  return { nav: { wakeLock: { request } }, doc, request, issued, listeners, setVisible };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("wake lock helper", () => {
  test("browsers without the API are a quiet no-op", async () => {
    const lock = createWakeLock({}, env().doc);
    expect(lock.supported).toBe(false);
    await expect(lock.set(true)).resolves.toBeUndefined();
    expect(lock.held).toBe(false);
    await expect(createWakeLock(undefined, undefined).set(true)).resolves.toBeUndefined();
  });

  test("holds the screen on, and releases it when done", async () => {
    const e = env();
    const lock = createWakeLock(e.nav, e.doc);
    expect(lock.supported).toBe(true);
    await lock.set(true);
    expect(e.request).toHaveBeenCalledWith("screen");
    expect(lock.held).toBe(true);
    await lock.set(false);
    expect(e.issued[0].release).toHaveBeenCalled();
    expect(lock.held).toBe(false);
    expect(e.listeners.size).toBe(0);
  });

  test("asking twice doesn't stack requests", async () => {
    const e = env();
    const lock = createWakeLock(e.nav, e.doc);
    await Promise.all([lock.set(true), lock.set(true)]);
    await lock.set(true);
    expect(e.request).toHaveBeenCalledTimes(1);
  });

  test("is taken again when the page comes back after the system dropped it", async () => {
    const e = env();
    const lock = createWakeLock(e.nav, e.doc);
    await lock.set(true);
    // hidden: the browser releases the lock itself
    e.setVisible(false);
    await e.issued[0].release();
    expect(lock.held).toBe(false);
    expect(e.request).toHaveBeenCalledTimes(1);
    e.setVisible(true);
    await flush();
    expect(e.request).toHaveBeenCalledTimes(2);
    expect(lock.held).toBe(true);
  });

  test("not re-taken after the workout ended", async () => {
    const e = env();
    const lock = createWakeLock(e.nav, e.doc);
    await lock.set(true);
    await lock.set(false);
    e.setVisible(false);
    e.setVisible(true);
    await flush();
    expect(e.request).toHaveBeenCalledTimes(1);
  });

  test("doesn't ask while the page is hidden; asks once it is visible", async () => {
    const e = env();
    e.doc.visibilityState = "hidden";
    const lock = createWakeLock(e.nav, e.doc);
    await lock.set(true);
    expect(e.request).not.toHaveBeenCalled();
    e.setVisible(true);
    await flush();
    expect(lock.held).toBe(true);
  });

  test("a refused request (low power mode) is swallowed", async () => {
    const e = env({ refuse: true });
    const lock = createWakeLock(e.nav, e.doc);
    await expect(lock.set(true)).resolves.toBeUndefined();
    expect(lock.held).toBe(false);
  });

  test("turning it off while the request is in flight releases the late lock", async () => {
    const e = env();
    let resolve!: (s: ReturnType<typeof sentinel>) => void;
    e.request.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    const lock = createWakeLock(e.nav, e.doc);
    const pending = lock.set(true);
    await lock.set(false);
    const late = sentinel();
    resolve(late);
    await pending;
    expect(late.release).toHaveBeenCalled();
    expect(lock.held).toBe(false);
  });
});

describe("when to keep the screen on", () => {
  const base = { resting: false, onTrain: true, viewingToday: true, finished: false, lastSetAt: 1_000, now: 1_000 + 60_000 };
  test("always while a rest counts down", () => {
    expect(wantWakeLock({ ...base, resting: true, onTrain: false, lastSetAt: 0 })).toBe(true);
  });
  test("on Train with today's session in progress", () => {
    expect(wantWakeLock(base)).toBe(true);
  });
  test("not once the workout is finished, idle, elsewhere, or not started", () => {
    expect(wantWakeLock({ ...base, finished: true })).toBe(false);
    expect(wantWakeLock({ ...base, now: base.lastSetAt + WORKOUT_IDLE_MS })).toBe(false);
    expect(wantWakeLock({ ...base, onTrain: false })).toBe(false);
    expect(wantWakeLock({ ...base, viewingToday: false })).toBe(false);
    expect(wantWakeLock({ ...base, lastSetAt: 0 })).toBe(false);
  });
});
