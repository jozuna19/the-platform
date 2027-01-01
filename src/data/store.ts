import { Sync } from "./sync";
import { todayKey } from "../domain/dates";
import { migrateRunPlanToSplit } from "../domain/run";
import { APP_VERSION } from "../version";
import type { Doc, Health, Strava } from "./types";

export const KEY = "platform.v2";
export const CFGKEY = "platform.cfg";
export const BASEKEY = "platform.v2.base";
/* the saves that wait to go into the shared copy, one key for each: platform.v2.tab.<tab>.<number> (see readShared) */
export const PENDING = "platform.v2.tab.";
/* whoever holds this lock is the only one writing the shared copy */
export const LOCK = "platform.v2.write";
/* how many closed tabs the shared copy still remembers the last save of */
const TABS_KEPT = 50;

export interface Config { url?: string; tok?: string }
/* "" sync not set up · sync in flight · ok in sync · off failed (offline or server), retrying · auth token rejected */
export type SyncStatus = "" | "sync" | "ok" | "off" | "auth";
export type ApiError = "offline" | "auth" | "server" | "timeout" | "network";
export const REV_HEADER = "X-State-Rev";
/* which build is saving: the Worker refuses one too old to understand the stored split and programs (426) */
export const APP_HEADER = "X-App-Version";
export const API_TIMEOUT_MS = 60000; // a hung /ai/* call must never leave the coach "thinking" forever
export const SYNC_TIMEOUT_MS = 20000;
export const RETRY_BASE_MS = 2000;
export const RETRY_MAX_MS = 5 * 60000;
const MAX_CONFLICT_RETRIES = 3;

/* what Settings and the header say about sync; never "in sync" unless the last sync succeeded */
export function syncText(status: SyncStatus, error: string | null): string {
  switch (status) {
    case "": return "Cloud sync is off.";
    case "sync": return "Syncing…";
    case "ok": return "Connected. Your data is in sync.";
    case "auth": return "Sync token rejected. Check the token and connect again.";
    default: return "Sync failed" + (error ? " (" + error + ")" : "") + ". Your data is safe on this device and sync retries automatically.";
  }
}
export const retryDelay = (attempt: number) => Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt);

class SyncFailure extends Error {
  constructor(public kind: "auth" | "server" | "network", message: string) { super(message); }
}
export interface KeyValue {
  getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void;
  /* to list the keys, as localStorage does. Without them there is one tab, and it writes the copy itself. */
  readonly length?: number; key?(i: number): string | null;
}
export interface StoreEnv {
  storage: KeyValue;
  /* navigator.locks, where the browser has it */
  locks?: { request(name: string, fn: () => void): Promise<unknown> };
  fetch: typeof fetch;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: any): void;
  onError?(e: unknown): void;
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
function parse(s: string | null): any {
  try { return JSON.parse(s as string); } catch { return null; }
}

/* one save: the fields it changed, as they were and as it saved them. Or a reset: nothing saved before it counts. */
interface Change { base: Partial<Doc>; doc: Partial<Doc> }
type Pending = Change | { reset: true };
/* What is on this device: the shared copy as stored (ok: it can be read), the saves waiting next to it, and all of it
 * merged. listed: the newest save of each tab that the stored copy holds. tabs: the same for the merged document. */
interface Shared { raw: string | null; ok: boolean; keys: string[]; listed: Record<string, number>; tabs: Record<string, number>; doc: Doc }
const savedBy = (key: string) => { const at = key.lastIndexOf("."); return { tab: key.slice(PENDING.length, at), seq: Number(key.slice(at + 1)) }; };
function changed(from: Doc, to: Doc): Change | null {
  const a = from as any, b = to as any, out: { base: any; doc: any } = { base: {}, doc: {} };
  const fields = new Set([...Object.keys(a), ...Object.keys(b)].filter((k) => !Sync.same(a[k], b[k])));
  if (fields.has("lifts") || fields.has("log")) fields.add("lifts").add("log"); // a card's count goes with its sets
  for (const k of fields) { out.base[k] = a[k] ?? null; out.doc[k] = b[k] ?? null; }
  return fields.size ? out : null;
}
/* Makes the change of one save on top of `doc`. Its base never counts as the newer one, or the merge would set it aside. */
const replay = (doc: Doc, x: Change): Doc =>
  Sync.reconcile({ ...doc, ...x.base, meta: { ...(x.base.meta ?? doc.meta), updated: 0 } }, doc, { ...doc, ...x.doc }, null).doc;

/* Owns the document, its local copy and every conversation with the backend's /state and /health.
 * Every write to the cloud is read, merge, write (see sync.js). */
export function createStore(env: StoreEnv) {
  const { storage } = env;
  const tab = "t" + Math.random().toString(36).slice(2, 10);
  let seq = 0; // the number of this tab's newest save
  let unsaved = false; // the newest save found no room under a key of its own, so only the shared copy can hold it
  let queued = false; // this tab is waiting for the lock
  let shared: Shared | null = null; // what was on this device when this tab last read or wrote it
  shared = readShared();
  let db: Doc = clone(shared.doc);
  let base: { url: string; doc: Doc } | null = parse(storage.getItem(BASEKEY));
  /* the generated run plan follows the weekly split; a plan built from older run-day picks is rebuilt.
   * Done before boot is taken, so the merge never reads the migration as an edit of his. */
  const migratedOnLoad = migrateRunPlanToSplit(db, todayKey());
  if (migratedOnLoad && db.meta.updated > 0) db.meta.updated = Sync.stamp(db);
  let boot: Doc = clone(db);
  let cfg: Config = parse(storage.getItem(CFGKEY)) || {};
  let synced = false;
  let acked = -1; // the edit time (meta.updated) of the newest copy the cloud has confirmed holding
  let status: SyncStatus = "";
  let health: Health = {};
  let strava: Strava = { acts: [], fetchedAt: 0, connected: null, athlete: null };
  let syncTimer: unknown = null;
  let retryTimer: unknown = null;
  let retries = 0;
  let syncError: string | null = null;
  let storageError: string | null = null;
  let lastApiError: ApiError | null = null;
  let chain: Promise<void> = Promise.resolve();
  let rev = 0;
  const listeners = new Set<() => void>();

  function emit() {
    rev++;
    listeners.forEach((fn) => {
      try { fn(); } catch (e) { env.onError?.(e); } // a drawing bug must not stop the sync
    });
  }
  function setStatus(s: SyncStatus) {
    if (status !== s) { status = s; emit(); }
  }
  const root = () => (cfg.url || "").replace(/\/$/, "");
  const connected = () => !!(cfg.url && cfg.tok);
  if (migratedOnLoad) localSave(); // after connected: localSave reads it when storage fails
  else if (env.locks && shared.keys.length) compact(); // what a closed tab left
  const auth = () => ({ Authorization: "Bearer " + cfg.tok });

  function setStorageError(next: string | null) {
    if (storageError === next) return;
    storageError = next;
    emit();
  }
  /* Every open tab shares one copy of the document, and localStorage can't hold the others off while one of them reads,
   * merges and writes it. So a save doesn't write it. It writes what it changed under a key of its own, which no other tab
   * writes, and is on the device as soon as save() returns. The shared copy is rewritten from itself and those keys with
   * the lock held (compact), so nobody can write over it with something older, however long a tab was suspended.
   * The copy lists the saves it holds (`tabs`). One it doesn't list is merged in by whoever reads, in the order they were
   * made. One it lists is removed by whoever holds the lock next. In a browser without locks a suspended tab can still
   * write an older copy, so there they all stay until the room is needed. */
  function pendingKeys(): string[] {
    const out: string[] = [];
    for (let i = 0; i < (storage.length ?? 0); i++) { const k = storage.key?.(i); if (k?.startsWith(PENDING)) out.push(k); }
    return out.sort();
  }
  function holds(tabs: Record<string, number>, key: string) { const x = savedBy(key); return tabs[x.tab] >= x.seq; }
  /* What the tabs have saved on this device. */
  function readShared(): Shared {
    let raw: string | null = null, keys: string[] = [], found: (string | null)[] = [];
    for (let tries = 0; tries < 20; tries++) { // again when another tab wrote in between: the copy and the keys go together
      raw = storage.getItem(KEY) ?? null;
      keys = pendingKeys();
      if (shared && raw === shared.raw && keys.join() === shared.keys.join()) return shared;
      found = keys.map((k) => storage.getItem(k));
      if ((storage.getItem(KEY) ?? null) === raw && pendingKeys().join() === keys.join()) break;
    }
    const copy = parse(raw), ok = Sync.isDoc(copy) && !!copy.meta;
    // a copy another program broke or removed: what this tab last knew to be on the device stands in for it
    const known = ok ? null : shared;
    const listed: Record<string, number> = known ? {} : { ...copy?.tabs }, tabs = { ...(known ? known.tabs : listed) };
    let doc = known ? clone(known.doc) : Sync.normalize(copy), wiped = false;
    const saves = keys.map((k, i) => ({ ...savedBy(k), isNew: !holds(tabs, k), text: found[i] }))
      .sort((a, b) => a.seq - b.seq || (a.tab < b.tab ? -1 : 1));
    for (const { tab: from, seq: at, isNew, text } of saves) {
      if (text === null || !(isNew || wiped)) continue; // after a reset the copy didn't know of, all that follows is made again
      const x: Pending | null = parse(text);
      if (x && "reset" in x) { doc = Sync.normalize({}); wiped = true; }
      else if (x?.base && x.doc) doc = replay(doc, x);
      tabs[from] = Math.max(tabs[from] || 0, at);
    }
    return { raw, ok, keys, listed, tabs, doc };
  }
  /* Merges in what other tabs saved since this one last read or wrote, the way a cloud copy is, with the version both
   * started from as the base. True when there was something. */
  function absorb(): boolean {
    let now: Shared;
    try { now = readShared(); } catch { return false; }
    if (now === shared) return false;
    const was = shared;
    shared = now;
    if (was && Sync.same(was.doc, now.doc)) return false;
    db = Sync.reconcile(was && was.doc, db, now.doc, null).doc;
    if (migrateRunPlanToSplit(db, todayKey())) db.meta.updated = Sync.stamp(db);
    return true;
  }
  /* The cloud copy another tab last saw, once what it saved is in here. With an older base, its values would look like
   * edits made in this tab, and could undo what another device saved after them. */
  function absorbBase(url: string) {
    let other: typeof base = null;
    try { other = parse(storage.getItem(BASEKEY)); } catch { return; }
    if (other?.url !== url || !other.doc?.meta) return;
    if (!base || base.url !== url || other.doc.meta.updated > (base.doc.meta?.updated || 0)) base = other;
  }
  function drop(key: string): boolean { try { storage.removeItem(key); return true; } catch { return false; } }
  /* Writes one key. With no room, the saves the shared copy already holds make way, oldest first, and then the cloud copy
   * last seen: the data beats both. Returns what went wrong, or null. */
  function put(key: string, value: string): unknown {
    let room: string[] | null = null;
    for (;;) {
      try { storage.setItem(key, value); return null; } catch (e) {
        if (!room) {
          try {
            const tabs = parse(storage.getItem(KEY))?.tabs || {}; // as stored right now
            room = pendingKeys().filter((k) => holds(tabs, k)).sort((a, b) => savedBy(a).seq - savedBy(b).seq);
          } catch { room = []; }
          if (key !== BASEKEY) room.push(BASEKEY);
        }
        const k = room.shift();
        if (!k) return e || new Error("storage failed");
        if (drop(k) && shared) shared = { ...shared, keys: shared.keys.filter((x) => x !== k) };
      }
    }
  }
  /* Writes one save under its own key. Its number is later than every save this tab has seen, whatever the clock says. */
  function record(x: Pending): boolean {
    if (!storage.key || !shared) return false;
    seq = Math.max(Date.now(), seq + 1, ...Object.values(shared.tabs).map((n) => n + 1));
    const key = PENDING + tab + "." + seq;
    if (put(key, JSON.stringify(x))) return false;
    shared = { ...shared, keys: [...shared.keys, key].sort(), tabs: { ...shared.tabs, [tab]: seq }, doc: clone(db) };
    return true;
  }
  function storageFull() {
    setStorageError("This device's storage is full, so new logs may not survive a reload." + (connected() ? " They are kept only once cloud sync has run." : " Export a backup now."));
  }
  /* Brings the shared copy up to date, with the lock held where the browser has one. */
  function compact() {
    if (!env.locks) return rewrite(false);
    if (queued) return;
    queued = true;
    env.locks.request(LOCK, () => { queued = false; rewrite(true); }).catch((e) => { queued = false; env.onError?.(e); });
  }
  function rewrite(locked: boolean) {
    const whole = unsaved, news = whole && absorb();
    let now: Shared;
    try { now = whole && shared ? shared : readShared(); } catch (e) { env.onError?.(e); return; }
    if (whole || !now.ok || now.keys.some((k) => !holds(now.listed, k))) {
      const current = now === shared, doc = whole ? clone(db) : now.doc, waiting = new Set(now.keys.map((k) => savedBy(k).tab));
      const tabs = Object.fromEntries(Object.entries(now.tabs).sort((a, b) => b[1] - a[1]).filter(([t], i) => i < TABS_KEPT || waiting.has(t)));
      const json = JSON.stringify({ ...doc, tabs }), failed = put(KEY, json);
      if (failed) {
        if (whole) { env.onError?.(failed); storageFull(); } // else every save is still there under its own key
        return;
      }
      if (current) shared = { raw: json, ok: true, keys: shared!.keys, listed: tabs, tabs, doc };
      if (whole) { unsaved = false; setStorageError(null); }
    }
    // only those the copy held before this: another tab may see what is written here a moment after it gets the lock
    if (locked) {
      const gone = new Set(now.keys.filter((k) => holds(now.listed, k) && drop(k)));
      if (shared && gone.size) shared = { ...shared, keys: shared.keys.filter((k) => !gone.has(k)) };
    }
    if (news) emit();
  }
  /* Writes the document to this device. A full or blocked storage is reported, never swallowed:
   * the data is still in memory and in the cloud copy, but it would not survive a reload. */
  function localSave() {
    absorb();
    const mine = shared && changed(shared.doc, db);
    unsaved = !!mine && !record(mine);
    if (!unsaved) setStorageError(null);
    else if (env.locks) storageFull(); // until the copy is written, which has to wait for the lock
    compact();
  }
  /* Clears what every tab saved on this device. It is a save of its own, so an older copy written late can't undo it. */
  function localReset() {
    try { shared = readShared(); } catch { /* blocked: the write below says so */ }
    if (shared) { shared.keys.forEach(drop); shared = { ...shared, keys: [] }; }
    unsaved = !record({ reset: true });
    if (!unsaved) setStorageError(null);
    compact();
  }
  function setBase(url: string, doc: Doc) {
    base = { url, doc };
    if (put(BASEKEY, JSON.stringify(base))) drop(BASEKEY);
  }
  /* after merging a cloud copy, that copy is what this device last saw; a stale (older) read never moves it back */
  function advanceBase(url: string, remote: unknown) {
    const doc = Sync.normalize(clone(remote));
    const known = base && base.url === url ? base.doc : null;
    if (!known || doc.meta.updated >= (known.meta?.updated || 0)) setBase(url, doc);
  }
  /* fetch that gives up after `ms`, so nothing waits on a hung request forever */
  async function timedFetch(url: string, init: RequestInit, ms: number): Promise<Response> {
    const abort = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = abort && env.setTimeout(() => abort.abort(), ms);
    try { return await env.fetch(url, { ...init, signal: abort?.signal }); }
    catch (e) { throw abort?.signal.aborted ? new SyncFailure("network", "timed out") : e; }
    finally { if (timer) env.clearTimeout(timer); }
  }
  function queueSync() {
    if (!connected()) { setStatus(""); return; }
    setStatus("sync");
    if (syncTimer) env.clearTimeout(syncTimer);
    syncTimer = env.setTimeout(syncNow, 900);
  }
  function save() {
    db.meta.updated = Sync.stamp(db);
    localSave();
    queueSync();
    emit();
  }

  function adopt(doc: Doc) {
    if (migrateRunPlanToSplit(doc, todayKey())) doc.meta.updated = Sync.stamp(doc);
    const meta = db.meta.updated;
    db.meta.updated = doc.meta.updated;
    if (Sync.same(clone(db), doc)) {
      if (meta !== doc.meta.updated) localSave();
      return;
    }
    db = doc;
    localSave();
    emit();
  }

  function clearRetry() {
    if (retryTimer) env.clearTimeout(retryTimer);
    retryTimer = null;
  }
  /* offline or a server error: try again later, waiting twice as long each time */
  function scheduleRetry() {
    clearRetry();
    retryTimer = env.setTimeout(() => { retryTimer = null; void syncNow(); }, retryDelay(retries++));
  }

  async function syncOnce() {
    if (!connected()) return;
    const mine = cfg, url = root(), headers = auth();
    const current = () => cfg === mine; // Settings may connect elsewhere while this request is out
    const abort = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timeout = abort && env.setTimeout(() => abort.abort(), SYNC_TIMEOUT_MS); // a hung request must not block later syncs
    const signal = abort?.signal;
    const failed = (res: Response) => res.status === 426 ? new SyncFailure("server", "this app is out of date, reload it to update") :
      new SyncFailure(res.status === 401 || res.status === 403 ? "auth" : "server", res.status === 401 || res.status === 403 ? "token rejected" : "server error " + res.status);
    const pull = async () => {
      const res = await env.fetch(url + "/state", { headers, cache: "no-store", signal });
      if (!res.ok) throw failed(res);
      const remote = await res.json();
      if (!Sync.isDoc(remote)) throw new SyncFailure("server", "not a state document");
      return { remote, rev: res.headers?.get?.(REV_HEADER) ?? null };
    };
    setStatus("sync");
    try {
      let { remote, rev: cloudRev } = await pull();
      for (let attempt = 0; ; attempt++) {
        if (!current()) return; // the new settings run their own sync
        if (absorb()) { localSave(); emit(); }
        absorbBase(url);
        const out = Sync.reconcile(base && base.url === url ? base.doc : null, db, remote, boot);
        const merged = out.doc.meta.updated; // adopt may refit the plan on top, which the cloud doesn't have yet
        adopt(out.doc);
        synced = true;
        if (!out.push) { acked = merged; setBase(url, Sync.normalize(remote)); break; }
        const body = JSON.stringify(out.doc);
        const put = await env.fetch(url + "/state", {
          method: "PUT", body, signal,
          headers: { ...headers, "Content-Type": "application/json", [APP_HEADER]: String(APP_VERSION), ...(cloudRev != null ? { [REV_HEADER]: cloudRev } : {}) },
        });
        if (put.status === 409 && attempt < MAX_CONFLICT_RETRIES) {
          // another device saved since this read: merge with what it saved, then try again.
          // `remote` is now part of this device's copy, so it becomes the base of the next merge: otherwise
          // its values would look like local edits and could undo what the other device saved after it.
          advanceBase(url, remote);
          const j = await put.json().catch(() => null);
          if (j && Sync.isDoc(j.state) && j.rev != null) { remote = j.state; cloudRev = String(j.rev); }
          else ({ remote, rev: cloudRev } = await pull());
          continue;
        }
        if (!put.ok) throw failed(put);
        const stored: Doc = JSON.parse(body);
        if (current()) acked = stored.meta.updated;
        setBase(url, stored);
        break;
      }
      if (!current()) return;
      retries = 0;
      clearRetry();
      syncError = null;
      setStatus("ok");
    } catch (e) {
      if (!current()) return;
      const kind = e instanceof SyncFailure ? e.kind : "network";
      syncError = e instanceof SyncFailure ? e.message : abort?.signal.aborted ? "timed out" : "offline";
      if (kind === "auth") { clearRetry(); setStatus("auth"); return; } // retrying a rejected token is pointless
      setStatus("off"); // nothing is lost: the next sync merges again
      scheduleRetry();
      emit();
    } finally {
      env.clearTimeout(timeout);
    }
  }
  function syncNow(): Promise<void> {
    chain = chain.then(syncOnce); // one at a time
    return chain;
  }

  async function pullHealth() {
    if (!connected()) return;
    try {
      const res = await env.fetch(root() + "/health", { headers: auth() });
      if (!res.ok) return;
      const next = await res.json();
      if (next && !Sync.same(next, health)) { health = next; emit(); }
    } catch { /* keep the last copy */ }
  }

  return {
    get db() { return db; },
    get cfg() { return cfg; },
    get health() { return health; },
    get strava() { return strava; },
    get status() { return status; },
    get synced() { return synced; },
    /* why the last sync failed, or null */
    get syncError() { return syncError; },
    /* set while this device cannot save locally (storage full or blocked) */
    get storageError() { return storageError; },
    /* True when the newest edit is kept somewhere it will still be after a reload: on this device, or in a cloud
     * copy the backend has confirmed. Having sync set up, or a sync on its way, is not enough. */
    get saved() { return !storageError || (connected() && acked >= db.meta.updated); },
    /* why the last api() call returned null */
    get lastApiError() { return lastApiError; },
    get rev() { return rev; },
    connected,
    subscribe(fn: () => void) { listeners.add(fn); return () => void listeners.delete(fn); },
    save,
    /* a user edit: change the document, then save and sync it */
    update(fn: (db: Doc) => void) { fn(db); save(); },
    /* device cache only: rides along on the next user-driven save, never forces a push */
    cache(fn: (db: Doc) => void) { fn(db); localSave(); emit(); },
    /* Removes one record with a tombstone, so the delete reaches other devices. Found by value:
     * a sync may have replaced the document since it was drawn. */
    remove<T>(path: string, list: (db: Doc) => T[] | undefined, record: T): boolean {
      const items = list(db) || [];
      const i = items.findIndex((x) => Sync.same(x, record));
      if (i < 0) return false;
      Sync.forget(db, path, items, i);
      items.splice(i, 1);
      save();
      return true;
    },
    stamp: () => Sync.stamp(db),
    syncNow,
    pullHealth,
    setStrava(next: Strava) { strava = next; emit(); },

    /* POST (or GET) to the backend; resolves to null on any failure (lastApiError says which).
     * Times out so a hung request can't leave a caller waiting forever. */
    async api<T = any>(path: string, body?: unknown, method = "POST", opts: { timeoutMs?: number } = {}): Promise<T | null> {
      lastApiError = null;
      if (!connected()) { lastApiError = "offline"; return null; }
      const abort = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = abort && env.setTimeout(() => abort.abort(), opts.timeoutMs ?? API_TIMEOUT_MS);
      try {
        const res = await env.fetch(root() + path, {
          method,
          headers: { ...auth(), "Content-Type": "application/json" },
          body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
          signal: abort?.signal,
        });
        if (res.status === 401 || res.status === 403) { lastApiError = "auth"; syncError = "token rejected"; setStatus("auth"); return null; }
        if (!res.ok) { lastApiError = "server"; return null; }
        return await res.json();
      } catch {
        lastApiError = abort?.signal.aborted ? "timeout" : "network";
        return null;
      } finally {
        if (timer) env.clearTimeout(timer);
      }
    },
    fetchRaw(path: string, init: RequestInit = {}, timeoutMs = API_TIMEOUT_MS) {
      const abort = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = abort && env.setTimeout(() => abort.abort(), timeoutMs);
      return env.fetch(root() + path, { ...init, signal: abort?.signal, headers: { ...auth(), "Content-Type": "application/json" } })
        .finally(() => { if (timer) env.clearTimeout(timer); });
    },

    /* "ok" only once the first sync has actually succeeded */
    async connect(url: string, tok: string): Promise<"ok" | "token" | "unreachable" | "failed"> {
      const next: Config = { url: url.trim(), tok: tok.trim() };
      cfg = next;
      acked = -1; // another cloud copy, which has confirmed nothing yet
      try { storage.setItem(CFGKEY, JSON.stringify(cfg)); } catch (e) { env.onError?.(e); }
      clearRetry();
      retries = 0;
      if (!connected()) { syncError = null; setStatus(""); return "unreachable"; } // settings cleared: sync is off, not failing
      try {
        const res = await timedFetch(root() + "/state", { headers: auth(), cache: "no-store" }, SYNC_TIMEOUT_MS);
        if (cfg !== next) return "failed";
        if (res.status === 401 || res.status === 403) { syncError = "token rejected"; setStatus("auth"); return "token"; }
        if (!res.ok) throw new SyncFailure("server", "server error " + res.status);
      } catch (e) {
        if (cfg !== next) return "failed";
        syncError = e instanceof SyncFailure ? e.message : "couldn't reach the backend";
        setStatus("off");
        scheduleRetry(); // the settings are saved, so keep trying in the background (offline, or the backend is down)
        return "unreachable";
      }
      synced = false;
      void pullHealth();
      await syncNow();
      return status === "ok" ? "ok" : status === "auth" ? "token" : "failed";
    },

    /* Clears this device only. No tombstones: the cloud copy downloads again. */
    reset() {
      if (syncTimer) env.clearTimeout(syncTimer);
      clearRetry();
      db = Sync.normalize({});
      boot = Sync.normalize({});
      base = null;
      synced = false;
      acked = -1;
      try { storage.removeItem(BASEKEY); } catch { /* ignore */ }
      localReset(); // over whatever another tab saved
      emit();
    },
    /* Adds a backup to what is here; never removes. */
    importBackup(text: string): boolean {
      try {
        const file = parse(text);
        if (!Sync.isBackup(file)) return false;
        db = Sync.importBackup(db, file);
        migrateRunPlanToSplit(db, todayKey());
      } catch (e) {
        env.onError?.(e);
        return false; // a malformed file must never break the document that is here
      }
      localSave();
      queueSync();
      emit();
      return true;
    },
    exportBackup: () => JSON.stringify(db, null, 2),
  };
}

export type Store = ReturnType<typeof createStore>;
