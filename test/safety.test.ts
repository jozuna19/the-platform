// PR 1 data safety: revision conflicts, truthful sync status, retry backoff, storage errors, timeouts.
import { describe, expect, test } from "vitest";
import { API_TIMEOUT_MS, createStore, KEY, REV_HEADER, retryDelay, RETRY_MAX_MS, SYNC_TIMEOUT_MS, syncText, type StoreEnv } from "../src/data/store";
import type { Doc } from "../src/data/types";
// @ts-expect-error untyped test harness
import { API, backend, history } from "./app-harness.mjs";

const TOKEN = "test-token";
const DAY = "2026-12-28";
type Server = any;

/* a device whose clock we drive: every timer is recorded with its delay, short ones fire on settle() */
function device(server: Server, opts: { storage?: Map<string, string>; failWrites?: () => boolean } = {}) {
  const storage = opts.storage || new Map<string, string>();
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const delays: number[] = [];
  let next = 1, inFlight = 0, online = true;
  let beforePut: (() => Promise<void>) | null = null;
  const responses: number[] = [];
  const store = createStore({
    storage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => { if (opts.failWrites?.()) throw new DOMException("quota", "QuotaExceededError"); storage.set(k, v); },
      removeItem: (k) => void storage.delete(k),
    },
    fetch: (async (url: string, init?: RequestInit) => {
      inFlight++;
      try {
        if (!online) throw new TypeError("offline");
        if (init?.method === "PUT" && beforePut) { const run = beforePut; beforePut = null; await run(); }
        const res = await server.request(String(url), init);
        if (String(url).endsWith("/state")) responses.push(res.status);
        return res;
      } finally { inFlight--; }
    }) as typeof fetch,
    setTimeout: (fn, ms) => { const id = next++; timers.set(id, { fn, ms }); delays.push(ms); return id; },
    clearTimeout: (id) => void timers.delete(id),
  });
  async function settle() {
    for (let idle = 0; idle < 5; ) {
      await new Promise((r) => setImmediate(r));
      const due = [...timers].filter(([, t]) => t.ms <= 1000);
      due.forEach(([id]) => timers.delete(id));
      due.forEach(([, t]) => t.fn());
      idle = due.length || inFlight ? 0 : idle + 1;
    }
  }
  return {
    store, storage, settle, delays, responses, timers,
    pauseNextPut(fn: () => Promise<void>) { beforePut = fn; },
    goOffline() { online = false; },
    goOnline() { online = true; },
  };
}
async function synced(server: Server) {
  const d = device(server);
  expect(await d.store.connect(API, TOKEN)).toBe("ok");
  await d.settle();
  return d;
}
const has = (doc: Doc, name: string) => doc.lifts.some((x) => x.lift === name);
async function lift(d: ReturnType<typeof device>, name: string) {
  d.store.update((db) => { db.lifts.push({ lift: name, wt: 135, reps: 5, d: DAY, ts: d.store.stamp() }); });
  await d.settle();
}

describe("PUT /state revision conflicts", () => {
  test("a device whose read went stale gets 409, re-merges, and both devices' edits survive", async () => {
    const server = backend(history());
    const phone = await synced(server), desktop = await synced(server);
    // the desktop saves between the phone's read and the phone's write
    phone.pauseNextPut(() => lift(desktop, "Press"));
    await lift(phone, "Row");
    expect(phone.responses).toContain(409);
    const cloud = server.state();
    expect(has(cloud, "Press") && has(cloud, "Row")).toBe(true);
    expect(has(phone.store.db, "Press")).toBe(true);
    expect(phone.store.status).toBe("ok");
  });

  test("the app sends the revision it read, and the server moves it on", async () => {
    const server = backend(history());
    const phone = await synced(server);
    const before = Number((await server.get()).headers.get(REV_HEADER));
    await lift(phone, "Row");
    expect(Number((await server.get()).headers.get(REV_HEADER))).toBe(before + 1);
    const stale = await server.put({ ...server.state(), memory: ["x"] }, { [REV_HEADER]: String(before) });
    expect(stale.status).toBe(409);
    expect(has(server.state(), "Row")).toBe(true);
  });

  test("two 409s in a row never undo the other device's newer value (0 -> 1 -> 2)", async () => {
    const server = backend(history());
    /* another device saves between this phone's read and its write: one setting goes 2000 -> 2001 -> 2002 */
    const otherDevice = (n: number) => async () => {
      const r: Response = await server.get();
      const doc = await r.json();
      doc.settings.targets.train.cal = n;
      doc.meta.updated = Math.max(Date.now(), doc.meta.updated + 1); // as Sync.stamp does
      expect((await server.put(doc, { [REV_HEADER]: r.headers.get(REV_HEADER)! })).status).toBe(200);
    };
    // a phone whose clock runs ahead, so it wins real conflicts: the other device's value must not look like one
    const storage = new Map([[KEY, JSON.stringify({ ...history(), meta: { updated: Date.now() + 600_000 } })]]);
    const phone = device(server, { storage });
    expect(await phone.store.connect(API, TOKEN)).toBe("ok");
    await phone.settle();
    phone.responses.length = 0;
    phone.pauseNextPut(async () => {
      await otherDevice(2001)();
      phone.pauseNextPut(otherDevice(2002)); // and again before the retry
    });
    await lift(phone, "Row");
    expect(phone.responses.slice(-4)).toEqual([200, 409, 409, 200]); // the read, two conflicts, the save
    expect(server.state().settings.targets.train.cal).toBe(2002);
    expect(phone.store.db.settings.targets?.train?.cal).toBe(2002);
    expect(has(server.state(), "Row")).toBe(true);
    expect(phone.store.status).toBe("ok");
  });

  test("a backend without revisions (older Worker) still syncs", async () => {
    const server = backend(history());
    const plain = { ...server, request: async (url: string, init?: RequestInit) => {
      const r: Response = await server.request(url, init);
      return new Response(await r.text(), { status: r.status }); // drops X-State-Rev
    } };
    const phone = device(plain);
    expect(await phone.store.connect(API, TOKEN)).toBe("ok");
    await lift(phone, "Row");
    expect(has(server.state(), "Row")).toBe(true);
  });
});

describe("sync status tells the truth", () => {
  test("a rejected token is reported as such, never as connected", async () => {
    const server = backend(history());
    const d = device(server);
    expect(await d.store.connect(API, "wrong-token")).toBe("token");
    expect(d.store.status).toBe("auth");
    expect(syncText(d.store.status, d.store.syncError)).toMatch(/token rejected/i);
    expect(syncText(d.store.status, d.store.syncError)).not.toMatch(/in sync/);
  });

  test("a token rejected later (rotated on the server) shows as auth, not offline, and is not retried", async () => {
    const server = backend(history());
    const d = await synced(server);
    const forbidden = { request: async () => new Response('{"error":"unauthorized"}', { status: 401 }) };
    Object.assign(server, { request: forbidden.request });
    const timersBefore = d.delays.length;
    await lift(d, "Row");
    expect(d.store.status).toBe("auth");
    expect(d.delays.slice(timersBefore).some((ms) => ms >= 2000 && ms !== 20000)).toBe(false); // no backoff retry
  });

  test("a sync that fails right after connecting is not called 'in sync'", async () => {
    const server = backend(history());
    let calls = 0;
    const flaky = { ...server, request: async (url: string, init?: RequestInit) => (++calls > 1 ? new Response("down", { status: 503 }) : server.request(url, init)) };
    const d = device(flaky);
    expect(await d.store.connect(API, TOKEN)).toBe("failed");
    expect(d.store.status).toBe("off");
    expect(syncText(d.store.status, d.store.syncError)).toMatch(/Sync failed \(server error 503\)/);
  });

  test("offline is reported as offline, with the device copy safe", async () => {
    const server = backend(history());
    const d = await synced(server);
    d.goOffline();
    await lift(d, "Row");
    expect(d.store.status).toBe("off");
    expect(d.store.syncError).toBe("offline");
    expect(has(JSON.parse(d.storage.get(KEY)!), "Row")).toBe(true);
  });

  test("offline failures retry on their own with exponential backoff, and success resets it", async () => {
    const server = backend(history());
    const d = await synced(server);
    d.goOffline();
    await lift(d, "Row");
    const retry = () => [...d.timers].find(([, t]) => t.ms >= 2000 && t.ms !== 20000);
    const waits: number[] = [];
    for (let i = 0; i < 4; i++) {
      const [id, t] = retry()!;
      waits.push(t.ms);
      d.timers.delete(id);
      t.fn();
      await d.settle();
    }
    expect(waits).toEqual([2000, 4000, 8000, 16000]);
    d.goOnline();
    const [id, t] = retry()!;
    d.timers.delete(id);
    t.fn();
    await d.settle();
    expect(d.store.status).toBe("ok");
    expect(has(server.state(), "Row")).toBe(true);
    expect(retry()).toBeUndefined();
    expect(retryDelay(20)).toBe(RETRY_MAX_MS);
  });

  /* a router: the first backend's GETs can be held at a gate (and then fail), the second answers normally */
  function twoBackends() {
    const first = backend(history()), second = backend(history());
    let gate: Promise<void> | null = null, release = () => {}, failHeld = false;
    const router = {
      async request(url: string, init?: RequestInit) {
        if (url.startsWith("https://second")) return second.request(url.replace("https://second", API), init);
        if (gate && (!init?.method || init.method === "GET")) {
          await gate;
          if (failHeld) return new Response("down", { status: 503 });
        }
        return first.request(url, init);
      },
    };
    return {
      router, first, second,
      hold(fail = false) { failHeld = fail; gate = new Promise<void>((r) => (release = () => { gate = null; r(); })); },
      release: () => release(),
    };
  }

  test("connecting somewhere else mid-sync can't leave the header stuck on Syncing", async () => {
    const net = twoBackends();
    const d = device(net.router);
    expect(await d.store.connect(API, TOKEN)).toBe("ok");
    net.hold();
    const old = d.store.syncNow(); // held at the gate, status "sync"
    await Promise.resolve();
    expect(d.store.status).toBe("sync");
    const switched = d.store.connect("https://second", TOKEN);
    net.release();
    await old;
    expect(await switched).toBe("ok");
    await d.settle();
    expect(d.store.status).toBe("ok");
  });

  test("a late failure from the old settings can't overwrite the new result", async () => {
    const net = twoBackends();
    const d = device(net.router);
    expect(await d.store.connect(API, TOKEN)).toBe("ok");
    net.hold(true); // the old sync will come back with a 503
    const old = d.store.syncNow();
    await Promise.resolve();
    expect(await d.store.connect("https://second", "wrong")).toBe("token");
    net.release();
    await old;
    await d.settle();
    expect(d.store.status).toBe("auth"); // not "off" from the old backend's failure, not stuck on "sync"
    expect([...d.timers.values()].some((t) => t.ms >= 2000 && t.ms !== 20000)).toBe(false);
  });

  /* a backend that never answers until `hang` is turned off; a hung request still rejects when aborted */
  function hangingServer() {
    const server = backend(history());
    const net = {
      hang: true,
      request: (url: string, init?: RequestInit) => net.hang
        ? new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))
        : server.request(url, init),
    };
    return { server, net };
  }
  const retryTimer = (d: ReturnType<typeof device>) => [...d.timers].find(([, t]) => t.ms >= 2000 && t.ms !== SYNC_TIMEOUT_MS);

  test("connect: a backend that never answers times out instead of leaving Settings on Testing…", async () => {
    const { server, net } = hangingServer();
    const d = device(net);
    const result = d.store.connect(API, TOKEN);
    await Promise.resolve();
    const timeout = [...d.timers].find(([, t]) => t.ms === SYNC_TIMEOUT_MS);
    expect(timeout).toBeDefined(); // the connection test has a deadline
    d.timers.delete(timeout![0]);
    timeout![1].fn();
    expect(await result).toBe("unreachable");
    expect(d.store.status).toBe("off");
    expect(d.store.syncError).toBe("timed out");
    // the settings are saved, so it keeps trying in the background with backoff
    const [id, t] = retryTimer(d)!;
    expect(t.ms).toBe(retryDelay(0));
    net.hang = false;
    d.timers.delete(id);
    t.fn();
    await d.settle();
    expect(d.store.status).toBe("ok");
    expect(d.store.synced).toBe(true);
    await lift(d, "Row");
    expect(has(server.state(), "Row")).toBe(true);
  });

  test("connect while offline or while the backend errors schedules a backoff retry", async () => {
    const d = device(backend(history()));
    d.goOffline();
    expect(await d.store.connect(API, TOKEN)).toBe("unreachable");
    expect(d.store.status).toBe("off");
    expect(retryTimer(d)![1].ms).toBe(retryDelay(0));
    d.goOnline();
    const [id, t] = retryTimer(d)!;
    d.timers.delete(id);
    t.fn();
    await d.settle();
    expect(d.store.status).toBe("ok");

    const down = device({ request: async () => new Response("down", { status: 503 }) });
    expect(await down.store.connect(API, TOKEN)).toBe("unreachable");
    expect(down.store.syncError).toBe("server error 503");
    expect(retryTimer(down)).toBeDefined();
  });

  test("a rejected token at connect is not retried", async () => {
    const d = device(backend(history()));
    expect(await d.store.connect(API, "wrong-token")).toBe("token");
    expect(retryTimer(d)).toBeUndefined();
  });

  test("clearing the settings turns sync off instead of reporting a failure", async () => {
    const d = device(backend(history()));
    expect(await d.store.connect("", "")).toBe("unreachable");
    expect(d.store.status).toBe("");
  });
});

describe("local storage errors are visible", () => {
  test("a full storage is reported instead of silently dropped, and clears once writes work again", async () => {
    let full = false;
    const d = device(backend(history()), { failWrites: () => full });
    full = true;
    d.store.update((db) => { db.memory.push("x"); });
    expect(d.store.storageError).toMatch(/storage is full/);
    full = false;
    d.store.update((db) => { db.memory.push("y"); });
    expect(d.store.storageError).toBeNull();
  });
});

describe("api calls time out", () => {
  function hungStore(status = 200) {
    const timers: { fn: () => void; ms: number }[] = [];
    const env: StoreEnv = {
      storage: new Map() as any,
      fetch: ((_url: string, init?: RequestInit) => new Promise((resolve, reject) => {
        if (status !== 200) return resolve(new Response("{}", { status }));
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })) as typeof fetch,
      setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
      clearTimeout: () => {},
    };
    const data = new Map<string, string>([["platform.cfg", JSON.stringify({ url: API, tok: TOKEN })]]);
    env.storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
    return { store: createStore(env), timers };
  }

  test("a hung /ai/chat resolves to null with lastApiError 'timeout' once the timer fires", async () => {
    const { store, timers } = hungStore();
    const call = store.api("/ai/chat", { messages: [] });
    await Promise.resolve();
    const t = timers.find((x) => x.ms === API_TIMEOUT_MS)!;
    expect(t).toBeDefined();
    t.fn();
    expect(await call).toBeNull();
    expect(store.lastApiError).toBe("timeout");
  });

  test("a custom timeout is honoured", async () => {
    const { store, timers } = hungStore();
    const call = store.api("/ai/parse", { text: "eggs" }, "POST", { timeoutMs: 5000 });
    await Promise.resolve();
    timers.find((x) => x.ms === 5000)!.fn();
    expect(await call).toBeNull();
  });

  test("401 from an api call marks the token rejected", async () => {
    const { store } = hungStore(401);
    expect(await store.api("/ai/chat", {})).toBeNull();
    expect(store.lastApiError).toBe("auth");
    expect(store.status).toBe("auth");
  });
});

describe("backup import", () => {
  test("malformed files are refused without touching the data", async () => {
    const d = await synced(backend(history()));
    const before = JSON.stringify(d.store.db);
    for (const bad of ["not json", "null", "[]", '{"runs":[null]}', '{"food":{"2026-01-01":{"name":"x"}}}', '{"lifts":"x"}', '{"log":[]}']) {
      expect(d.store.importBackup(bad)).toBe(false);
    }
    expect(JSON.stringify(d.store.db)).toBe(before);
  });
});
