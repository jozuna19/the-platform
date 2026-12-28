/* The Platform: offline service worker.
 *
 * - Pages (navigations): network first, so a deploy shows up on the next load; offline, the cached app shell.
 * - Content-hashed build files (assets/name-HASH.js|css|...): cache first. They never change under a name.
 * - Other same-origin files (icons, manifest, the classic app's scripts): network first, cache as fallback.
 * - Webfonts (Fontshare): stale-while-revalidate, so type still renders offline after the first visit.
 * - Never cached: anything that is not a GET, anything with an Authorization header, the sync document
 *   (/state), the coach (/ai/*), the backend on its own origin, sw.js and version.json (update checks).
 *
 * Updates never pull files out from under an open tab. Tapping Update in one tab activates the new release,
 * but other tabs keep running the JavaScript they loaded, and may still ask for their old lazy chunks (the 3D
 * model, the mesh worker) that GitHub Pages no longer serves. So every cached file belongs to one release
 * (platform-shell|runtime|assets-<release>), and a release's caches are deleted as a whole once no open tab
 * is running it. The rules that keep that safe:
 * - A tab runs the release its HTML says it is (the build writes <meta name="platform-release"> into
 *   index.html), not the release of the worker that fetched it: network first means an older worker can
 *   hand a tab a newer deploy's page.
 * - A hashed file fetched at runtime is filed under the release of the tab that asked for it. One served
 *   from another release's cache (unchanged between deploys) is copied there too.
 * - A tab the worker knows nothing about (opened before this worker, a hard reload, a page with no release
 *   tag) might need anything, so nothing is deleted while it is open.
 * - Nothing is deleted while a newer worker is installing or waiting for the update bar: its precache has
 *   no tab yet, and which release it is can't be told from here. Its own activation tidies up.
 * - Nothing is deleted while a tab runs a release with no complete precache here (its page came through an
 *   older worker and its own worker never finished installing): files it has yet to ask for, like the lazy
 *   3D module, may exist only in an older release's cache, unchanged between the two deploys. A release's
 *   precache counts as complete once its install wrote the PRECACHED marker after downloading every file.
 * Tidying runs on activate and on every page load, so closed tabs stop holding releases on the next visit.
 *
 * Works from any base path: everything resolves against this file's own directory (the registration scope),
 * so it serves /the-platform/ on GitHub Pages and a root deployment alike. The build (vite.config.mts)
 * replaces the BUILD line with the release version and the app-shell file list; the copy at the repo root,
 * used by the classic app, keeps the placeholder and caches at runtime only. */
"use strict";

const BUILD = { version: "classic", files: [] }; // @platform-build

const BASE = new URL("./", self.location.href);
const PREFIX = "platform-";
const shellOf = (release) => PREFIX + "shell-" + release;     // precached at install
const runtimeOf = (release) => PREFIX + "runtime-" + release; // network copies of pages and static files
const assetsOf = (release) => PREFIX + "assets-" + release;   // hashed files fetched after install
const SHELL = shellOf(BUILD.version);
const RUNTIME = runtimeOf(BUILD.version);
const FONTS = PREFIX + "fonts";
const META = PREFIX + "meta"; // one tiny entry per open tab: which release its page is
const KEEP = [FONTS, META];
const FONT_HOSTS = ["api.fontshare.com", "cdn.fontshare.com"];
const limitOf = (name) => (name === FONTS ? 30 : name.startsWith(PREFIX + "runtime-") ? 40 : 0); // a release's assets are finite
const HASHED = /\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.(?:m?js|css|woff2?|ttf|png|jpe?g|svg|webp|avif|wasm|json)$/;
const PRIVATE = /\/state$|\/ai\//;
const RELEASE_TAG = /<meta name="platform-release" content="([\w.-]{1,64})">/;

const OFFLINE_PAGE = "<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>" +
  "<title>The Platform</title><body style='font:16px system-ui;background:#05070c;color:#e8eef8;display:grid;place-items:center;min-height:100vh;margin:0'>" +
  "<p>You're offline. Open The Platform again once you're connected.</p>";

const abs = (path) => new URL(path, BASE).href;
const TAB = abs("__platform/tab/");
const PRECACHED = abs("__platform/precached"); // written into a release's shell once all of it downloaded
const releaseOf = (name) => { const m = /^platform-(?:shell|runtime|assets)-(.+)$/.exec(name); return m ? m[1] : null; };
const keyOf = (request) => { const u = new URL(request.url); u.search = ""; u.hash = ""; return u.href; };

/* which strategy a request gets, or null to leave it to the network untouched */
function strategy(request) {
  if (request.method !== "GET") return null;
  if (request.headers.has("authorization")) return null;
  const url = new URL(request.url);
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (PRIVATE.test(url.pathname)) return null;
  if (url.origin !== BASE.origin) return FONT_HOSTS.includes(url.hostname) ? "font" : null;
  if (!url.pathname.startsWith(BASE.pathname)) return null;
  const path = url.pathname.slice(BASE.pathname.length);
  if (path === "sw.js" || path === "version.json" || path.startsWith("__platform/")) return null; // the worker's own records
  if (request.mode === "navigate") return "page";
  if (request.cache === "no-store") return null;
  if (HASHED.test(url.pathname)) return "asset";
  return "static";
}

function storable(response) {
  if (!response || !response.ok) return false;
  const cc = response.headers.get("cache-control") || "";
  return !/no-store|private/i.test(cc) && !response.headers.has("set-cookie");
}

async function put(cacheName, key, response) {
  try {
    const cache = await caches.open(cacheName);
    await cache.put(key, response);
    const limit = limitOf(cacheName);
    if (!limit) return;
    const keys = await cache.keys();
    for (let i = 0; i < keys.length - limit; i++) await cache.delete(keys[i]); // oldest first
  } catch (e) { /* quota or an uncacheable response: serving it is what matters */ }
}

/* the freshest copy this release has: what the network last gave us beats the copy precached at install */
async function current(key, options) {
  for (const name of [RUNTIME, SHELL]) {
    const hit = await (await caches.open(name)).match(key, options);
    if (hit) return hit;
  }
  return undefined;
}
/* this release first, then anything older that is still kept for an open tab */
async function stored(key, options) {
  return (await current(key, options)) || (await caches.match(key, options));
}

/* ---------- which release each open tab is running ---------- */
/* tabs whose page is still arriving: id -> promise of its release, so files the page asks for meanwhile
 * are filed correctly (lives only as long as this worker; META is the lasting record) */
const loading = new Map();

/* the release a page says it is (null for a page without the tag: the classic app, an error page) */
async function releaseIn(response) {
  try { const m = RELEASE_TAG.exec(await response.text()); return m ? m[1] : null; } catch (e) { return null; }
}
async function tabRelease(id) {
  if (!id) return null;
  if (loading.has(id)) return loading.get(id);
  try {
    const hit = await (await caches.open(META)).match(TAB + encodeURIComponent(id));
    return hit ? await hit.text() : null;
  } catch (e) { return null; }
}
async function remember(tab, release) {
  if (!tab || !release) return; // unknown: that tab keeps every release while it is open
  try { await (await caches.open(META)).put(TAB + encodeURIComponent(tab), new Response(release)); } catch (e) { /* tidying just stays cautious */ }
}

/* Delete the caches of every release no open tab is running.
 * `opening` is a tab that is loading right now and may not be listed by clients.matchAll() yet. */
async function tidy(opening) {
  const meta = await caches.open(META);
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const open = new Set(windows.map((c) => c.id));
  if (opening) open.add(opening);
  const running = new Map();
  for (const entry of await meta.keys()) {
    if (!entry.url.startsWith(TAB)) continue;
    const id = decodeURIComponent(entry.url.slice(TAB.length));
    if (!open.has(id)) { await meta.delete(entry); continue; } // that tab is closed
    const hit = await meta.match(entry);
    if (hit) running.set(id, await hit.text());
  }
  const names = await caches.keys(); // read before the check below, so a worker that starts installing after it can't lose its precache
  const reg = self.registration;
  if (reg && (reg.installing || reg.waiting)) return; // a newer release's precache has no tab yet
  if ([...open].some((id) => !running.has(id))) return; // a tab we know nothing about might need anything
  for (const release of new Set(running.values())) {
    if (release !== BUILD.version && !(await precached(release))) return; // may still need older releases' files
  }
  const pinned = new Set([BUILD.version, ...running.values()]);
  const retired = names.filter((n) => n.startsWith(PREFIX) && !KEEP.includes(n) && !pinned.has(releaseOf(n)));
  await Promise.all(retired.map((n) => caches.delete(n)));
}
/* did this release's worker finish its precache here? (caches.has first, so checking never creates a cache) */
async function precached(release) {
  const name = shellOf(release);
  return (await caches.has(name)) && !!(await (await caches.open(name)).match(PRECACHED));
}
const tidyQuietly = (opening) => tidy(opening).catch(() => { /* keeping too much is the safe failure */ });

/* ---------- strategies ---------- */
async function offlinePage(request) {
  const keys = [keyOf(request), abs("index.html"), abs("./")];
  let hit;
  for (const key of keys) if ((hit = await current(key))) return hit; // this release's own shell beats an older one
  for (const key of keys) if ((hit = await caches.match(key))) return hit;
  return new Response(OFFLINE_PAGE, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

async function page(request, event) {
  const tab = event && event.resultingClientId;
  let response, fresh = true;
  try { response = await fetch(request); } catch (err) { response = await offlinePage(request); fresh = false; }
  /* Pin the tab to the release in the HTML it actually got. Network first means this may be a newer
   * deploy than this worker, and that copy is kept with its own release, not this worker's. */
  const release = releaseIn(response.clone());
  const copy = fresh && storable(response) ? response.clone() : null;
  if (tab) loading.set(tab, release);
  const settle = (async () => {
    const r = await release;
    if (copy) await put(runtimeOf(r || BUILD.version), keyOf(request), copy);
    await remember(tab, r);
    if (loading.get(tab) === release) loading.delete(tab);
    await tidyQuietly(tab);
  })();
  if (event && event.waitUntil) event.waitUntil(settle);
  else await settle;
  return response;
}

/* is this file in one of a release's own caches? (caches.has first, so checking never creates a cache) */
async function keptBy(release, request) {
  for (const name of [shellOf(release), runtimeOf(release), assetsOf(release)]) {
    if ((await caches.has(name)) && (await (await caches.open(name)).match(request))) return true;
  }
  return false;
}

async function asset(request, event) {
  const hit = await caches.match(request);
  if (hit) {
    /* An unchanged file can be shared by two releases yet stored only by the older one. Keep a copy for the
     * tab's release too, or retiring the older release would take it from a tab that still runs it. */
    const copy = hit.clone();
    const keep = tabRelease(event && event.clientId).then(async (r) => {
      const release = r || BUILD.version;
      if (!(await keptBy(release, request))) await put(assetsOf(release), request, copy);
    }).catch(() => { /* serving it is what matters */ });
    if (event && event.waitUntil) event.waitUntil(keep);
    else await keep;
    return hit;
  }
  const response = await fetch(request);
  if (storable(response)) {
    /* filed under the release of the tab that asked, so it lives exactly as long as that release is kept.
     * A request from a dedicated worker (not a window) counts as this worker's release. */
    const copy = response.clone();
    const save = tabRelease(event && event.clientId).then((r) => put(assetsOf(r || BUILD.version), request, copy));
    if (event && event.waitUntil) event.waitUntil(save);
    else await save;
  }
  return response;
}

async function staticFile(request) {
  try {
    const response = await fetch(request);
    if (storable(response)) await put(RUNTIME, request, response.clone());
    return response;
  } catch (err) {
    const hit = (await stored(request)) || (await stored(request, { ignoreSearch: true }));
    if (hit) return hit;
    throw err;
  }
}

function font(request, event) {
  const network = fetch(request).then(async (response) => {
    if (response.ok || response.type === "opaque") await put(FONTS, request, response.clone());
    return response;
  });
  const settled = network.catch(() => undefined);
  if (event && event.waitUntil) event.waitUntil(settled);
  return caches.match(request).then((hit) => hit || network);
}

const HANDLERS = { page, asset, static: staticFile, font };

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    const files = ["./", ...BUILD.files.filter((f) => f !== "./")];
    if (BUILD.files.length) await cache.addAll(files.map((f) => new Request(abs(f), { cache: "reload" })));
    else await cache.add(new Request(abs("./"), { cache: "reload" })).catch(() => {}); // classic app: best effort
    await cache.put(PRECACHED, new Response(BUILD.version)); // only after every file arrived (see tidy)
    /* an older worker's tidying could not tell this precache from a retired one; if it went, fail the
     * install (the browser retries later) rather than wait with an empty shell */
    if (!(await caches.has(SHELL))) throw new Error("precache was removed while installing");
    /* First install, or replacing the old empty worker the classic app registered as sw.js?v=N: nothing is
     * being served by a previous version of this file, so take over now. Otherwise wait for the update bar. */
    const active = self.registration && self.registration.active;
    if (!active || /[?&]v=\d+/.test(active.scriptURL)) await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    await tidyQuietly();
    await self.clients.claim();
  })());
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const kind = strategy(event.request);
  if (kind) event.respondWith(HANDLERS[kind](event.request, event));
});
