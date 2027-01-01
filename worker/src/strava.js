/**
 * Strava tokens, and posting one finished session as an activity (POST /strava/post).
 *
 * The tokens live only in KV "strava:john", as Strava returned them, plus `scope`: what John allowed on the Authorize
 * screen. Tokens saved before `scope` existed count as read-only. Posting needs activity:write, and nothing is sent
 * without it. Replies and errors never carry a token or Strava's own response text.
 *
 * A workout is posted once. Each has a key ("lift:2027-01-05"), and PostLedger, a Durable Object, handles one request
 * at a time and remembers every key that went out. A try that ended without an answer may still have reached Strava, so
 * before the next one the activity is looked for there first.
 */

export const STRAVA_KEY = "strava:john"; // OAuth tokens (access/refresh/expires_at) and the granted scope
export const STRAVA_ACTS = "strava:acts"; // short-lived cache of normalized activities
export const STRAVA_TOKEN_URL = "https://www.strava.com/oauth/token";
export const READ_SCOPE = "read,activity:read_all";
export const WRITE_SCOPE = "activity:write";
const API = "https://www.strava.com/api/v3";
const TIMEOUT_MS = 20000;
const BUSY_MS = 60000; // a try this recent may still be on its way into Strava's activity list

// Returns the stored token set, refreshing it first if it is (about to be) expired.
export async function stravaToken(env) {
  const raw = await env.PLATFORM_STATE.get(STRAVA_KEY);
  if (!raw) return null;
  let t = JSON.parse(raw);
  if (((t.expires_at || 0) * 1000) < Date.now() + 60 * 1000) {
    const r = await fetch(STRAVA_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: env.STRAVA_CLIENT_ID, client_secret: env.STRAVA_CLIENT_SECRET, grant_type: "refresh_token", refresh_token: t.refresh_token }),
    });
    if (!r.ok) throw new Error("strava refresh " + r.status + ": " + (await r.text()).slice(0, 200));
    const n = await r.json();
    t = { ...t, access_token: n.access_token, refresh_token: n.refresh_token || t.refresh_token, expires_at: n.expires_at };
    await env.PLATFORM_STATE.put(STRAVA_KEY, JSON.stringify(t));
  }
  return t;
}

const scopes = (t) => String((t && t.scope) || "").split(/[\s,]+/).filter(Boolean);
export const canPost = (t) => scopes(t).includes(WRITE_SCOPE);
/* may the stored tokens post? false when there are none */
export async function canPostNow(env) {
  const raw = await env.PLATFORM_STATE.get(STRAVA_KEY);
  return !!raw && canPost(JSON.parse(raw));
}
/* Strava refused the permission, so what is stored is out of date: the app asks him to authorize again.
 * Reading goes on with the same tokens. Tokens he got meanwhile are left alone. */
async function dropWrite(env, used) {
  const raw = await env.PLATFORM_STATE.get(STRAVA_KEY), t = raw && JSON.parse(raw);
  if (!t || t.access_token !== used.access_token) return;
  await env.PLATFORM_STATE.put(STRAVA_KEY, JSON.stringify({ ...t, scope: scopes(t).filter((s) => s !== WRITE_SCOPE).join(",") }));
}

/* the session in a request body, checked field by field, or null */
export function readSession(b) {
  const isText = (x, max) => typeof x === "string" && x.trim() !== "" && x.length <= max;
  if (!b || typeof b !== "object") return null;
  const key = /^(lift|run):(\d{4}-\d\d-\d\d)$/.exec(String(b.key));
  if (!key || b.sport !== (key[1] === "lift" ? "WeightTraining" : "Run")) return null;
  if (!isText(b.name, 120) || !isText(b.description, 4000)) return null;
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(String(b.start)) || b.start.slice(0, 10) !== key[2] || isNaN(Date.parse(b.start + "Z"))) return null;
  if (!Number.isInteger(b.elapsed) || b.elapsed < 1 || b.elapsed > 86400) return null;
  if (b.meters !== undefined && !(typeof b.meters === "number" && b.meters > 0 && b.meters < 500000)) return null;
  return { key: b.key, sport: b.sport, name: b.name, description: b.description, start: b.start, elapsed: b.elapsed, meters: b.meters };
}

/* the activity an unanswered try may have left on Strava, by its start time and name */
async function findPosted(t, prev) {
  const at = Date.parse(prev.start + "Z") / 1000, day = 86400;
  const r = await fetch(API + "/athlete/activities?" + new URLSearchParams({ after: String(at - day), before: String(at + day), per_page: "100" }),
    { headers: { Authorization: "Bearer " + t.access_token }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!r.ok) throw new Error("strava list " + r.status);
  const list = await r.json();
  return (Array.isArray(list) ? list : []).find((a) => a.name === prev.name && String(a.start_date_local || "").slice(0, 16) === prev.start.slice(0, 16)) || null;
}

/* `ledger`: get, put, delete by key. Call it for one request at a time. */
export async function postOnce(ledger, env, s, now = Date.now()) {
  const no = (reason) => ({ ok: false, reason });
  const prev = await ledger.get(s.key);
  if (prev && prev.done) return { ok: true, duplicate: true, id: prev.id };
  if (prev && now - prev.at < BUSY_MS) return no("busy");
  const t = await stravaToken(env);
  if (!t) return no("not_connected");
  if (!canPost(t)) return no("scope");
  const done = async (id) => {
    await ledger.put(s.key, { done: true, id, at: now });
    await env.PLATFORM_STATE.delete(STRAVA_ACTS).catch(() => {}); // so the app sees it on its next pull
  };
  if (prev) {
    const found = await findPosted(t, prev); // throws when Strava can't say: then nothing is sent
    if (found) { await done(found.id); return { ok: true, duplicate: true, id: found.id }; }
  }
  await ledger.put(s.key, { start: s.start, name: s.name, at: now }); // before sending: a crash must not look like "never sent"
  const form = new URLSearchParams({
    name: s.name, type: s.sport, sport_type: s.sport, start_date_local: s.start + "Z", // Strava writes local times with a Z
    elapsed_time: String(s.elapsed), description: s.description,
  });
  if (s.meters) form.set("distance", String(s.meters));
  let r;
  try {
    r = await fetch(API + "/activities", {
      method: "POST", body: form, signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { Authorization: "Bearer " + t.access_token, "Content-Type": "application/x-www-form-urlencoded" },
    });
  } catch { return no("failed"); } // no answer: looked up before the next try
  if (r.ok) {
    const a = await r.json().catch(() => null);
    if (!a || !a.id) return no("failed");
    await done(a.id);
    return { ok: true, id: a.id };
  }
  if (r.status === 409) { await done(null); return { ok: true, duplicate: true, id: null }; } // Strava has one at that time
  if (r.status >= 500) return no("failed");
  await ledger.delete(s.key); // a clear no: nothing was created
  if (r.status === 401 || r.status === 403) { await dropWrite(env, t); return no("scope"); }
  return no(r.status === 429 ? "failed" : "bad");
}

const answer = (ledger, env, s) => postOnce(ledger, env, s).catch((e) => {
  console.error("strava post failed: " + String((e && e.message) || e).split(":")[0].slice(0, 60)); // the step and status, never Strava's text
  return { ok: false, reason: "failed" };
});

export class PostLedger {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.queue = Promise.resolve();
  }
  fetch(request) {
    const run = this.queue.then(async () => Response.json(await answer(this.ctx.storage, this.env, await request.json())));
    this.queue = run.catch(() => {});
    return run;
  }
}

/* without the POST_LEDGER binding: the same, with the record in KV, one request at a time in this isolate */
const queues = new WeakMap();
function kvPost(env, s) {
  const kv = env.PLATFORM_STATE, at = (k) => "strava:post:" + k;
  const ledger = {
    get: async (k) => { const v = await kv.get(at(k)); return v ? JSON.parse(v) : undefined; },
    put: (k, v) => kv.put(at(k), JSON.stringify(v)),
    delete: (k) => kv.delete(at(k)),
  };
  const run = (queues.get(kv) || Promise.resolve()).then(() => answer(ledger, env, s));
  queues.set(kv, run.catch(() => {}));
  return run;
}

export async function postSession(env, s) {
  if (!env.POST_LEDGER) return kvPost(env, s);
  const r = await env.POST_LEDGER.get(env.POST_LEDGER.idFromName("john")).fetch("https://post-ledger/", { method: "POST", body: JSON.stringify(s) });
  return r.json();
}
