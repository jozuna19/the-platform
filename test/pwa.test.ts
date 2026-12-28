// PR 2: the offline service worker, its build-time manifest, the favicon and manifest files, and index.html.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
import { afterAll, describe, expect, test, vi } from "vitest";
import { buildVersion, injectBuild, markRelease, precacheList } from "../src/build/swManifest";
import { createPwa, RELOAD_FALLBACK_MS, swWaiting } from "../src/data/pwa";
import { THEME_META } from "../src/ui/themeMeta";
import { headLinks } from "../vite.config.mts";

const root = (p: string) => new URL("../" + p, import.meta.url);
const read = (p: string) => readFileSync(root(p), "utf8");
const SW = read("sw.js");
const SCOPE = "https://example.test/the-platform/";

/* ---------- a CacheStorage that lives in memory ---------- */
type Req = { url: string; method?: string; mode?: string; cache?: string; headers?: Headers };
const urlOf = (r: Req | string) => (typeof r === "string" ? r : r.url);
const noSearch = (u: string) => { const x = new URL(u); x.search = ""; return x.href; };
class MemCache {
  entries = new Map<string, Response>();
  constructor(private fetcher: (r: Req) => Promise<Response>) {}
  async match(r: Req | string, opts?: { ignoreSearch?: boolean }) {
    const want = urlOf(r);
    if (this.entries.has(want)) return this.entries.get(want)!.clone();
    if (opts?.ignoreSearch) for (const [k, v] of this.entries) if (noSearch(k) === noSearch(want)) return v.clone();
    return undefined;
  }
  async put(r: Req | string, res: Response) { this.entries.delete(urlOf(r)); this.entries.set(urlOf(r), res); }
  async add(r: Req) { const res = await this.fetcher(r); if (!res.ok) throw new TypeError("bad status"); await this.put(r, res); }
  async addAll(list: Req[]) {
    const got = await Promise.all(list.map(async (r) => { const res = await this.fetcher(r); if (!res.ok) throw new TypeError("bad status " + r.url); return [r, res] as const; }));
    for (const [r, res] of got) await this.put(r, res);
  }
  async keys() { return [...this.entries.keys()].map((url) => ({ url })); }
  async delete(r: Req | string) { return this.entries.delete(urlOf(r)); }
}
class MemCacheStorage {
  map = new Map<string, MemCache>();
  constructor(private fetcher: (r: Req) => Promise<Response>) {}
  async open(name: string) { if (!this.map.has(name)) this.map.set(name, new MemCache(this.fetcher)); return this.map.get(name)!; }
  async keys() { return [...this.map.keys()]; }
  async delete(name: string) { return this.map.delete(name); }
  async has(name: string) { return this.map.has(name); }
  async match(r: Req | string, opts?: { ignoreSearch?: boolean }) {
    for (const c of this.map.values()) { const hit = await c.match(r, opts); if (hit) return hit; }
    return undefined;
  }
}

/* ---------- sw.js running in a sandbox with a scriptable network ---------- */
/* the browser around the worker: one network, one CacheStorage and the open tabs, shared by every
 * release of sw.js that runs in it */
function world(online = true) {
  const net = { online, routes: new Map<string, () => Response>(), calls: [] as Req[] };
  const fetcher = vi.fn(async (r: Req) => {
    net.calls.push(r);
    if (!net.online) throw new TypeError("Failed to fetch");
    const make = net.routes.get(r.url) ?? net.routes.get(noSearch(r.url));
    return make ? make() : new Response("not found", { status: 404 });
  });
  return { net, fetcher, caches: new MemCacheStorage(fetcher), tabs: [] as string[] };
}
type World = ReturnType<typeof world>;

function loadSW(opts: { source?: string; scope?: string; active?: { scriptURL: string } | null; online?: boolean; world?: World } = {}) {
  const scope = opts.scope ?? SCOPE;
  const w = opts.world ?? world(opts.online ?? true);
  const { net, fetcher, caches } = w;
  const listeners: Record<string, ((e: any) => void)[]> = {};
  const self = {
    location: { href: scope + "sw.js" },
    registration: { scope, active: opts.active ?? null, installing: null as object | null, waiting: null as object | null },
    addEventListener: (type: string, fn: (e: any) => void) => (listeners[type] ||= []).push(fn),
    skipWaiting: vi.fn(async () => {}),
    clients: { claim: vi.fn(async () => {}), matchAll: vi.fn(async () => w.tabs.map((id) => ({ id, type: "window" }))) },
  };
  vm.runInNewContext(opts.source ?? SW, { self, caches, fetch: fetcher, Request, Response, Headers, URL, Promise, console });

  async function lifecycle(type: "install" | "activate") {
    const waits: Promise<unknown>[] = [];
    listeners[type].forEach((fn) => fn({ waitUntil: (p: Promise<unknown>) => waits.push(p) }));
    await Promise.all(waits);
  }
  /* dispatches a fetch; resolves to the response, or null when the worker left it to the network */
  async function request(url: string, init: { method?: string; mode?: string; headers?: Record<string, string>; cache?: string; tab?: string } = {}) {
    const req: Req = { url, method: init.method ?? "GET", mode: init.mode ?? "cors", cache: init.cache ?? "default", headers: new Headers(init.headers) };
    let responded: Promise<Response> | null = null;
    const waits: Promise<unknown>[] = [];
    const resultingClientId = init.mode === "navigate" ? init.tab ?? "" : "";
    listeners.fetch.forEach((fn) => fn({ request: req, resultingClientId, clientId: init.mode === "navigate" ? "" : init.tab ?? "", respondWith: (p: Promise<Response>) => { responded = p; }, waitUntil: (p: Promise<unknown>) => waits.push(p) }));
    const res = responded ? await responded : null;
    await Promise.all(waits);
    return res as Response | null;
  }
  const route = (url: string, body = "ok", init: ResponseInit = {}) => net.routes.set(url, () => new Response(body, { status: 200, ...init }));
  return { self, caches, net, fetcher, listeners, lifecycle, request, route, world: w };
}

const FILES = ["./", "assets/index-AbCdEf12.js", "assets/index-ZyXwVu98.css", "assets/BodyScene-Qq11Ww22.js", "favicon.ico", "favicon.svg", "icon-180.png", "index.html", "manifest.webmanifest"];
const BUILT = injectBuild(SW, { version: "61-test", files: FILES });
function built(opts: Parameters<typeof loadSW>[0] = {}) {
  const sw = loadSW({ source: BUILT, ...opts });
  for (const f of FILES) sw.route(new URL(f, opts.scope ?? SCOPE).href, "file:" + f);
  return sw;
}

describe("sw.js at the repo root", () => {
  test("is a real worker, not the old empty file", () => {
    expect(SW.length).toBeGreaterThan(1000);
    for (const ev of ["install", "activate", "fetch", "message"]) expect(SW).toContain(`addEventListener("${ev}"`);
  });
  test("keeps the build placeholder the Vite plugin replaces", () => {
    expect(SW.match(/^const BUILD = \{ version: "classic", files: \[\] \}; \/\/ @platform-build$/m)).toBeTruthy();
  });
  test("installs and serves the classic app at runtime without a file list", async () => {
    const sw = loadSW();
    sw.route(SCOPE, "<html>classic</html>");
    await sw.lifecycle("install");
    expect(await (await sw.caches.match(SCOPE))!.text()).toBe("<html>classic</html>");
    sw.route(SCOPE + "app.js?v=52", "classic js");
    expect(await (await sw.request(SCOPE + "app.js?v=52"))!.text()).toBe("classic js");
    sw.net.online = false;
    expect(await (await sw.request(SCOPE + "app.js?v=52"))!.text()).toBe("classic js");
  });
  test("a failed classic precache does not block installing", async () => {
    const sw = loadSW({ online: false });
    await expect(sw.lifecycle("install")).resolves.toBeUndefined();
  });
});

describe("install and activate", () => {
  test("precaches the whole app shell, bypassing the HTTP cache", async () => {
    const sw = built();
    await sw.lifecycle("install");
    const shell = await sw.caches.open("platform-shell-61-test");
    const keys = (await shell.keys()).map((k) => k.url);
    expect(keys.filter((u) => !u.includes("/__platform/")).sort()).toEqual(FILES.map((f) => new URL(f, SCOPE).href).sort());
    expect(await (await shell.match(SCOPE + "__platform/precached"))!.text()).toBe("61-test"); // marked complete last
    expect(sw.net.calls.every((r) => r.cache === "reload")).toBe(true);
  });
  test("a file that fails to download fails the install (it is retried later) and leaves the precache unmarked", async () => {
    const sw = built();
    sw.net.routes.set(SCOPE + "assets/index-AbCdEf12.js", () => new Response("", { status: 500 }));
    await expect(sw.lifecycle("install")).rejects.toThrow();
    expect(await (await sw.caches.open("platform-shell-61-test")).match(SCOPE + "__platform/precached")).toBeUndefined();
  });
  test("the worker's own records are never served or fetched as app files", async () => {
    const sw = built();
    await sw.lifecycle("install");
    expect(await sw.request(SCOPE + "__platform/precached")).toBeNull();
    expect(await sw.request(SCOPE + "__platform/tab/tab-1")).toBeNull();
  });
  test("takes over at once on first install", async () => {
    const sw = built({ active: null });
    await sw.lifecycle("install");
    expect(sw.self.skipWaiting).toHaveBeenCalled();
  });
  test("takes over from the old empty worker the classic app registered", async () => {
    const sw = built({ active: { scriptURL: SCOPE + "sw.js?v=44" } });
    await sw.lifecycle("install");
    expect(sw.self.skipWaiting).toHaveBeenCalled();
  });
  test("waits behind a previous release until the update bar says go", async () => {
    const sw = built({ active: { scriptURL: SCOPE + "sw.js" } });
    await sw.lifecycle("install");
    expect(sw.self.skipWaiting).not.toHaveBeenCalled();
    sw.listeners.message.forEach((fn) => fn({ data: { type: "SKIP_WAITING" } }));
    expect(sw.self.skipWaiting).toHaveBeenCalledTimes(1);
    sw.listeners.message.forEach((fn) => fn({ data: { type: "something else" } }));
    sw.listeners.message.forEach((fn) => fn({ data: null }));
    expect(sw.self.skipWaiting).toHaveBeenCalledTimes(1);
  });
  test("activate deletes older releases' caches (and the old shared asset cache), keeps unrelated ones, and claims", async () => {
    const sw = built();
    for (const old of ["platform-shell-60-old", "platform-runtime-60-old", "platform-assets-60-old", "platform-assets", "someone-elses-cache"]) await sw.caches.open(old);
    await sw.lifecycle("install");
    await sw.lifecycle("activate");
    const names = await sw.caches.keys();
    expect(names.filter((n) => n.includes("60-old") || n === "platform-assets")).toEqual([]);
    expect(names).toContain("someone-elses-cache");
    expect(names).toContain("platform-shell-61-test");
    expect(sw.self.clients.claim).toHaveBeenCalled();
  });
  test("an install whose precache is deleted underneath it fails, so the browser retries instead of waiting with nothing", async () => {
    const sw = built({ active: { scriptURL: SCOPE + "sw.js" } });
    sw.net.routes.set(SCOPE + "favicon.ico", () => { void sw.caches.delete("platform-shell-61-test"); return new Response("ico"); });
    await expect(sw.lifecycle("install")).rejects.toThrow(/removed while installing/);
  });
});

/* ---------- updates with more than one tab open ---------- */
describe("an update never pulls files out from under another open tab", () => {
  const files = (tag: string) => ["./", "index.html", `assets/index-${tag}Main.js`, `assets/BodyScene-${tag}Body.js`, `assets/anatomy.worker-${tag}Work.js`];
  const OLD = files("Old11111"), NEW = files("New22222");
  const html = (version: string, f: string) => markRelease(`<!doctype html><html><head><title>${version}:${f}</title></head><body></body></html>`, version);
  /* deploys a release to the network (GitHub Pages drops the old hashes); returns that release's sw.js, not yet installed */
  const deploy = (w: World, version: string, list: string[], active: { scriptURL: string } | null) => {
    w.net.routes.clear();
    for (const f of list) w.net.routes.set(new URL(f, SCOPE).href, () => new Response(f === "./" || f === "index.html" ? html(version, f) : version + ":" + f));
    return loadSW({ source: injectBuild(SW, { version, files: list }), world: w, active });
  };
  const ACTIVE = { scriptURL: SCOPE + "sw.js" };
  const cacheNames = (w: World) => w.caches.keys();
  const tabRelease = async (w: World, tab: string) => (await (await w.caches.open("platform-meta")).match(SCOPE + "__platform/tab/" + tab))?.text();
  const open = (w: World, ...tabs: string[]) => w.tabs.push(...tabs);
  const close = (w: World, tab: string) => w.tabs.splice(w.tabs.indexOf(tab), 1);
  async function firstRelease() {
    const w = world();
    const v1 = deploy(w, "60-old", OLD, null);
    await v1.lifecycle("install");
    await v1.lifecycle("activate");
    return { w, v1 };
  }
  /* a new worker installs behind the active one and waits for the update bar */
  async function installBehind(active: ReturnType<typeof loadSW>, next: ReturnType<typeof loadSW>) {
    active.self.registration.installing = {};
    await next.lifecycle("install");
    active.self.registration.installing = null;
    active.self.registration.waiting = {};
  }
  /* John taps Update: the waiting worker activates */
  async function activate(old: ReturnType<typeof loadSW>, next: ReturnType<typeof loadSW>) {
    old.self.registration.waiting = null;
    await next.lifecycle("activate");
  }

  async function twoTabs() {
    const { w, v1 } = await firstRelease();
    open(w, "tab-1", "tab-2");
    await v1.request(SCOPE, { mode: "navigate", tab: "tab-1" });
    await v1.request(SCOPE, { mode: "navigate", tab: "tab-2" });
    const v2 = deploy(w, "61-new", NEW, ACTIVE);
    await installBehind(v1, v2);
    await activate(v1, v2);
    /* tab 2 reloads into the update; tab 1 is untouched */
    w.tabs.splice(w.tabs.indexOf("tab-2"), 1, "tab-2b");
    await v2.request(SCOPE, { mode: "navigate", tab: "tab-2b" });
    return { w, v2 };
  }

  test("the tab still on the old release can load its old lazy 3D module and mesh worker after the update", async () => {
    const { w, v2 } = await twoTabs();
    expect(await cacheNames(w)).toContain("platform-shell-60-old");
    w.net.calls.length = 0;
    expect(await (await v2.request(SCOPE + "assets/BodyScene-Old11111Body.js", { tab: "tab-1" }))!.text()).toBe("60-old:assets/BodyScene-Old11111Body.js");
    expect(await (await v2.request(SCOPE + "assets/anatomy.worker-Old11111Work.js", { tab: "tab-1" }))!.text()).toBe("60-old:assets/anatomy.worker-Old11111Work.js");
    expect(w.net.calls).toHaveLength(0); // never asked GitHub Pages for a hash it no longer has
  });

  test("once the last old tab is gone, the next page load clears the old release", async () => {
    const { w, v2 } = await twoTabs();
    close(w, "tab-1");
    await v2.request(SCOPE, { mode: "navigate", tab: "tab-3" });
    const names = await cacheNames(w);
    expect(names.filter((n) => n.includes("60-old"))).toEqual([]);
    expect(names).toContain("platform-shell-61-new");
    const tabs = (await (await w.caches.open("platform-meta")).keys()).map((k) => k.url.split("/").pop());
    expect(tabs.sort()).toEqual(["tab-2b", "tab-3"]); // closed tabs are forgotten too
  });

  test("an old tab that reloads moves to the new release and stops holding the old one", async () => {
    const { w, v2 } = await twoTabs();
    w.tabs.splice(w.tabs.indexOf("tab-1"), 1, "tab-1b");
    await v2.request(SCOPE, { mode: "navigate", tab: "tab-1b" });
    expect((await cacheNames(w)).filter((n) => n.includes("60-old"))).toEqual([]);
  });

  test("a tab the worker knows nothing about (opened before it, a hard reload, an untagged page) keeps older releases", async () => {
    const { w, v1 } = await firstRelease();
    open(w, "mystery-tab"); // never navigated through the worker
    const v2 = deploy(w, "61-new", NEW, ACTIVE);
    await installBehind(v1, v2);
    await activate(v1, v2);
    expect(await cacheNames(w)).toContain("platform-shell-60-old");
    w.net.routes.set(SCOPE + "plain", () => new Response("<html>no release tag</html>"));
    open(w, "untagged");
    await v2.request(SCOPE + "plain", { mode: "navigate", tab: "untagged" });
    close(w, "mystery-tab");
    await v2.request(SCOPE, { mode: "navigate", tab: "fresh" });
    expect(await tabRelease(w, "untagged")).toBeUndefined();
    expect(await cacheNames(w)).toContain("platform-shell-60-old"); // the untagged tab is still open
    close(w, "untagged");
    await v2.request(SCOPE, { mode: "navigate", tab: "fresh" });
    expect((await cacheNames(w)).filter((n) => n.includes("60-old"))).toEqual([]);
  });

  test("offline, a new page opens the newest release's shell even while an older one is kept", async () => {
    const { w, v2 } = await twoTabs();
    w.net.online = false;
    open(w, "tab-4", "tab-5");
    expect(await (await v2.request(SCOPE + "?from=home", { mode: "navigate", tab: "tab-4" }))!.text()).toContain("61-new:./");
    expect(await (await v2.request(SCOPE + "index.html", { mode: "navigate", tab: "tab-5" }))!.text()).toContain("61-new:index.html");
    expect(await tabRelease(w, "tab-4")).toBe("61-new"); // an offline page is pinned to the release it came from too
  });

  test("if tidying fails, the worker keeps everything and still activates", async () => {
    const { w, v1 } = await firstRelease();
    const v2 = deploy(w, "61-new", NEW, ACTIVE);
    v2.self.clients.matchAll.mockRejectedValue(new Error("no clients API"));
    await installBehind(v1, v2);
    await expect(activate(v1, v2)).resolves.toBeUndefined();
    expect(await cacheNames(w)).toContain("platform-shell-60-old");
    expect(v2.self.clients.claim).toHaveBeenCalled();
  });

  /* Regression (Codex review 2, finding 1): the old worker's tidying treated the waiting release as retired. */
  test("a waiting update keeps its precache through navigations the old worker handles, then activates with all of it", async () => {
    const { w, v1 } = await firstRelease();
    open(w, "tab-1");
    await v1.request(SCOPE, { mode: "navigate", tab: "tab-1" });
    const v2 = deploy(w, "61-new", NEW, ACTIVE);
    await installBehind(v1, v2);
    const shell = async () => (await (await w.caches.open("platform-shell-61-new")).keys()).map((k) => k.url).filter((u) => !u.includes("/__platform/")).sort();
    const precached = NEW.map((f) => new URL(f, SCOPE).href).sort();
    expect(await shell()).toEqual(precached);

    /* the update bar is showing; John keeps using the old release: a reload, a new tab, a tab closing */
    w.tabs.splice(w.tabs.indexOf("tab-1"), 1, "tab-1b");
    await v1.request(SCOPE, { mode: "navigate", tab: "tab-1b" });
    open(w, "tab-2");
    await v1.request(SCOPE + "?strava=connected", { mode: "navigate", tab: "tab-2" });
    close(w, "tab-2");
    await v1.request(SCOPE, { mode: "navigate", tab: "tab-3" });
    expect(await cacheNames(w)).toContain("platform-shell-61-new");
    expect(await shell()).toEqual(precached);

    /* he taps Update; then the phone goes offline: everything v2 promised is there */
    await activate(v1, v2);
    w.net.online = false;
    w.tabs.splice(0, w.tabs.length, "tab-4");
    expect(await (await v2.request(SCOPE, { mode: "navigate", tab: "tab-4" }))!.text()).toContain("61-new:./");
    w.net.calls.length = 0;
    for (const f of NEW.filter((x) => x.startsWith("assets/"))) expect(await (await v2.request(SCOPE + f, { tab: "tab-4" }))!.text()).toBe("61-new:" + f);
    expect(w.net.calls).toHaveLength(0);
    expect((await cacheNames(w)).filter((n) => n.includes("60-old"))).toEqual([]); // and the old release is gone
  });

  test("an installing worker's precache is safe from tidying too", async () => {
    const { w, v1 } = await firstRelease();
    await w.caches.open("platform-shell-61-new"); // v2 has started installing
    v1.self.registration.installing = {};
    open(w, "tab-1");
    await v1.request(SCOPE, { mode: "navigate", tab: "tab-1" });
    expect(await cacheNames(w)).toContain("platform-shell-61-new");
  });

  /* Regression (Codex review 2, finding 2): a tab was pinned to the release of the worker that fetched its
   * page, not the release the page was, so its files could be deleted while it still ran them. */
  test("network-first pages load newer releases across three deploys, and each tab keeps the files of the release it runs", async () => {
    const V3 = files("Thr33333");
    const { w, v1 } = await firstRelease();
    open(w, "tab-A");
    await v1.request(SCOPE, { mode: "navigate", tab: "tab-A" });
    expect(await tabRelease(w, "tab-A")).toBe("60-old");

    /* deploy 2: tab A reloads before the new worker is even installed, so the old worker hands it 61-new */
    deploy(w, "61-new", NEW, ACTIVE);
    w.tabs.splice(w.tabs.indexOf("tab-A"), 1, "tab-A2");
    const page = await v1.request(SCOPE, { mode: "navigate", tab: "tab-A2" });
    expect(await page!.text()).toContain("61-new:./");
    expect(await tabRelease(w, "tab-A2")).toBe("61-new");
    for (const f of NEW.filter((x) => x.startsWith("assets/"))) await v1.request(SCOPE + f, { tab: "tab-A2" }); // its entry, 3D module, mesh worker
    expect(await cacheNames(w)).toContain("platform-assets-61-new");
    /* the newer page copy is kept with its own release, so the old worker offline still opens its own shell */
    expect(await (await (await w.caches.open("platform-runtime-61-new")).match(SCOPE))!.text()).toContain("61-new");
    expect(await (await (await w.caches.open("platform-runtime-60-old")).match(SCOPE))!.text()).toContain("60-old:./");

    /* deploy 3, which a second tab installs and updates to; tab A is still running 61-new */
    const v3 = deploy(w, "62-third", V3, ACTIVE);
    await installBehind(v1, v3);
    open(w, "tab-B");
    await v1.request(SCOPE, { mode: "navigate", tab: "tab-B" });
    await activate(v1, v3);
    w.tabs.splice(w.tabs.indexOf("tab-B"), 1, "tab-B2");
    await v3.request(SCOPE, { mode: "navigate", tab: "tab-B2" });
    expect(await tabRelease(w, "tab-B2")).toBe("62-third");

    /* nobody runs 60-old, but 61-new never precached here, so 60-old stays while tab A runs 61-new */
    const names = await cacheNames(w);
    expect(names).toContain("platform-shell-60-old");
    expect(names).toContain("platform-assets-61-new");
    w.net.calls.length = 0;
    for (const f of ["assets/BodyScene-New22222Body.js", "assets/anatomy.worker-New22222Work.js"]) {
      expect(await (await v3.request(SCOPE + f, { tab: "tab-A2" }))!.text()).toBe("61-new:" + f); // GitHub Pages no longer has it
    }
    expect(w.net.calls).toHaveLength(0);

    /* tab A closes: the next page load clears 61-new and keeps only what the open tabs run */
    close(w, "tab-A2");
    await v3.request(SCOPE, { mode: "navigate", tab: "tab-C" });
    expect((await cacheNames(w)).filter((n) => /^platform-(shell|runtime|assets)-/.test(n)).sort()).toEqual(["platform-runtime-62-third", "platform-shell-62-third"]);
  });

  /* Regression (Codex review 3, P2): a cache hit was served from whichever release stored it, so a file
   * unchanged between two deploys lived only in the older release's cache and went when that release did. */
  test("a file unchanged between releases, served from the older release's cache, stays for the tab running the newer one", async () => {
    const SHARED = "assets/BodyScene-Same9999Body.js"; // the 3D module did not change in deploy 2
    const V1 = [...OLD.filter((f) => !f.startsWith("assets/BodyScene-")), SHARED];
    const V2 = [...NEW.filter((f) => !f.startsWith("assets/BodyScene-")), SHARED];
    const V3 = files("Thr33333"); // deploy 3 changes it
    const w = world();
    const v1 = deploy(w, "60-old", V1, null);
    await v1.lifecycle("install");
    await v1.lifecycle("activate");
    open(w, "tab-A");
    await v1.request(SCOPE, { mode: "navigate", tab: "tab-A" });

    /* deploy 2's page arrives through v1 before v2's worker installs; its lazy import hits v1's precache */
    deploy(w, "61-new", V2, ACTIVE);
    w.tabs.splice(w.tabs.indexOf("tab-A"), 1, "tab-A2");
    await v1.request(SCOPE, { mode: "navigate", tab: "tab-A2" });
    expect(await tabRelease(w, "tab-A2")).toBe("61-new");
    w.net.calls.length = 0;
    expect(await (await v1.request(SCOPE + SHARED, { tab: "tab-A2" }))!.text()).toBe("60-old:" + SHARED);
    expect(w.net.calls).toHaveLength(0); // still a cache hit, no network
    expect(await (await w.caches.open("platform-assets-61-new")).match(SCOPE + SHARED)).toBeTruthy();

    /* deploy 3 installs and activates from another tab */
    const v3 = deploy(w, "62-third", V3, ACTIVE);
    await installBehind(v1, v3);
    open(w, "tab-B");
    await activate(v1, v3);
    await v3.request(SCOPE, { mode: "navigate", tab: "tab-B" });

    /* tab A2 imports the module again (GitHub Pages no longer has it): still there, not a 404 */
    w.net.calls.length = 0;
    const again = await v3.request(SCOPE + SHARED, { tab: "tab-A2" });
    expect(again!.status).toBe(200);
    expect(await again!.text()).toBe("60-old:" + SHARED);
    expect(w.net.calls).toHaveLength(0);

    /* tab A2 closes: nothing holds 60-old or 61-new any more */
    close(w, "tab-A2");
    await v3.request(SCOPE, { mode: "navigate", tab: "tab-C" });
    expect((await cacheNames(w)).filter((n) => /-(60-old|61-new)$/.test(n))).toEqual([]);
  });

  /* Regression (Codex review 4, P2): copying on a cache hit can't keep a file the tab has not asked for yet.
   * 61-new's page came through 60-old's worker and its own worker never installed, so the unchanged lazy
   * module existed only in 60-old's precache; retiring 60-old 404'd the tab's first import. */
  const sharedModule = async () => {
    const SHARED = "assets/BodyScene-Same9999Body.js"; // the 3D module did not change in deploy 2
    const V1 = [...OLD.filter((f) => !f.startsWith("assets/BodyScene-")), SHARED];
    const V2 = [...NEW.filter((f) => !f.startsWith("assets/BodyScene-")), SHARED];
    const w = world();
    const v1 = deploy(w, "60-old", V1, null);
    await v1.lifecycle("install");
    await v1.lifecycle("activate");
    open(w, "tab-A");
    await v1.request(SCOPE, { mode: "navigate", tab: "tab-A" });
    /* deploy 2's page arrives through v1 before v2's worker installs; the tab has not opened Train yet */
    const v2 = deploy(w, "61-new", V2, ACTIVE);
    w.tabs.splice(w.tabs.indexOf("tab-A"), 1, "tab-A2");
    await v1.request(SCOPE, { mode: "navigate", tab: "tab-A2" });
    expect(await tabRelease(w, "tab-A2")).toBe("61-new");
    return { w, v1, v2, SHARED, V2 };
  };
  const deployThird = async (w: World, v1: ReturnType<typeof loadSW>) => {
    const v3 = deploy(w, "62-third", files("Thr33333"), ACTIVE); // deploy 3 changes the module
    await installBehind(v1, v3);
    open(w, "tab-B");
    await activate(v1, v3);
    await v3.request(SCOPE, { mode: "navigate", tab: "tab-B" });
    return v3;
  };

  test("a lazy module shared with an older release stays for a tab that has not requested it yet", async () => {
    const { w, v1, SHARED } = await sharedModule();
    expect(await (await w.caches.open("platform-assets-61-new")).match(SCOPE + SHARED)).toBeUndefined(); // never requested
    const v3 = await deployThird(w, v1);
    expect(await cacheNames(w)).toContain("platform-shell-60-old");

    /* tab A2's first import of the module: from cache, not a 404 from GitHub Pages */
    w.net.calls.length = 0;
    const first = await v3.request(SCOPE + SHARED, { tab: "tab-A2" });
    expect(first!.status).toBe(200);
    expect(await first!.text()).toBe("60-old:" + SHARED);
    expect(w.net.calls).toHaveLength(0);

    close(w, "tab-A2");
    await v3.request(SCOPE, { mode: "navigate", tab: "tab-C" });
    expect((await cacheNames(w)).filter((n) => /-(60-old|61-new)$/.test(n))).toEqual([]);
  });

  test("once the tab's own release has precached, older releases can go and its first import comes from that precache", async () => {
    const { w, v1, v2, SHARED } = await sharedModule();
    await installBehind(v1, v2); // 61-new's worker installs (and is then superseded by deploy 3 while waiting)
    v1.self.registration.waiting = null;
    const v3 = await deployThird(w, v1);
    const names = await cacheNames(w);
    expect(names.filter((n) => n.includes("60-old"))).toEqual([]);
    expect(names).toContain("platform-shell-61-new");
    w.net.calls.length = 0;
    const first = await v3.request(SCOPE + SHARED, { tab: "tab-A2" });
    expect(first!.status).toBe(200);
    expect(await first!.text()).toBe("61-new:" + SHARED);
    expect(w.net.calls).toHaveLength(0);
  });

  test("a precache left half-done by a failed install does not count as the tab's own", async () => {
    const { w, v1, v2, SHARED, V2 } = await sharedModule();
    w.net.routes.set(new URL(V2[2], SCOPE).href, () => new Response("", { status: 500 }));
    v1.self.registration.installing = {};
    await expect(v2.lifecycle("install")).rejects.toThrow();
    v1.self.registration.installing = null;
    expect(await cacheNames(w)).toContain("platform-shell-61-new"); // the empty cache the install opened
    const v3 = await deployThird(w, v1);
    expect(await cacheNames(w)).toContain("platform-shell-60-old");
    w.net.calls.length = 0;
    expect((await v3.request(SCOPE + SHARED, { tab: "tab-A2" }))!.status).toBe(200);
    expect(w.net.calls).toHaveLength(0);
  });

  test("a release whose worker installs while tidying runs is handled either way", async () => {
    const { w, v1, v2, SHARED, V2 } = await sharedModule();
    const v3 = deploy(w, "62-third", files("Thr33333"), ACTIVE);
    await installBehind(v1, v3);
    open(w, "tab-B");
    await v1.request(SCOPE, { mode: "navigate", tab: "tab-B" }); // every open tab is known, so tidying gets that far
    v1.self.registration.waiting = null;
    /* forced overlap: 61-new's install finishes between tidy's installing/waiting check and its precache check */
    let raced = false;
    const realHas = w.caches.has.bind(w.caches);
    w.caches.has = async (name: string) => {
      if (name === "platform-shell-61-new" && !raced) {
        raced = true;
        for (const f of V2) w.net.routes.set(new URL(f, SCOPE).href, () => new Response("61-new:" + f));
        await v2.lifecycle("install");
      }
      return realHas(name);
    };
    await v3.lifecycle("activate");
    w.caches.has = realHas;
    expect(raced).toBe(true);
    expect((await cacheNames(w)).filter((n) => n.includes("60-old"))).toEqual([]); // complete in time: 60-old could go
    w.net.calls.length = 0;
    const first = await v3.request(SCOPE + SHARED, { tab: "tab-A2" });
    expect(first!.status).toBe(200);
    expect(w.net.calls).toHaveLength(0);
  });

  test("a cache hit the tab's own release already keeps is not copied again", async () => {
    const { w, v1 } = await firstRelease();
    open(w, "tab-1");
    await v1.request(SCOPE, { mode: "navigate", tab: "tab-1" });
    await v1.request(SCOPE + OLD[2], { tab: "tab-1" });
    expect(await cacheNames(w)).not.toContain("platform-assets-60-old");
  });
});

describe("fetch routing", () => {
  test("never touches writes, authenticated calls, the sync document, the coach or the backend", async () => {
    const sw = built();
    await sw.lifecycle("install");
    const left = [
      await sw.request(SCOPE + "index.html", { method: "POST" }),
      await sw.request(SCOPE + "icon-180.png", { headers: { Authorization: "Bearer secret" } }),
      await sw.request("https://the-platform-api.jozuna.workers.dev/state"),
      await sw.request("https://the-platform-api.jozuna.workers.dev/ai/today", { method: "POST" }),
      await sw.request("https://the-platform-api.jozuna.workers.dev/strava/activities?days=400"),
      await sw.request(SCOPE + "state"),
      await sw.request(SCOPE + "ai/suggest"),
      await sw.request(SCOPE + "version.json?t=1"),
      await sw.request(SCOPE + "sw.js"),
      await sw.request("https://example.test/elsewhere/page.html"),
      await sw.request(SCOPE + "data.json", { cache: "no-store" }),
    ];
    expect(left).toEqual(left.map(() => null));
  });
  test("a same-origin /state response is never stored, even if something routes it", async () => {
    const sw = built();
    sw.route(SCOPE + "state", "{\"secret\":1}");
    expect(await sw.request(SCOPE + "state")).toBeNull();
    for (const name of await sw.caches.keys()) {
      const keys = (await (await sw.caches.open(name)).keys()).map((k) => k.url);
      expect(keys.some((u) => u.endsWith("/state"))).toBe(false);
    }
  });

  test("pages are network first and refresh the cached copy", async () => {
    const sw = built();
    await sw.lifecycle("install");
    sw.route(SCOPE, "<html>v62</html>");
    const res = await sw.request(SCOPE, { mode: "navigate" });
    expect(await res!.text()).toBe("<html>v62</html>");
    sw.net.online = false;
    expect(await (await sw.request(SCOPE, { mode: "navigate" }))!.text()).toBe("<html>v62</html>");
  });
  test("offline, any page in scope (with a query string too) opens the cached app shell", async () => {
    const sw = built();
    await sw.lifecycle("install");
    sw.net.online = false;
    expect(await (await sw.request(SCOPE + "?strava=connected", { mode: "navigate" }))!.text()).toBe("file:./");
    expect(await (await sw.request(SCOPE + "index.html", { mode: "navigate" }))!.text()).toBe("file:index.html");
  });
  test("offline with nothing cached shows a small offline page instead of a browser error", async () => {
    const sw = loadSW({ online: false });
    const res = await sw.request(SCOPE, { mode: "navigate" });
    expect(res!.status).toBe(503);
    expect(await res!.text()).toContain("offline");
  });
  test("a page answered with an error status is passed through, not swapped for the cache", async () => {
    const sw = built();
    await sw.lifecycle("install");
    const res = await sw.request(SCOPE + "missing", { mode: "navigate" });
    expect(res!.status).toBe(404);
  });

  test("hashed build files come from the cache without touching the network", async () => {
    const sw = built();
    await sw.lifecycle("install");
    sw.net.calls.length = 0;
    const res = await sw.request(SCOPE + "assets/index-AbCdEf12.js");
    expect(await res!.text()).toBe("file:assets/index-AbCdEf12.js");
    expect(sw.net.calls).toHaveLength(0);
  });
  test("an uncached hashed file is fetched once, then served from the cache", async () => {
    const sw = built();
    await sw.lifecycle("install");
    sw.route(SCOPE + "assets/Lazy-Zz99Yy88.js", "lazy");
    sw.net.calls.length = 0;
    expect(await (await sw.request(SCOPE + "assets/Lazy-Zz99Yy88.js"))!.text()).toBe("lazy");
    expect(await (await sw.request(SCOPE + "assets/Lazy-Zz99Yy88.js"))!.text()).toBe("lazy");
    expect(sw.net.calls).toHaveLength(1);
  });
  test("other files are network first with the cache as an offline fallback", async () => {
    const sw = built();
    await sw.lifecycle("install");
    sw.route(SCOPE + "icon-180.png", "new icon");
    expect(await (await sw.request(SCOPE + "icon-180.png"))!.text()).toBe("new icon");
    sw.net.online = false;
    expect(await (await sw.request(SCOPE + "icon-180.png"))!.text()).toBe("new icon");
    await expect(sw.request(SCOPE + "never-seen.png")).rejects.toThrow();
  });
  test("responses marked no-store or private are not cached", async () => {
    const sw = built();
    sw.route(SCOPE + "private.json", "mine", { headers: { "Cache-Control": "private, max-age=0" } });
    sw.route(SCOPE + "nostore.json", "nope", { headers: { "Cache-Control": "no-store" } });
    await sw.request(SCOPE + "private.json");
    await sw.request(SCOPE + "nostore.json");
    expect(await sw.caches.match(SCOPE + "private.json")).toBeUndefined();
    expect(await sw.caches.match(SCOPE + "nostore.json")).toBeUndefined();
  });
  test("webfonts are stale-while-revalidate, so type renders offline after the first visit", async () => {
    const sw = built();
    const css = "https://api.fontshare.com/v2/css?f[]=satoshi@400&display=swap";
    const woff = "https://cdn.fontshare.com/wf/satoshi.woff2";
    sw.route(css, "@font-face{}");
    sw.route(woff, "font bytes");
    expect(await (await sw.request(css))!.text()).toBe("@font-face{}");
    expect(await (await sw.request(woff))!.text()).toBe("font bytes");
    sw.route(woff, "newer bytes");
    sw.net.calls.length = 0;
    expect(await (await sw.request(woff))!.text()).toBe("font bytes"); // served from cache…
    expect(sw.net.calls.map((r) => r.url)).toEqual([woff]); // …and refreshed behind the scenes
    expect(await (await sw.caches.match(woff))!.text()).toBe("newer bytes");
    sw.net.online = false;
    expect(await (await sw.request(css))!.text()).toBe("@font-face{}");
  });
  test("works the same from a root deployment", async () => {
    const scope = "https://example.test/";
    const sw = built({ scope });
    await sw.lifecycle("install");
    expect(await sw.caches.match(scope + "index.html")).toBeTruthy();
    sw.net.online = false;
    expect(await (await sw.request(scope + "anything", { mode: "navigate" }))!.text()).toBe("file:index.html");
    expect(await (await sw.request(scope, { mode: "navigate" }))!.text()).toBe("file:./");
    expect(await (await sw.request(scope + "assets/index-AbCdEf12.js"))!.text()).toBe("file:assets/index-AbCdEf12.js");
  });
});

describe("build manifest for sw.js", () => {
  test("tags the page with its release in the exact form sw.js reads", () => {
    const page = markRelease("<html><head><meta charset=\"utf-8\"></head><body></body></html>", "61-abc12");
    expect(page).toContain('<meta name="platform-release" content="61-abc12">\n</head>');
    const tag = SW.match(/^const RELEASE_TAG = \/(.+)\/;$/m)![1];
    expect(new RegExp(tag).exec(page)![1]).toBe("61-abc12");
    expect(() => markRelease(page, "62-x")).toThrow(/already tagged/);
    expect(() => markRelease("<html></html>", "61-abc")).toThrow(/no <\/head>/);
    expect(() => markRelease("<html><head></head></html>", 'x" onload="y')).toThrow(/bad release/);
  });
  test("lists the shell and every asset, and nothing that must stay live", () => {
    const list = precacheList(["index.html", "assets/a-12345678.js", "assets/a-12345678.js.map", "sw.js", "version.json", "design-playbook.html", "favicon.ico", "assets/a-12345678.js"]);
    expect(list).toEqual(["./", "assets/a-12345678.js", "favicon.ico", "index.html"]);
  });
  test("the version changes when any shipped file does", () => {
    const a = buildVersion(61, ["assets/a-1.js"]), b = buildVersion(61, ["assets/a-2.js"]);
    expect(a).toMatch(/^61-[0-9a-z]+$/);
    expect(a).not.toBe(b);
    expect(buildVersion(61, ["assets/a-1.js"])).toBe(a);
  });
  test("injects exactly once, and refuses a sw.js without (or with two) placeholders", () => {
    expect(BUILT).toContain('const BUILD = {"version":"61-test","files":[');
    expect(BUILT).not.toContain('version: "classic"');
    expect(() => injectBuild("self.x = 1;", { version: "v", files: [] })).toThrow(/exactly one/);
    const twice = SW + "\nconst BUILD = { version: \"x\", files: [] }; // @platform-build\n";
    expect(() => injectBuild(twice, { version: "v", files: [] })).toThrow(/found 2/);
  });
});

describe("manifest, favicon and index.html", () => {
  test("the manifest is valid and its icons exist", () => {
    const m = JSON.parse(read("manifest.webmanifest"));
    expect(m.display).toBe("standalone");
    expect(m.start_url).toBe("./");
    expect(m.scope).toBe("./");
    for (const icon of m.icons) expect(existsSync(root(icon.src))).toBe(true);
  });
  test("favicon.ico is a real icon file with a 32px image", () => {
    const ico = readFileSync(root("favicon.ico"));
    expect(ico.readUInt16LE(0)).toBe(0);
    expect(ico.readUInt16LE(2)).toBe(1);
    const count = ico.readUInt16LE(4);
    expect(count).toBeGreaterThanOrEqual(1);
    const sizes = Array.from({ length: count }, (_, i) => ico[6 + i * 16] || 256);
    expect(sizes).toContain(32);
    for (let i = 0; i < count; i++) {
      const size = ico.readUInt32LE(6 + i * 16 + 8), offset = ico.readUInt32LE(6 + i * 16 + 12);
      expect(offset + size).toBeLessThanOrEqual(ico.length);
      expect(ico.subarray(offset, offset + 4).toString("latin1")).toBe("\x89PNG");
    }
  });
  test("favicon.svg is a standalone SVG", () => {
    const svg = read("favicon.svg");
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 \d+ \d+"/);
    expect(svg.trim().endsWith("</svg>")).toBe(true);
  });
  test("icon links follow the base, for /the-platform/ and for root hosting", () => {
    expect(headLinks("/the-platform/")).toContain('<link rel="icon" href="/the-platform/favicon.ico" sizes="32x32">');
    expect(headLinks("/the-platform/")).toContain('href="/the-platform/favicon.svg" type="image/svg+xml"');
    expect(headLinks("/")).toContain('<link rel="icon" href="/favicon.ico" sizes="32x32">');
    expect(headLinks("/")).toContain('<link rel="manifest" href="/manifest.webmanifest">');
  });
  test("the classic root page declares its own (relative) icons, so nothing asks for the domain's /favicon.ico", () => {
    const html = read("index.html");
    expect(html).toContain('<link rel="icon" href="favicon.svg" type="image/svg+xml">');
    expect(html).toContain('<link rel="icon" href="favicon.ico" sizes="32x32">');
    expect(html).toContain('<script src="app.js?v=52"></script>'); // the classic app still boots as before
  });
  const html = read("src/index.html");
  test("pinch-zoom is allowed", () => {
    const viewport = html.match(/<meta name="viewport" content="([^"]+)"/)![1];
    expect(viewport).not.toMatch(/maximum-scale|user-scalable/);
    expect(viewport).toContain("viewport-fit=cover");
  });
  test("webfonts don't block the first paint and have a no-script fallback", () => {
    const sheets = [...html.matchAll(/<link rel="stylesheet"[^>]*>/g)].map((m) => m[0]);
    expect(sheets.length).toBeGreaterThan(0);
    const blocking = sheets.filter((s) => !/media="print" onload="this\.media='all'"/.test(s));
    expect(html.slice(html.indexOf("<noscript>"))).toContain(blocking[0] ?? "<noscript>"); // the only plain one is inside <noscript>
    expect(blocking.length).toBeLessThanOrEqual(1);
  });
  test("the inline script applies saved Light mode to the page, address bar and status bar before first paint", () => {
    const script = html.match(/<script>([\s\S]*?)<\/script>/)![1];
    const run = (saved: string | null) => {
      const metas: Record<string, string> = { "theme-color": "#05070C", "apple-mobile-web-app-status-bar-style": "black-translucent" };
      const document = {
        documentElement: { dataset: {} as Record<string, string> },
        querySelector: (sel: string) => { const name = sel.match(/name="([^"]+)"/)![1]; return { setAttribute: (_: string, v: string) => { metas[name] = v; } }; },
      };
      vm.runInNewContext(script, { document, localStorage: { getItem: () => saved } });
      return { theme: document.documentElement.dataset.theme, metas };
    };
    const light = run("light");
    expect(light.theme).toBe("light");
    expect(light.metas["theme-color"]).toBe(THEME_META.light.themeColor);
    expect(light.metas["apple-mobile-web-app-status-bar-style"]).toBe(THEME_META.light.statusBar);
    const dark = run(null);
    expect(dark.theme).toBeUndefined();
    expect(dark.metas["theme-color"]).toBe(THEME_META.dark.themeColor);
    expect(html).toContain(`<meta name="theme-color" content="${THEME_META.dark.themeColor}">`);
    expect(html).toContain(`<meta name="apple-mobile-web-app-status-bar-style" content="${THEME_META.dark.statusBar}">`);
  });
  test("main.tsx registers the worker instead of unregistering every worker on boot", () => {
    const main = read("src/main.tsx");
    expect(main).not.toMatch(/unregister/);
    expect(main).toContain("pwa.register()");
  });
});

/* ---------- the page side: registration and the update hand-off ---------- */
function fakeContainer(opts: { controller?: boolean; waiting?: boolean; fail?: boolean } = {}) {
  const container = new EventTarget() as EventTarget & Record<string, any>;
  const reg = new EventTarget() as EventTarget & Record<string, any>;
  const posted: unknown[] = [];
  reg.waiting = opts.waiting ? { postMessage: (m: unknown) => posted.push(m) } : null;
  reg.installing = null;
  reg.update = vi.fn(async () => {});
  container.controller = opts.controller ? {} : null;
  container.register = vi.fn(async () => { if (opts.fail) throw new Error("blocked"); return reg; });
  return { container, reg, posted };
}

describe("service worker registration", () => {
  test("registers sw.js from the base with the base as scope", async () => {
    const { container } = fakeContainer();
    const pwa = createPwa({ sw: container as never, base: "/the-platform/", reload: vi.fn(), setTimeout: vi.fn() });
    await pwa.register();
    expect(container.register).toHaveBeenCalledWith("/the-platform/sw.js", { scope: "/the-platform/" });
  });
  test("does nothing without service worker support, and survives a blocked registration", async () => {
    expect(await createPwa({ sw: undefined, base: "/", reload: vi.fn(), setTimeout: vi.fn() }).register()).toBeNull();
    const { container } = fakeContainer({ fail: true });
    expect(await createPwa({ sw: container as never, base: "/", reload: vi.fn(), setTimeout: vi.fn() }).register()).toBeNull();
  });
  test("a waiting worker on first install is not an update; behind an existing one it is", async () => {
    swWaiting.set(false);
    const first = fakeContainer({ waiting: true, controller: false });
    await createPwa({ sw: first.container as never, base: "/", reload: vi.fn(), setTimeout: vi.fn() }).register();
    expect(swWaiting.get()).toBe(false);
    const later = fakeContainer({ waiting: true, controller: true });
    await createPwa({ sw: later.container as never, base: "/", reload: vi.fn(), setTimeout: vi.fn() }).register();
    expect(swWaiting.get()).toBe(true);
    swWaiting.set(false);
  });
  test("a worker found later is offered once it finishes installing", async () => {
    swWaiting.set(false);
    const { container, reg } = fakeContainer({ controller: true });
    await createPwa({ sw: container as never, base: "/", reload: vi.fn(), setTimeout: vi.fn() }).register();
    const installing = new EventTarget() as EventTarget & Record<string, any>;
    installing.state = "installing";
    reg.installing = installing;
    reg.dispatchEvent(new Event("updatefound"));
    expect(swWaiting.get()).toBe(false);
    reg.waiting = installing;
    installing.state = "installed";
    installing.dispatchEvent(new Event("statechange"));
    expect(swWaiting.get()).toBe(true);
    swWaiting.set(false);
  });
  test("Update hands control to the waiting worker and reloads once it takes over, never before", async () => {
    const { container, posted } = fakeContainer({ waiting: true, controller: true });
    const reload = vi.fn(), timers: [() => void, number][] = [];
    const pwa = createPwa({ sw: container as never, base: "/", reload, setTimeout: (fn, ms) => timers.push([fn, ms]) });
    await pwa.register();
    container.dispatchEvent(new Event("controllerchange")); // e.g. another tab's update: no reload mid-workout
    expect(reload).not.toHaveBeenCalled();
    pwa.apply();
    expect(posted).toEqual([{ type: "SKIP_WAITING" }]);
    expect(reload).not.toHaveBeenCalled();
    container.dispatchEvent(new Event("controllerchange"));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(timers[0][1]).toBe(RELOAD_FALLBACK_MS);
    timers[0][0](); // the fallback timer after the reload already started does nothing more
    expect(reload).toHaveBeenCalledTimes(1);
  });
  test("Update without a waiting worker just reloads; check() asks the browser for a new sw.js", async () => {
    const { container, reg } = fakeContainer({ controller: true });
    const reload = vi.fn();
    const pwa = createPwa({ sw: container as never, base: "/", reload, setTimeout: vi.fn() });
    await pwa.register();
    await pwa.check();
    expect(reg.update).toHaveBeenCalled();
    pwa.apply();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

/* ---------- the real build ---------- */
describe("production build", () => {
  const out = mkdtempSync(join(tmpdir(), "platform-build-"));
  afterAll(() => rmSync(out, { recursive: true, force: true }));
  test("ships favicons, a worker that precaches every built file, and early icon links", async () => {
    const { build } = await import("vite");
    await build({ configFile: new URL("../vite.config.mts", import.meta.url).pathname, logLevel: "silent", build: { outDir: out, emptyOutDir: true } });
    const files = readdirSync(out, { recursive: true }).map(String);
    for (const f of ["favicon.ico", "favicon.svg", "sw.js", "manifest.webmanifest", "version.json", "icon-180.png", "index.html"]) expect(files).toContain(f);

    const sw = readFileSync(join(out, "sw.js"), "utf8");
    const buildLine = sw.match(/^const BUILD = (\{.*\}); \/\/ @platform-build \(generated\)$/m);
    expect(buildLine).toBeTruthy();
    const manifest = JSON.parse(buildLine![1]) as { version: string; files: string[] };
    expect(manifest.version).toMatch(/^\d+-[0-9a-z]+$/);
    const assets = files.filter((f) => f.startsWith("assets/") && !f.endsWith(".map")).map((f) => f.replace(/\\/g, "/"));
    expect(assets.length).toBeGreaterThan(3);
    for (const a of assets) expect(manifest.files).toContain(a);
    for (const f of manifest.files.filter((x) => x !== "./")) expect(existsSync(join(out, f))).toBe(true);
    expect(manifest.files).not.toContain("sw.js");
    expect(manifest.files).not.toContain("version.json");

    const html = readFileSync(join(out, "index.html"), "utf8");
    expect(html).toContain(`<meta name="platform-release" content="${manifest.version}">`); // the page says which release it is
    const icon = html.indexOf('rel="icon" href="/the-platform/favicon.ico"');
    expect(icon).toBeGreaterThan(0);
    expect(icon).toBeLessThan(html.indexOf("<link rel=\"stylesheet\""));
    expect(icon).toBeLessThan(html.indexOf("<script"));
    expect(html).toContain('<link rel="icon" href="/the-platform/favicon.svg" type="image/svg+xml">');
    expect(html).toMatch(/<meta charset="utf-8">\s*<meta name="viewport"/); // charset still first
    expect(JSON.parse(readFileSync(join(out, "manifest.webmanifest"), "utf8")).theme_color).toBe("#05070C");
  }, 60000);
});
