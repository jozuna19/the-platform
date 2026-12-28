// Runs the real app scripts from index.html against the real Worker code, with a stub DOM
// and in-memory KV. APP_DIR points it at another checkout, to compare behaviour.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import worker from "../worker/src/index.js";
import { HealthStore } from "../worker/src/health.js";
import { StateStore } from "../worker/src/state.js";

const ROOT = process.env.APP_DIR || join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(ROOT, "index.html"), "utf8");
const SCRIPTS = [...html.matchAll(/<script src="([^"?]+)/g)].map((m) => [m[1], readFileSync(join(ROOT, m[1]), "utf8")]);

export const API = "https://api.test";
const TOKEN = "test-token";

// the Worker's own outbound calls (Anthropic, Strava) must never leave the test
globalThis.fetch = async () => new Response("{}", { status: 500 });

/* Durable Object storage in memory */
function objectStorage() {
  const stored = new Map();
  return {
    get: async (k) => (Array.isArray(k) ? new Map(k.map((x) => [x, stored.get(x)])) : stored.get(k)),
    put: async (entries) => Object.entries(entries).forEach(([k, v]) => stored.set(k, v)),
  };
}
const binding = (obj) => ({ idFromName: () => "john", get: () => ({ fetch: (url, init) => obj.fetch(new Request(url, init)) }) });

export function backend(initialState) {
  const kv = new Map(); // key -> { value, metadata }
  if (initialState) kv.set("state:john", { value: JSON.stringify(initialState), metadata: null });
  const PLATFORM_STATE = {
    get: async (k) => kv.get(k)?.value ?? null,
    getWithMetadata: async (k) => ({ value: kv.get(k)?.value ?? null, metadata: kv.get(k)?.metadata ?? null }),
    put: async (k, value, opts) => void kv.set(k, { value, metadata: opts?.metadata ?? null }),
    delete: async (k) => void kv.delete(k),
  };
  const env = { APP_TOKEN: TOKEN, PLATFORM_STATE };
  env.HEALTH_STORE = binding(new HealthStore({ storage: objectStorage() }, env));
  env.STATE_STORE = binding(new StateStore({ storage: objectStorage() }, env));

  const server = {
    puts: 0,
    staleReads: [], // bodies to serve for the next GET /state calls, imitating a lagging KV read
    state: () => JSON.parse(kv.get("state:john")?.value || "{}"),
    healthDoc: () => JSON.parse(kv.get("health:john")?.value || "{}"),
    raw: (k) => kv.get(k),
    async request(url, init = {}) {
      const isState = new URL(url).pathname === "/state";
      if (isState && init.method === "PUT") server.puts++;
      if (isState && (!init.method || init.method === "GET") && server.staleReads.length) {
        return new Response(server.staleReads.shift(), { status: 200 });
      }
      return worker.fetch(new Request(url, init), env);
    },
    pushHealth: (body) => server.request(API + "/health", { method: "POST", headers: { Authorization: "Bearer " + TOKEN }, body: JSON.stringify(body) }),
    put: (doc, headers = {}) => server.request(API + "/state", { method: "PUT", headers: { Authorization: "Bearer " + TOKEN, ...headers }, body: JSON.stringify(doc) }),
    get: () => server.request(API + "/state", { headers: { Authorization: "Bearer " + TOKEN } }),
  };
  return server;
}

function element(tag) {
  const listeners = {}, attrs = {}, classes = new Set();
  const el = {
    tag, value: "", innerHTML: "", textContent: "", checked: false, dataset: {}, offsetWidth: 0, files: null,
    style: { setProperty() {}, removeProperty() {} },
    classList: {
      add: (...c) => c.forEach((x) => classes.add(x)), remove: (...c) => c.forEach((x) => classes.delete(x)),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c),
    },
    setAttribute: (k, v) => (attrs[k] = String(v)), getAttribute: (k) => attrs[k] ?? null,
    addEventListener: (type, fn) => (listeners[type] ||= []).push(fn),
    // dialogs re-bind the same ids each time they open, so only the newest handler is live
    fire: (type, event = {}) => listeners[type]?.at(-1)?.call(el, { preventDefault() {}, target: el, ...event }),
    click: () => el.fire("click"),
    querySelector: () => element(), querySelectorAll: () => [], closest: () => null,
    appendChild() {}, remove() {}, focus() {}, scrollIntoView() {}, reset() {}, dispatchEvent() {},
  };
  return el;
}

export function device(server, storage = new Map()) {
  const byId = new Map(), created = [], docListeners = {}, winListeners = {};
  const timers = new Map();
  let nextTimer = 1, inFlight = 0;
  const d = { storage, online: true, errors: [], dialogs: [] };

  const $ = (id) => byId.get(id) || byId.set(id, element(id)).get(id);
  const document = {
    hidden: false, getElementById: $, querySelector: () => null, querySelectorAll: () => [],
    createElement: (tag) => created[created.push(element(tag)) - 1], body: element("body"), documentElement: element("html"),
    addEventListener: (type, fn) => (docListeners[type] ||= []).push(fn),
  };
  const sandbox = {
    document, navigator: {}, console: { ...console, error: (e) => d.errors.push(e) },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k),
    },
    fetch: async (url, init) => {
      inFlight++;
      try {
        if (!String(url).startsWith(API)) return new Response("", { status: 404 });
        if (!d.online) throw new TypeError("offline");
        return await server.request(String(url), init);
      } finally { inFlight--; }
    },
    setTimeout: (fn, ms = 0) => (timers.set(nextTimer, { fn, ms }), nextTimer++),
    clearTimeout: (id) => timers.delete(id),
    setInterval: () => 0, clearInterval() {},
    addEventListener: (type, fn) => (winListeners[type] ||= []).push(fn),
    matchMedia: () => ({ matches: false }), location: { search: "", pathname: "/" }, history: { replaceState() {} },
    confirm: (m) => (d.dialogs.push(m), true), alert: (m) => d.dialogs.push(m), prompt: () => "Usual",
    performance, requestAnimationFrame: () => 0, AbortController, URL, URLSearchParams, Blob,
    FileReader: class { readAsText(file) { this.result = file; this.onload(); } },
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);

  // lets requests finish and fires the app's short timers (the 900 ms save debounce included)
  d.settle = async () => {
    for (let idle = 0; idle < 5; ) {
      await new Promise((r) => setImmediate(r));
      const due = [...timers].filter(([, t]) => t.ms <= 1000);
      due.forEach(([id, t]) => { timers.delete(id); t.fn(); });
      idle = due.length || inFlight ? 0 : idle + 1;
    }
  };
  d.open = async () => {
    for (const [name, code] of SCRIPTS) vm.runInContext(code, sandbox, { filename: name });
    await d.settle();
    return d;
  };
  const emit = async (map, type, event) => { (map[type] || []).forEach((fn) => fn(event)); await d.settle(); };
  d.foreground = () => emit(docListeners, "visibilitychange", {});
  d.reconnect = () => { d.online = true; return emit(winListeners, "online", {}); };

  d.connect = async () => {
    $("cfgUrl").value = API; $("cfgTok").value = TOKEN;
    $("cfgSave").click();
    await d.settle();
  };
  const submit = async (form, fields) => {
    Object.entries(fields).forEach(([id, v]) => ($(id).value = String(v)));
    $(form).fire("submit");
    await d.settle();
  };
  d.logLift = (lift, wt, reps) => submit("sForm", { sLift: lift, sWt: wt, sReps: reps });
  d.logWeight = (lb) => submit("wForm", { wIn: lb });
  d.logFood = async (name, cal) => {
    $("quickAddBtn").click();
    $("qaName").value = name; $("qaCal").value = String(cal);
    $("qaAdd").click();
    await d.settle();
  };
  const tapDelete = (attr, i) => emit(docListeners, "click", { target: { getAttribute: (k) => (k === attr ? String(i) : null), closest: () => null } });
  d.deleteLift = (i) => tapDelete("data-del-lift", i);
  d.reset = async () => { $("reset").click(); await d.settle(); };
  d.importFile = async (text) => {
    $("importBtn").click();
    const input = created.at(-1);
    input.files = [text];
    input.onchange();
    await d.settle();
  };
  d.local = () => JSON.parse(storage.get("platform.v2") || "{}");
  d.shown = (id) => $(id).innerHTML + $(id).textContent;
  return d;
}

/* a cloud copy with real history, in the shape v51 wrote */
export function history(updated = Date.now() - 86_400_000) {
  const food = {};
  for (let i = 1; i <= 30; i++) food[`2026-11-${String(i).padStart(2, "0")}`] = [{ name: "Chicken", amt: "200 g", cal: 240, protein: 45, carbs: 0, fat: 5, fiber: 0, src: "staple", ts: 1_700_000_000_000 + i }];
  return {
    log: { "2026-11-02": { kind: "legs", finished: true, exercises: [{ name: "Squat", scheme: "4 × 5", target: 4, done: 4 }] } },
    weights: Array.from({ length: 20 }, (_, i) => ({ d: `2026-11-${String(i + 1).padStart(2, "0")}`, v: 240 - i / 10 })),
    waist: [], lifts: Array.from({ length: 40 }, (_, i) => ({ lift: "Bench", wt: 185 + i, reps: 5, d: "2026-11-02" })),
    runs: [{ mi: 3.1, t: "31:00", d: "2026-11-03" }], food, dtype: {}, meta: { updated },
    settings: { eatBack: true, targets: { train: { cal: 2000, p: 190, c: 170, f: 60, fib: 30 }, rest: { cal: 1800, p: 185, c: 140, f: 55, fib: 30 } } },
    meals: [], chat: [{ role: "user", content: "hi", ts: 1_700_000_000_000 }], memory: ["Calves flare on hills"], recipes: [],
  };
}
export const count = (doc) => ({
  lifts: doc.lifts?.length || 0, weights: doc.weights?.length || 0, runs: doc.runs?.length || 0,
  foodDays: Object.values(doc.food || {}).filter((x) => x.length).length, memory: doc.memory?.length || 0,
});
