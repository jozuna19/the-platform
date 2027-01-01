// Posting finished sessions to Strava, the app's side: what is posted, when, and that it never gets in the way.
// The Worker's side (permission, tokens, no duplicates) is in worker/test/strava-post.test.mjs.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createStore } from "../src/data/store";
import { createStravaPoster, needsStravaAuth, setStravaPosting, type PostReply } from "../src/data/stravaPoster";
import type { Doc, Strava } from "../src/data/types";
import { liftSummary, postingOn, sessionsToPost, SETTLE_MS } from "../src/domain/stravaPost";
import { addExercise, logSet, sessionFor, setKind, toggleFinished } from "../src/domain/training";
import { merge, run } from "./plan-helpers";
import { clone, doc } from "./pr3-helpers";

const TUE = "2027-01-05", SIX_PM = Date.parse(TUE + "T18:00:00-05:00"), MIN = 60_000;
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(SIX_PM); });
afterEach(() => { vi.useRealTimers(); });
const wait = (ms: number) => vi.advanceTimersByTime(ms);

/* a store in sync with a pretend backend; `reply` answers /strava/post */
function device(reply: () => PostReply | number | Error = () => ({ ok: true })) {
  const data = new Map([["platform.cfg", JSON.stringify({ url: "https://api.test", tok: "t" })]]), posts: any[] = [];
  let cloud: unknown = doc();
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
  const store = createStore({
    storage: { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) },
    fetch: (async (url: string, init: RequestInit = {}) => {
      if (url.endsWith("/state")) { if (init.method === "PUT") cloud = JSON.parse(init.body as string); return json(cloud); }
      if (!url.endsWith("/strava/post")) return json({}, 404);
      posts.push(JSON.parse(init.body as string));
      const r = reply();
      if (r instanceof Error) throw r;
      return typeof r === "number" ? json({}, r) : json(r);
    }) as typeof fetch,
    setTimeout: () => 0, clearTimeout: () => {},
  });
  const strava = (extra: Partial<Strava> = {}) => store.setStrava({ acts: [], fetchedAt: Date.now(), connected: true, athlete: null, canPost: true, ...extra });
  strava();
  return { store, posts, strava };
}
type Device = ReturnType<typeof device>;
function workout({ store }: Device, finish = true) {
  setKind(store, TUE, "push");
  addExercise(store, TUE, "Dip");
  const sets: [string, number, number, object?][] = [["Bench", 135, 10, { warm: true }], ["Bench", 185, 8], ["Bench", 185, 7], ["Dip", 0, 12]];
  for (const [name, wt, reps, marks] of sets) { wait(5 * MIN); logSet(store, TUE, name, wt, reps, Date.now(), marks); }
  if (finish) { wait(MIN); toggleFinished(store, TUE); }
}
const ready = async (reply?: () => PostReply | number | Error) => {
  const d = device(reply);
  setStravaPosting(d.store, true);
  workout(d);
  await d.store.syncNow();
  return d;
};

describe("the setting", () => {
  test("is off by default, and off means nothing is posted", async () => {
    const d = device();
    expect(postingOn(d.store.db)).toBe(false);
    workout(d);
    await d.store.syncNow();
    expect(sessionsToPost(d.store.db, d.store.strava, TUE, Date.now())).toEqual([]);
    await createStravaPoster(d.store)();
    expect(d.posts).toEqual([]);
    expect(needsStravaAuth(d.store)).toBe(false);
  });
  test("turned on and off again: nothing is posted", async () => {
    const d = await ready();
    setStravaPosting(d.store, false);
    await d.store.syncNow();
    await createStravaPoster(d.store)();
    expect(d.posts).toEqual([]);
  });
  test("a workout finished before it was turned on isn't posted afterwards", async () => {
    const d = device();
    workout(d);
    wait(MIN);
    setStravaPosting(d.store, true);
    await d.store.syncNow();
    await createStravaPoster(d.store)();
    expect(d.posts).toEqual([]);
  });
  test("off on one device wins over an older on from another", () => {
    const d = device();
    setStravaPosting(d.store, true);
    const base = clone(d.store.db), off = clone(base);
    off.settings.stravaPost = { on: false, ts: base.settings.stravaPost!.ts + 5 };
    for (const b of [null, base, doc()]) for (const [x, y] of [[base, off], [off, base]]) expect(postingOn(merge(b, x, y))).toBe(false);
  });
  test("an unreadable setting is off", () => {
    for (const stravaPost of [true, "on", { on: "yes", ts: 1 }, { on: true }, null]) expect(postingOn(doc({ settings: { stravaPost } }))).toBe(false);
  });
});

describe("the permission", () => {
  test("without activity:write nothing is posted, and he is asked to re-authorize", async () => {
    for (const canPost of [false, undefined]) {
      const d = await ready();
      d.strava({ canPost });
      await createStravaPoster(d.store)();
      expect(d.posts).toEqual([]);
      expect(needsStravaAuth(d.store)).toBe(true);
    }
  });
  test("Strava refuses it later: one prompt, then no more tries until he re-authorizes", async () => {
    const d = await ready(() => ({ ok: false, reason: "scope" })), refused = vi.fn(), post = createStravaPoster(d.store, { refused });
    await post(); await post();
    expect([d.posts.length, refused.mock.calls.length, needsStravaAuth(d.store)]).toEqual([1, 1, true]);
  });
  test("not connected to Strava: nothing posted, and no prompt about the permission", async () => {
    const d = await ready();
    d.strava({ connected: false, canPost: false });
    await createStravaPoster(d.store)();
    expect([d.posts.length, needsStravaAuth(d.store)]).toEqual([0, false]);
  });
});

describe("the post", () => {
  test("a finished workout goes out once, with its summary and New York times", async () => {
    const d = await ready(), posted = vi.fn(), post = createStravaPoster(d.store, { posted });
    await post(); await post();
    expect(d.posts).toEqual([{
      key: "lift:" + TUE, sport: "WeightTraining", name: "Push workout", start: TUE + "T18:05:00", elapsed: 15 * 60,
      description: "2 exercises · 3 sets · 2,775 lb total\n\nBench: 185 lb × 8, 7\nDip: BW × 12\n\nLogged with The Platform",
    }]);
    expect(posted).toHaveBeenCalledTimes(1);
  });
  test("two calls at once send one request", async () => {
    const d = await ready(), post = createStravaPoster(d.store);
    await Promise.all([post(), post(), post()]);
    expect(d.posts).toHaveLength(1);
  });
  test("another device, or the app reopened, sends the same key, so the Worker can tell; no second message", async () => {
    const d = await ready(() => ({ ok: true, duplicate: true })), posted = vi.fn();
    await createStravaPoster(d.store, { posted })();
    await createStravaPoster(d.store, { posted })();
    expect(new Set(d.posts.map((p) => p.key)).size).toBe(1);
    expect(posted).not.toHaveBeenCalled();
  });
  test("reopening and finishing again keeps the same key", () => {
    const d = device();
    setStravaPosting(d.store, true);
    workout(d);
    const key = () => sessionsToPost(d.store.db, d.store.strava, TUE, Date.now()).map((p) => p.key), first = key();
    toggleFinished(d.store, TUE);
    wait(MIN);
    toggleFinished(d.store, TUE);
    expect([first, key()]).toEqual([["lift:" + TUE], ["lift:" + TUE]]);
  });
  test("a day with warm-ups only, or Finish with nothing logged, isn't a workout", () => {
    const d = device();
    setStravaPosting(d.store, true);
    setKind(d.store, TUE, "push");
    wait(MIN); logSet(d.store, TUE, "Bench", 135, 10, Date.now(), { warm: true });
    wait(MIN); toggleFinished(d.store, TUE);
    expect(sessionsToPost(d.store.db, d.store.strava, TUE, Date.now())).toEqual([]);
  });
  test("all planned sets in, without Finish: only after half an hour with nothing more", () => {
    const d = device();
    setStravaPosting(d.store, true);
    setKind(d.store, TUE, "push");
    for (const ex of sessionFor(d.store.db, TUE).exercises.slice()) for (let i = 0; i < ex.target; i++) { wait(MIN); logSet(d.store, TUE, ex.name, 50, 10); }
    const keys = () => sessionsToPost(d.store.db, d.store.strava, TUE, Date.now()).map((p) => p.key);
    expect(keys()).toEqual([]);
    wait(SETTLE_MS);
    expect(keys()).toEqual(["lift:" + TUE]);
  });
  test("unfinished, or typed in on another day: not posted", () => {
    const d = device();
    setStravaPosting(d.store, true);
    workout(d, false);
    wait(SETTLE_MS * 2);
    expect(sessionsToPost(d.store.db, d.store.strava, TUE, Date.now())).toEqual([]);
    wait(24 * 60 * MIN);
    setKind(d.store, "2027-01-04", "pull");
    logSet(d.store, "2027-01-04", "Barbell Row", 185, 8);
    toggleFinished(d.store, "2027-01-04");
    expect(sessionsToPost(d.store.db, d.store.strava, "2027-01-06", Date.now())).toEqual([]);
  });
  test("a hold adds seconds to its line, not pounds to the volume", () => {
    const s = liftSummary(doc({ log: { [TUE]: { kind: "push", exercises: [{ name: "Plank", scheme: "3 × 45 s", target: 3, done: 1 }] } }, lifts: [{ lift: "Plank", wt: 25, reps: 60, d: TUE, ts: 1 }] }), TUE);
    expect(s).toMatchObject({ sets: 1, volume: 0 });
    expect(s.description).toContain("Plank: 25 lb × 60 s");
  });
});

describe("planned runs", () => {
  const planned = (extra: Partial<Doc> = {}) => doc({ settings: { stravaPost: { on: true, ts: SIX_PM - 1 } }, runPlan: { [TUE]: { type: "easy", mi: 5, note: "", ts: 1 } }, runs: [{ mi: 5, t: "45:00", d: TUE, ts: SIX_PM }], ...extra } as never);
  const at = SIX_PM + SETTLE_MS, strava = (extra: Partial<Strava> = {}): Strava => ({ acts: [], fetchedAt: at, connected: true, athlete: null, canPost: true, ...extra });
  const runs = (db: Doc, s: Strava) => sessionsToPost(db, s, TUE, at).filter((p) => p.sport === "Run");
  test("logged by hand: posted with its distance and time", () => {
    expect(runs(planned(), strava())).toMatchObject([{ key: "run:" + TUE, start: TUE + "T17:15:00", elapsed: 2700, meters: 8047 }]);
  });
  test("already on Strava, not checked yet, unplanned, or far short of the plan: not posted", () => {
    expect(runs(planned(), strava({ acts: [run(TUE, 5)] }))).toEqual([]);
    expect(runs(planned(), strava({ fetchedAt: SIX_PM + MIN }))).toEqual([]);
    expect(runs(planned({ runs: [{ mi: 2, t: "20:00", d: TUE, ts: SIX_PM }] }), strava())).toEqual([]);
    expect(runs(planned({ runPlan: { [TUE]: { removed: true, skipped: true, ts: 1 } } } as never), strava())).toEqual([]);
  });
});

describe("a failure never gets in the way", () => {
  test.each<[string, () => PostReply | number | Error]>([
    ["no network", () => new Error("offline")], ["a server error", () => 500], ["an older Worker without the route", () => 404],
    ["Strava down", () => ({ ok: false, reason: "failed" })], ["a try still running", () => ({ ok: false, reason: "busy" })], ["off in the cloud copy", () => ({ ok: false, reason: "off" })],
  ])("%s: logging and sync go on, and it is tried again later", async (_what, reply) => {
    const d = await ready(reply), posted = vi.fn(), post = createStravaPoster(d.store, { posted });
    await expect(post()).resolves.toBeUndefined();
    expect(d.store.status).toBe("ok");
    wait(MIN);
    logSet(d.store, TUE, "Bench", 190, 5);
    await d.store.syncNow();
    expect([d.store.status, d.store.db.lifts.length]).toEqual(["ok", 5]);
    await post();
    expect(d.posts).toHaveLength(2);
    expect(posted).not.toHaveBeenCalled();
  });
  test("one Strava refused for good isn't sent again", async () => {
    const d = await ready(() => ({ ok: false, reason: "bad" })), post = createStravaPoster(d.store);
    await post(); await post();
    expect(d.posts).toHaveLength(1);
  });
  test("a bug while working out what to post is caught, and the next try works", async () => {
    const d = await ready(), onError = vi.fn(), post = createStravaPoster(d.store, { onError, now: vi.fn(Date.now).mockImplementationOnce(() => { throw new Error("bug"); }) });
    await expect(post()).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledTimes(1);
    await post();
    expect(d.posts).toHaveLength(1);
  });
  test("nothing is sent while the latest edits haven't synced", async () => {
    const d = await ready();
    d.store.update((db) => { db.settings.eatBack = true; });
    await createStravaPoster(d.store)();
    expect(d.posts).toEqual([]);
  });
});
