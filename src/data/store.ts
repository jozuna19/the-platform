import { Sync } from "./sync";
import type { Doc, Health, Strava } from "./types";

export const KEY = "platform.v2";
export const CFGKEY = "platform.cfg";
export const BASEKEY = "platform.v2.base";

export interface Config { url?: string; tok?: string }
export type SyncStatus = "" | "sync" | "ok" | "off";
export interface KeyValue { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void }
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

/* Owns the document, its local copy and every conversation with the backend's /state and /health.
 * Every write to the cloud is read, merge, write (see sync.js). */
export function createStore(env: StoreEnv) {
  const { storage } = env;
  let db: Doc = Sync.normalize(parse(storage.getItem(KEY)));
  let base: { url: string; doc: Doc } | null = parse(storage.getItem(BASEKEY));
  let boot: Doc = clone(db);
  let cfg: Config = parse(storage.getItem(CFGKEY)) || {};
  let synced = false;
  let status: SyncStatus = "";
  let health: Health = {};
  let strava: Strava = { acts: [], fetchedAt: 0, connected: null, athlete: null };
  let syncTimer: unknown = null;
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
  const auth = () => ({ Authorization: "Bearer " + cfg.tok });

  function localSave() {
    const json = JSON.stringify(db);
    try { storage.setItem(KEY, json); }
    catch { try { storage.removeItem(BASEKEY); storage.setItem(KEY, json); } catch { /* storage full */ } } // the data beats the base copy
  }
  function setBase(url: string, doc: Doc) {
    base = { url, doc };
    try { storage.setItem(BASEKEY, JSON.stringify(base)); }
    catch { try { storage.removeItem(BASEKEY); } catch { /* ignore */ } }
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

  async function syncOnce() {
    if (!connected()) return;
    const url = root(), headers = auth();
    const abort = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timeout = abort && env.setTimeout(() => abort.abort(), 20000); // a hung request must not block later syncs
    const signal = abort?.signal;
    setStatus("sync");
    try {
      const res = await env.fetch(url + "/state", { headers, cache: "no-store", signal });
      if (!res.ok) throw new Error(String(res.status));
      const remote = await res.json();
      if (!Sync.isDoc(remote)) throw new Error("not a state document");
      if (url !== root()) return; // settings changed mid-request
      const out = Sync.reconcile(base && base.url === url ? base.doc : null, db, remote, boot);
      adopt(out.doc);
      synced = true;
      if (!out.push) {
        setBase(url, Sync.normalize(remote));
      } else {
        const body = JSON.stringify(out.doc);
        const put = await env.fetch(url + "/state", { method: "PUT", headers: { ...headers, "Content-Type": "application/json" }, body, signal });
        if (!put.ok) throw new Error(String(put.status));
        setBase(url, JSON.parse(body));
      }
      setStatus("ok");
    } catch {
      setStatus("off"); // nothing is lost: the next sync merges again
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

    /* POST (or GET) to the backend; resolves to null on any failure */
    async api<T = any>(path: string, body?: unknown, method = "POST"): Promise<T | null> {
      if (!connected()) return null;
      try {
        const res = await env.fetch(root() + path, {
          method,
          headers: { ...auth(), "Content-Type": "application/json" },
          body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
        });
        return res.ok ? await res.json() : null;
      } catch { return null; }
    },
    fetchRaw(path: string, init: RequestInit = {}) {
      return env.fetch(root() + path, { ...init, headers: { ...auth(), "Content-Type": "application/json" } });
    },

    async connect(url: string, tok: string): Promise<"ok" | "token" | "unreachable"> {
      cfg = { url: url.trim(), tok: tok.trim() };
      try { storage.setItem(CFGKEY, JSON.stringify(cfg)); } catch { /* ignore */ }
      try {
        const res = await env.fetch(root() + "/state", { headers: auth() });
        if (res.status === 401) { setStatus("off"); return "token"; }
        if (!res.ok) throw new Error(String(res.status));
      } catch {
        setStatus("off");
        return "unreachable";
      }
      synced = false;
      void pullHealth();
      await syncNow();
      return "ok";
    },

    /* Clears this device only. No tombstones: the cloud copy downloads again. */
    reset() {
      if (syncTimer) env.clearTimeout(syncTimer);
      db = Sync.normalize({});
      boot = Sync.normalize({});
      base = null;
      synced = false;
      try { storage.removeItem(BASEKEY); } catch { /* ignore */ }
      localSave();
      emit();
    },
    /* Adds a backup to what is here; never removes. */
    importBackup(text: string): boolean {
      const file = parse(text);
      if (!Sync.isBackup(file)) return false;
      db = Sync.importBackup(db, file);
      localSave();
      queueSync();
      emit();
      return true;
    },
    exportBackup: () => JSON.stringify(db, null, 2),
  };
}

export type Store = ReturnType<typeof createStore>;
