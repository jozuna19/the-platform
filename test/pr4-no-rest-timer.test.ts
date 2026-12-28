// @vitest-environment happy-dom
// PR 4 follow-up: the rest timer is gone. Logging a set starts nothing, no timer UI or CSS is left, and
// old synced docs / backups that still carry settings.restSec load, merge and import cleanly.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, test } from "vitest";
import * as app from "../src/data/app";
import { store, today, viewing } from "../src/data/app";
import { Sync } from "../src/data/sync";
import { wantWakeLock, WORKOUT_IDLE_MS } from "../src/ui/wakeLock";
import { Train } from "../src/views/Train";
import { clone, doc, localStore } from "./pr3-helpers";

const root = (p: string) => resolve(__dirname, "..", p);
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  return statSync(p).isDirectory() ? files(p) : /\.(tsx?|css|html)$/.test(f) ? [p] : [];
});

describe("no rest timer left in the app", () => {
  test("the module and its test are deleted", () => {
    expect(existsSync(root("src/data/restTimer.ts"))).toBe(false);
    expect(existsSync(root("test/restTimer.test.ts"))).toBe(false);
  });

  test("no source file references the timer", () => {
    const banned = /RestTimer|restTimer|startRest|stopRest|adjustRest|restSec|data-rest|dataset\.rest|--rest-h|REST_KEY|REST_DONE_MS/;
    const hits = files(root("src")).filter((f) => banned.test(readFileSync(f, "utf8")));
    expect(hits).toEqual([]);
  });

  test("the app module no longer exports timer controls", () => {
    for (const name of ["rest", "startRest", "stopRest", "adjustRest"]) expect(app).not.toHaveProperty(name);
  });

  test("no rest timer CSS: no .rest rules, no rest spacing on the root", () => {
    const css = readFileSync(root("src/styles.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const selectors = [...css.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((m) => m[1].split(",").map((s) => s.trim()));
    expect(selectors.filter((s) => /(^|\s)\.rest(\b|-)|\[data-rest\]/.test(s))).toEqual([]);
    expect(css).not.toMatch(/--rest-h/);
  });
});

describe("logging a set starts nothing", () => {
  afterEach(() => { document.body.innerHTML = ""; localStorage.clear(); });

  test("tap LOG SET on today's session: the set is logged, no timer appears, nothing is stored for one", () => {
    const MON = "2027-01-04"; // Lower
    act(() => { today.set(MON); viewing.set(MON); });
    const el = document.body.appendChild(document.createElement("div"));
    act(() => render(h(Train, {}), el));
    const before = store.db.lifts.filter((x) => x.d === MON).length;
    const btn = el.querySelector<HTMLButtonElement>(".log-set");
    expect(btn).toBeTruthy();
    act(() => btn!.click());
    expect(store.db.lifts.filter((x) => x.d === MON).length).toBe(before + 1);
    expect(document.querySelector("[role=timer], .rest")).toBeNull();
    expect(document.documentElement.hasAttribute("data-rest")).toBe(false);
    expect(localStorage.getItem("platform.rest")).toBeNull();
    act(() => render(null, el));
  });
});

describe("wake lock still covers an in-progress session (it no longer has a rest input)", () => {
  const base = { onTrain: true, viewingToday: true, finished: false, lastSetAt: 1_000, now: 61_000 };
  test("on during a session, off when idle", () => {
    expect(wantWakeLock(base)).toBe(true);
    expect(wantWakeLock({ ...base, now: base.lastSetAt + WORKOUT_IDLE_MS })).toBe(false);
  });
  test("a stray legacy `resting` flag cannot keep the screen on", () => {
    expect(wantWakeLock({ ...base, onTrain: false, lastSetAt: 0, resting: true } as typeof base)).toBe(false);
  });
});

describe("legacy settings.restSec is harmlessly ignored", () => {
  const OLD = {
    settings: { eatBack: true, restSec: 120, coachTone: "direct" },
    lifts: [{ d: "2026-12-21", lift: "Back Squat", wt: 275, reps: 5, ts: 1_766_000_000_000 }],
  };

  test("an old backup with restSec is still a backup, and imports with every other setting intact", () => {
    expect(Sync.isBackup(clone(OLD))).toBe(true);
    const s = localStore({ settings: { eatBack: false } });
    expect(s.importBackup(JSON.stringify(OLD))).toBe(true);
    expect(s.db.lifts).toHaveLength(1);
    expect(s.db.settings).toMatchObject({ eatBack: true, coachTone: "direct" });
  });

  test("an old synced doc with restSec normalizes, loads and merges like any other", () => {
    const old = doc(clone(OLD));
    expect(Sync.isDoc(old)).toBe(true);
    const mine = clone(old), theirs = clone(old);
    mine.settings.eatBack = false; mine.meta.updated = 3000;
    theirs.meta.updated = 2000;
    const merged = Sync.reconcile(old, mine, theirs, null).doc;
    expect(merged.settings.eatBack).toBe(false);
    expect(merged.lifts).toHaveLength(1);
  });

  test("a store booting from an old local copy with restSec loads with its records and settings", () => {
    const s = localStore(clone(OLD));
    expect(s.db.lifts).toHaveLength(1);
    expect(s.db.settings.eatBack).toBe(true);
  });
});
