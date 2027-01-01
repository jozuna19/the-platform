import { Sync } from "./sync";
import { todayKey } from "../domain/dates";
import { migrateRunPlanToSplit } from "../domain/run";
import { APP_VERSION } from "../version";
import type { Doc, Health, Strava } from "./types";

export const KEY = "platform.v2";
export const CFGKEY = "platform.cfg";
export const BASEKEY = "platform.v2.base";
/* what each open tab saved lately, one key per tab and save: platform.v2.tab.<tab>.<time> (see readShared) */
export const PENDING = "platform.v2.tab.";
/* far longer than one tab takes to read, merge and write the shared copy */
export const SETTLE_MS = 60000;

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
  /* to list the keys, as localStorage does. Without them two tabs that save at the same moment aren't kept apart. */
  readonly length?: number; key?(i: number): string | null;
}
export interface StoreEnv {
  storage: KeyValue;
  fetch: typeof fetch;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: any): void;
  onError?(e: unknown): void;
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
function parse(s: string | null): any {
  try { return JSON.parse(s as string); } catch { return null; }
}

/* a tab's recent changes: the fields it changed, as they were and as it saved them */
interface Pending { base: Partial<Doc>; doc: Partial<Doc> }
/* the copy on this device: as stored, the saves waiting next to it, the newest save of each tab it holds, and all of it merged */
interface Shared { raw: string; keys: string[]; tabs: Record<string, number>; doc: Doc }
const savedBy = (key: string) => { const at = key.lastIndexOf("."); return { tab: key.slice(PENDING.length, at), seq: Number(key.slice(at + 1)) }; };
function changed(from: Doc, to: Doc): Pending | null {
  const a = from as any, b = to as any, out: { base: any; doc: any } = { base: {}, doc: {} };
  const fields = new Set([...Object.keys(a), ...Object.keys(b)].filter((k) => !Sync.same(a[k], b[k])));
  if (fields.has("lifts") || fields.has("log")) fields.add("lifts").add("log"); // a card's count goes with its sets
  for (const k of fields) { out.base[k] = a[k] ?? null; out.doc[k] = b[k] ?? null; }
  return fields.size ? out : null;
}

/* Owns the document, its local copy and every conversation with the backend's /state and /health.
 * Every write to the cloud is read, merge, write (see sync.js). */
export function createStore(env: StoreEnv) {
  const { storage } = env;
  const tab = "t" + Math.random().toString(36).slice(2, 10);
  let seq = 0; // the time of this tab's newest save
  let recent: { at: number; base: Doc }[] = []; // its saves of the last SETTLE_MS, each with the copy it was made on
  let shared: Shared | null = null; // the copy on this device as this tab last read or wrote it
  shared = readShared();
  let db: Doc = shared ? clone(shared.doc) : Sync.normalize(parse(storage.getItem(KEY)));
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
  const auth = () => ({ Authorization: "Bearer " + cfg.tok });

  function setStorageError(next: string | null) {
    if (storageError === next) return;
    storageError = next;
    emit();
  }
  /* Every open tab writes the same copy, and localStorage can't hold the others off while one of them reads, merges and
   * writes it: a save made in between would be overwritten. So each save is first written under a key of its own, which no
   * other tab writes, and the shared copy lists the ones it holds (`tabs`). One that a slower tab wrote over is missing
   * from that list, and is merged in again by whoever reads the copy next. It is removed once every write that could have
   * started without it is over (SETTLE_MS). Nothing here waits, so a log is on the device as soon as save() returns. */
  function pendingKeys(): string[] {
    const out: string[] = [];
    for (let i = 0; i < (storage.length ?? 0); i++) { const k = storage.key?.(i); if (k?.startsWith(PENDING)) out.push(k); }
    return out.sort();
  }
  /* What the tabs have saved on this device, or null when there is no copy that can be read. */
  function readShared(): Shared | null {
    let keys: string[] = [], found: (string | null)[] = [], raw: string | null = null;
    for (let tries = 0; tries < 5; tries++) {
      keys = pendingKeys(); // before the copy: one that is gone by then was in the copy first
      found = keys.map((k) => storage.getItem(k));
      raw = storage.getItem(KEY) ?? null;
      if (!found.includes(null)) break; // else a tab replaced its own just now: look again
    }
    if (raw === null) return null;
    if (shared && raw === shared.raw && keys.join() === shared.keys.join()) return shared;
    const copy = parse(raw);
    if (!Sync.isDoc(copy) || !copy.meta) return null;
    const tabs: Record<string, number> = { ...copy.tabs };
    let doc = Sync.normalize(copy);
    const missing = keys.flatMap((k, i) => {
      const { tab: from, seq: at } = savedBy(k), x: Pending | null = tabs[from] >= at ? null : parse(found[i]);
      return x?.base && x.doc ? [{ ...x, at }] : [];
    }).sort((x, y) => (x.doc.meta?.updated || 0) - (y.doc.meta?.updated || 0) || x.at - y.at);
    for (const x of missing) doc = Sync.reconcile({ ...doc, ...x.base }, doc, { ...doc, ...x.doc }, null).doc;
    return { raw, keys, tabs, doc };
  }
  /* Merges in what other tabs saved since this one last read or wrote, the way a cloud copy is, with the version both
   * started from as the base. True when there was something. */
  function absorb(): boolean {
    let now: Shared | null = null;
    try { now = readShared(); } catch { return false; }
    if (!now || now === shared) return false;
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
  /* Writes the document to this device. A full or blocked storage is reported, never swallowed:
   * the data is still in memory and in the cloud copy, but it would not survive a reload. */
  function localSave(merge = true) {
    if (!merge) { // a reset: nothing any tab saved before counts
      try { pendingKeys().forEach((k) => storage.removeItem(k)); } catch { /* ignore */ }
      shared = null;
      recent = [];
    }
    let now = 0, json = "", tabs: Record<string, number> = {};
    do { // again if the device slept in between: what was read is too old to write over
      now = Date.now();
      if (merge) absorb();
      seq = Math.max(now, seq + 1);
      tabs = {};
      const held = shared?.keys || [];
      for (const [t, n] of Object.entries(shared?.tabs || {})) if (now - n < 10 * SETTLE_MS || held.some((k) => savedBy(k).tab === t)) tabs[t] = n;
      for (const k of held) { const x = savedBy(k); tabs[x.tab] = Math.max(tabs[x.tab] || 0, x.seq); }
      tabs[tab] = seq;
      json = JSON.stringify({ ...db, tabs });
    } while (Date.now() - now > SETTLE_MS / 2);

    const settled = (at: number) => Math.abs(now - at) > SETTLE_MS;
    const drop = (k: string) => { try { storage.removeItem(k); return true; } catch { return false; } };
    const inCopy = shared?.tabs || {};
    let keys = (shared?.keys || []).filter((k) => { const x = savedBy(k); return !(settled(x.seq) && inCopy[x.tab] >= x.seq && drop(k)); });
    // this tab's new one covers all it saved lately, so it replaces the one before
    recent = recent.filter((x) => !settled(x.at));
    const from = shared?.doc ?? Sync.normalize({}), mine = merge && storage.key ? changed(recent[0]?.base ?? from, db) : null;
    const key = PENDING + tab + "." + seq;
    let covered = false;
    if (mine) try { storage.setItem(key, JSON.stringify(mine)); covered = true; } catch { /* no room for it: the copy matters more */ }

    const room = [() => { if (covered) { storage.removeItem(key); covered = false; } }, () => storage.removeItem(BASEKEY)]; // the data beats both
    for (;;) {
      try { storage.setItem(KEY, json); break; } catch (e) {
        const free = room.shift();
        if (free) { try { free(); } catch { /* blocked: the next try says so */ } continue; }
        env.onError?.(e);
        setStorageError("This device's storage is full, so new logs may not survive a reload." + (connected() ? " They are kept only once cloud sync has run." : " Export a backup now."));
        return;
      }
    }
    if (covered || !mine) keys = keys.filter((k) => savedBy(k).tab !== tab || !drop(k));
    if (covered) keys.push(key);
    recent.push({ at: now, base: from });
    const doc = parse(json);
    delete doc.tabs;
    shared = { raw: json, keys: keys.sort(), tabs, doc };
    setStorageError(null);
  }
  function setBase(url: string, doc: Doc) {
    base = { url, doc };
    try { storage.setItem(BASEKEY, JSON.stringify(base)); }
    catch { try { storage.removeItem(BASEKEY); } catch { /* ignore */ } }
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
      localSave(false); // over whatever another tab saved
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
