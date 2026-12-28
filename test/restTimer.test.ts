// PR 2: the rest timer survives tab switches, reloads and Safari being closed mid-rest.
import { describe, expect, test } from "vitest";
import { createRestTimer, REST_DONE_MS, REST_KEY, type RestEnv } from "../src/data/restTimer";

/* a page with a clock we drive and storage that outlives it */
function page(storage = new Map<string, string>(), start = 1_000_000) {
  let now = start, next = 1;
  const timers = new Map<number, { fn: () => void; at: number; every?: number }>();
  let done = 0;
  const env: RestEnv = {
    storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => void storage.set(k, v), removeItem: (k) => void storage.delete(k) },
    now: () => now,
    setInterval: (fn, ms) => { const id = next++; timers.set(id, { fn, at: now + ms, every: ms }); return id; },
    clearInterval: (id) => void timers.delete(id),
    setTimeout: (fn, ms) => { const id = next++; timers.set(id, { fn, at: now + ms }); return id; },
    clearTimeout: (id) => void timers.delete(id),
    onDone: () => void done++,
  };
  const timer = createRestTimer(env);
  /* moves the clock forward, firing timers in order */
  function advance(ms: number) {
    const end = now + ms;
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      const [id, t] = due;
      now = t.at;
      if (t.every) t.at += t.every; else timers.delete(id);
      t.fn();
    }
    now = end;
  }
  return { timer, storage, advance, timers, get done() { return done; }, setNow: (t: number) => { now = t; } };
}

describe("rest timer", () => {
  test("counts down from the wall clock and stores its end time", () => {
    const p = page();
    p.timer.start(90);
    expect(p.timer.state.get()).toEqual({ left: 90, total: 90 });
    expect(JSON.parse(p.storage.get(REST_KEY)!)).toEqual({ endAt: 1_000_000 + 90_000, total: 90 });
    p.advance(30_000);
    expect(p.timer.state.get()).toEqual({ left: 60, total: 90 });
  });

  test("a reload mid-rest resumes with the seconds actually left", () => {
    const storage = new Map<string, string>();
    const before = page(storage);
    before.timer.start(90);
    before.advance(25_000);
    // Safari closed; reopened 20 s later on a fresh page
    const after = page(storage, 1_000_000 + 45_000);
    expect(after.timer.resume()).toBe(true);
    expect(after.timer.state.get()).toEqual({ left: 45, total: 90 });
    after.advance(45_000);
    expect(after.timer.state.get()).toEqual({ left: 0, total: 90 });
    expect(after.done).toBe(1);
  });

  test("a rest that ended while the page was closed is cleared, not shown", () => {
    const storage = new Map<string, string>();
    page(storage).timer.start(60);
    const later = page(storage, 1_000_000 + 61_000);
    expect(later.timer.resume()).toBe(false);
    expect(later.timer.state.get()).toBeNull();
    expect(storage.has(REST_KEY)).toBe(false);
    expect(later.done).toBe(0); // no beep for a rest that finished in the background
  });

  test("nothing stored, or junk stored, resumes nothing and cleans up", () => {
    expect(page().timer.resume()).toBe(false);
    for (const junk of ["not json", "{}", '{"endAt":"x","total":90}', '{"endAt":2000000,"total":0}']) {
      const storage = new Map([[REST_KEY, junk]]);
      const p = page(storage);
      expect(p.timer.resume()).toBe(false);
      expect(storage.has(REST_KEY)).toBe(false);
    }
  });

  test("finishing beeps once, shows Go, then clears itself and its storage", () => {
    const p = page();
    p.timer.start(10);
    p.advance(10_000);
    expect(p.timer.state.get()?.left).toBe(0);
    expect(p.done).toBe(1);
    expect(p.storage.has(REST_KEY)).toBe(false);
    p.advance(REST_DONE_MS);
    expect(p.timer.state.get()).toBeNull();
    expect(p.timers.size).toBe(0);
    p.advance(60_000);
    expect(p.done).toBe(1);
  });

  test("Skip clears the timer and its storage at once", () => {
    const p = page();
    p.timer.start(90);
    p.timer.stop();
    expect(p.timer.state.get()).toBeNull();
    expect(p.storage.has(REST_KEY)).toBe(false);
    expect(p.timers.size).toBe(0);
    expect(page(p.storage).timer.resume()).toBe(false);
  });

  test("+15 / −15 move the stored end time too, so a reload keeps the adjustment", () => {
    const storage = new Map<string, string>();
    const p = page(storage);
    p.timer.start(60);
    p.timer.adjust(15);
    expect(p.timer.state.get()).toEqual({ left: 75, total: 75 });
    p.timer.adjust(-15);
    p.timer.adjust(-15);
    expect(p.timer.state.get()).toEqual({ left: 45, total: 75 });
    p.timer.adjust(-600);
    expect(p.timer.state.get()?.left).toBe(5); // never below five seconds
    const again = page(storage, 1_000_000 + 2_000);
    again.timer.resume();
    expect(again.timer.state.get()).toEqual({ left: 3, total: 75 });
  });

  test("+15 after Go starts a fresh rest", () => {
    const p = page();
    p.timer.start(5);
    p.advance(5_000);
    p.timer.adjust(15);
    expect(p.timer.state.get()).toEqual({ left: 15, total: 15 });
    p.advance(REST_DONE_MS); // the old Go timeout must not clear the new rest
    expect(p.timer.state.get()?.left).toBe(15 - REST_DONE_MS / 1000);
  });

  test("starting a new rest replaces the old one without leaking timers", () => {
    const p = page();
    p.timer.start(90);
    p.timer.start(120);
    expect(p.timers.size).toBe(1);
    expect(p.timer.state.get()).toEqual({ left: 120, total: 120 });
  });

  test("tick() catches up straight away after the phone was locked", () => {
    const p = page();
    p.timer.start(90);
    p.setNow(1_000_000 + 80_000); // the interval was frozen while locked
    p.timer.tick();
    expect(p.timer.state.get()?.left).toBe(10);
  });

  test("a full or unavailable storage doesn't break the timer", () => {
    const p = page();
    const broken = createRestTimer({
      ...(p as any), storage: { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); }, removeItem: () => { throw new Error("denied"); } },
      now: () => 0, setInterval: () => 1, clearInterval: () => {}, setTimeout: () => 2, clearTimeout: () => {},
    });
    expect(() => broken.start(30)).not.toThrow();
    expect(broken.state.get()).toEqual({ left: 30, total: 30 });
    expect(() => broken.stop()).not.toThrow();
    expect(broken.resume()).toBe(false);
  });
});
