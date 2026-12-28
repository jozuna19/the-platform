/**
 * The Platform — backend API (Cloudflare Worker + KV)
 *
 * Routes (all require  Authorization: Bearer <APP_TOKEN>):
 *   GET  /state      -> returns John's saved JSON blob (or {}), revision in the X-State-Rev header
 *   PUT  /state      -> saves the JSON blob (whole-document). Send X-State-Rev to save only if nobody
 *                       saved since that read; a stale revision gets 409 {rev, state} (see state.js)
 *   POST /ai/parse   -> { text } -> parses a spoken/typed food entry into
 *                       structured items via Anthropic (key stays server-side)
 *   POST /ai/today   -> today's run-coach card (headline + why + call) from live data
 *   GET  /health     -> Apple Health data by day
 *   POST /health     -> merge a Health Auto Export or Shortcut push (see worker/HEALTH.md)
 *
 * Strava (tokens live ONLY in KV, never on the phone):
 *   POST /strava/connect     -> { url } to send the browser to (state nonce stored in KV)
 *   GET  /strava/callback    -> Strava redirects here (no Bearer; state-checked), stores tokens,
 *                               then bounces back to the app with ?strava=connected|error
 *   GET  /strava/status      -> { connected, athlete, expiresAt }
 *   GET  /strava/activities  -> normalized activities, last N days (?days=70&force=1), 3-min KV cache
 *   POST /strava/disconnect  -> forgets the tokens
 *
 * Secrets (wrangler secret put): ANTHROPIC_API_KEY, APP_TOKEN, STRAVA_CLIENT_SECRET
 * Secrets: ELEVENLABS_API_KEY (voice). Vars (wrangler.toml): ALLOWED_ORIGIN, AI_MODEL, COACH_MODEL (optional), STRAVA_CLIENT_ID, APP_URL
 */

import { HEALTH_KEY, HealthStore } from "./health.js";
import {
  COACH_SYSTEM, DEBRIEF_SYSTEM, INSIGHTS_SYSTEM, NO_DASHES, PROMPT_VERSION, TODAY_SYSTEM, digestSystem, suggestSystem,
} from "./prompts.js";
import { REV_HEADER, StateStore, stateFallback } from "./state.js";

export { HealthStore, StateStore };

const BRAIN_KEY = "brain:john";   // Rocky's coach-brain (markdown pushed from John's Mac; injected into every coach call, prompt-cached)
const STRAVA_KEY = "strava:john"; // OAuth tokens (access/refresh/expires_at)
const STRAVA_ACTS = "strava:acts"; // short-lived cache of normalized activities
const STRAVA_CACHE_MS = 3 * 60 * 1000;

function cors(env) {
  return {
    "Access-Control-Allow-Origin": env.ALLOWED_ORIGIN || "*",
    "Access-Control-Allow-Methods": "GET,PUT,POST,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization," + REV_HEADER,
    "Access-Control-Expose-Headers": REV_HEADER,
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(body, status, env) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: { "Content-Type": "application/json", ...cors(env) },
  });
}

function authorized(request, env) {
  const h = request.headers.get("Authorization") || "";
  const sent = h.replace(/^Bearer\s+/i, "");
  const want = env.APP_TOKEN || "";
  // length-safe compare
  if (!want || sent.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < sent.length; i++) diff |= sent.charCodeAt(i) ^ want.charCodeAt(i);
  return diff === 0;
}

const FOOD_SYSTEM = `You convert a person's plain-language description of what they ate into structured nutrition data.
Return ONLY a JSON object, no prose, shaped exactly:
{"items":[{"name":string,"qty":number,"unit":string,"cal":number,"protein":number,"carbs":number,"fat":number,"fiber":number}]}
Rules:
- One entry per distinct food. Use the quantity the person states; if they say "a cup", "8 oz", "half of it", estimate grams sensibly and put the human-readable amount in "unit".
- Meat weights are RAW unless they say cooked; rice/pasta are COOKED unless they say dry.
- All macro numbers are for the stated quantity (not per 100g). Round cal to nearest 5, macros to nearest 1.
- Use standard USDA-style values for generic whole foods (chicken, rice, egg) WITHOUT searching.
- For SPECIFIC branded or restaurant items (e.g. "Chipotle chicken bowl", "Quest bar cookies & cream", "Chick-fil-A nuggets"), use web search to find the real published macros, then convert to the quantity eaten.
- If truly unsure, give your best estimate; never return null.
- After any searching, your FINAL message must be ONLY the JSON object, nothing else.
- If the text names no food, return {"items":[]}.`;

async function parseFood(text, env) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: env.AI_MODEL || "claude-haiku-4-5-20251001",
      max_tokens: 1536,
      system: FOOD_SYSTEM,
      tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 3 }],
      messages: [{ role: "user", content: text }],
    }),
  });
  if (!r.ok) {
    const t = await r.text();
    throw new Error("anthropic " + r.status + ": " + t.slice(0, 300));
  }
  const data = await r.json();
  // With web search there can be several text blocks; the JSON is in the LAST one.
  const texts = (data.content || []).filter((b) => b.type === "text" && b.text).map((b) => b.text);
  const raw = (texts.length ? texts[texts.length - 1] : "").trim();
  // pull the JSON object out even if the model wraps it
  const m = raw.match(/\{[\s\S]*\}/);
  let parsed;
  try {
    parsed = JSON.parse(m ? m[0] : raw);
  } catch (e) {
    throw new Error("could not parse model output: " + raw.slice(0, 200));
  }
  return Array.isArray(parsed.items) ? parsed.items : [];
}

const CHAT_TOOLS = [
  { type: "web_search_20250305", name: "web_search", max_uses: 3 },
  { name: "log_food", description: "Log food John ate to today's food log.", input_schema: { type: "object", properties: { items: { type: "array", items: { type: "object", properties: { name: {type:"string"}, amt: {type:"string"}, cal:{type:"number"}, protein:{type:"number"}, carbs:{type:"number"}, fat:{type:"number"}, fiber:{type:"number"} }, required:["name","cal","protein"] } } }, required: ["items"] } },
  { name: "log_weight", description: "Record John's bodyweight for today.", input_schema: { type: "object", properties: { lb: {type:"number"} }, required:["lb"] } },
  { name: "log_lift", description: "Record a strength set.", input_schema: { type: "object", properties: { lift:{type:"string"}, wt:{type:"number"}, reps:{type:"number"} }, required:["lift","wt","reps"] } },
  { name: "remember", description: "Save a durable fact about John for future conversations.", input_schema: { type: "object", properties: { note:{type:"string"} }, required:["note"] } },
  { name: "edit_plan", description: "Change John's running plan: add, resize, move, or remove runs by date. He sees the change instantly on the Run tab.", input_schema: { type:"object", properties:{ changes:{ type:"array", items:{ type:"object", properties:{ date:{type:"string",description:"YYYY-MM-DD of the run to change or add"}, type:{type:"string",enum:["easy","tempo","interval","long","race","shake"]}, mi:{type:"number"}, note:{type:"string"}, moveTo:{type:"string",description:"YYYY-MM-DD to move this run to"}, remove:{type:"boolean"} }, required:["date"] } } }, required:["changes"] } },
  { name: "rebuild_plan", description: "Regenerate John's whole running plan from his profile with any changes: new goal time ('best' clears it), run days, long-run day, workout day, current weekly miles, longest run, build style, or a new race/time-trial result. Paces and every future run recompute. Use when he changes goals or schedule, or after a race he tells you about.", input_schema: { type:"object", properties:{ goalTime:{type:"string",description:"h:mm:ss for the goal race, or 'best'"}, runDays:{type:"array",items:{type:"string"},description:"weekday names e.g. ['Tue','Thu','Sat','Sun']"}, longDay:{type:"string"}, workoutDay:{type:"string"}, weeklyMi:{type:"number"}, longMi:{type:"number"}, push:{type:"boolean"}, resultDist:{type:"string",enum:["1 mi","5K","10K","10 mi","Half","Marathon"]}, resultTime:{type:"string"} } } },
  { name: "edit_race", description: "Add, fix, or remove a race on John's calendar (name is the key).", input_schema: { type:"object", properties:{ name:{type:"string"}, date:{type:"string"}, where:{type:"string"}, dist:{type:"string"}, goal:{type:"boolean"}, done:{type:"boolean"}, result:{type:"string"}, remove:{type:"boolean"} }, required:["name"] } },
  { name: "strava_run_detail", description: "Fetch FULL detail for one of John's Strava activities by its id (ids are in CONTEXT.running.recentActivities): mile splits with pace and HR, laps, best efforts (1K, 1 mile, 5K...), HR zone minutes, cadence, calories, elevation, temperature, perceived exertion, description. Use this whenever he asks to break down, analyze, or compare a run.", input_schema: { type:"object", properties:{ id:{type:"number"} }, required:["id"] } },
  { name: "log_feel", description: "Record how John feels today for the run coach.", input_schema: { type: "object", properties: { mood:{type:"string", enum:["wrecked","tired","good","great"]}, tags:{type:"array", items:{type:"string"}} }, required:["mood"] } },
];
const CLIENT_TOOLS = { log_food:1, log_weight:1, log_lift:1, remember:1, log_feel:1, edit_plan:1, edit_race:1, rebuild_plan:1 };

// Coach-facing calls (chat + today card) can run on a stronger model than food parsing.
function coachModel(env) { return env.COACH_MODEL || env.AI_MODEL || "claude-haiku-4-5-20251001"; }

// `system` may be a string or an array of text blocks (so the big, stable brain block can carry cache_control).
async function anthropic(system, tools, messages, env, opts) {
  const o = opts || {};
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: o.model || env.AI_MODEL || "claude-haiku-4-5-20251001", max_tokens: o.maxTokens || 1024, system, tools, messages }),
  });
  if (!r.ok) { const t = await r.text(); throw new Error("anthropic " + r.status + ": " + t.slice(0, 300)); }
  return r.json();
}

// Rocky's brain: stable across a day, so it goes first and is prompt-cached; the live per-message bits follow uncached.
async function loadBrain(env) { return (await env.PLATFORM_STATE.get(BRAIN_KEY)) || ""; }
function systemWithBrain(base, brain, live) {
  const blocks = [{ type: "text", text: base }];
  if (brain) blocks.push({ type: "text", text: "ROCKY'S BRAIN (what you already know about John; treat as true, current as of its sync):\n\n" + brain, cache_control: { type: "ephemeral" } });
  if (live) blocks.push({ type: "text", text: live });
  return blocks;
}

/* ---------------- Strava ---------------- */
const STRAVA_TOKEN_URL = "https://www.strava.com/oauth/token";

function normAct(a) {
  const mi = (a.distance || 0) / 1609.34;
  const secs = a.moving_time || 0;
  return {
    id: a.id,
    name: String(a.name || "").slice(0, 60),
    type: String(a.sport_type || a.type || "Workout"),
    date: String(a.start_date_local || a.start_date || "").slice(0, 10),
    start: a.start_date_local || a.start_date || null,
    mi: Math.round(mi * 100) / 100,
    min: Math.round(secs / 6) / 10,
    paceSec: mi > 0.1 ? Math.round(secs / mi) : null,
    hr: a.average_heartrate ? Math.round(a.average_heartrate) : null,
    maxHr: a.max_heartrate ? Math.round(a.max_heartrate) : null,
    elevFt: Math.round((a.total_elevation_gain || 0) * 3.281),
    suffer: a.suffer_score || null,
    kj: a.kilojoules || null,
    device: a.device_name || null,
    cadence: a.average_cadence ? Math.round(a.average_cadence * 2) : null, // Strava stores one-foot rpm for runs; x2 = steps/min
    maxSpeedSecMi: a.max_speed ? Math.round(1609.34 / a.max_speed) : null,
    prs: a.pr_count || 0,
    achievements: a.achievement_count || 0,
    hasHr: !!a.has_heartrate,
    workoutType: a.workout_type == null ? null : a.workout_type, // runs: 0 default, 1 race, 2 long run, 3 workout
    city: a.location_city || null,
  };
}

/* Full detail for ONE activity (immutable once uploaded, so cached forever in KV): detail + streams + derived. */
const STREAM_KEYS = "time,distance,heartrate,cadence,altitude,velocity_smooth,grade_smooth,temp";
function hrZones(streams, maxHr) {
  const hr = streams.heartrate, t = streams.time; if (!hr || !t || hr.length < 2) return null;
  const mx = maxHr || Math.max(190, ...hr);
  const z = [0, 0, 0, 0, 0]; // seconds in Z1..Z5 (<60,60-70,70-80,80-90,90+ % of max)
  for (let i = 1; i < hr.length; i++) { const dt = Math.max(0, Math.min(30, t[i] - t[i - 1])); const p = hr[i] / mx; const k = p < .6 ? 0 : p < .7 ? 1 : p < .8 ? 2 : p < .9 ? 3 : 4; z[k] += dt; }
  return { maxHrUsed: mx, minutes: z.map((s) => Math.round(s / 6) / 10) };
}
async function stravaDetail(env, id) {
  const key = "strava:act:" + id;
  const cached = await env.PLATFORM_STATE.get(key);
  if (cached) return JSON.parse(cached);
  const t = await stravaToken(env); if (!t) return null;
  const H = { headers: { Authorization: "Bearer " + t.access_token } };
  const [dr, sr] = await Promise.all([
    fetch("https://www.strava.com/api/v3/activities/" + id + "?include_all_efforts=true", H),
    fetch("https://www.strava.com/api/v3/activities/" + id + "/streams?keys=" + STREAM_KEYS + "&key_by_type=true", H),
  ]);
  if (!dr.ok) throw new Error("strava detail " + dr.status);
  const d = await dr.json();
  const s = sr.ok ? await sr.json() : {};
  const streams = {}; Object.keys(s || {}).forEach((k) => { if (s[k] && Array.isArray(s[k].data)) streams[k] = s[k].data; });
  const mi = (m) => Math.round((m || 0) / 1609.34 * 100) / 100, ft = (m) => Math.round((m || 0) * 3.281);
  const out = {
    id: d.id, name: d.name, type: d.sport_type || d.type, date: String(d.start_date_local || "").slice(0, 10), start: d.start_date_local,
    description: d.description || "", city: d.location_city || null, device: d.device_name || null, gear: d.gear ? d.gear.name : null,
    workoutType: d.workout_type == null ? null : d.workout_type, perceivedExertion: d.perceived_exertion == null ? null : d.perceived_exertion,
    distanceMi: mi(d.distance), movingSec: d.moving_time, elapsedSec: d.elapsed_time,
    paceSec: d.distance > 100 ? Math.round(d.moving_time / (d.distance / 1609.34)) : null,
    avgHr: d.average_heartrate ? Math.round(d.average_heartrate) : null, maxHr: d.max_heartrate ? Math.round(d.max_heartrate) : null,
    cadence: d.average_cadence ? Math.round(d.average_cadence * 2) : null,
    calories: d.calories || null, kj: d.kilojoules || null,
    elevGainFt: ft(d.total_elevation_gain), elevHighFt: d.elev_high != null ? ft(d.elev_high) : null, elevLowFt: d.elev_low != null ? ft(d.elev_low) : null,
    avgTempC: d.average_temp == null ? null : d.average_temp, sufferScore: d.suffer_score || null, prs: d.pr_count || 0, achievements: d.achievement_count || 0,
    splits: (d.splits_standard || []).map((x, i) => ({ n: i + 1, mi: mi(x.distance), movingSec: x.moving_time, elapsedSec: x.elapsed_time,
      paceSec: x.distance > 50 ? Math.round(x.moving_time / (x.distance / 1609.34)) : null, avgHr: x.average_heartrate ? Math.round(x.average_heartrate) : null, elevFt: ft(x.elevation_difference) })),
    laps: (d.laps || []).map((l, i) => ({ n: i + 1, name: l.name, mi: mi(l.distance), movingSec: l.moving_time, paceSec: l.distance > 50 ? Math.round(l.moving_time / (l.distance / 1609.34)) : null, avgHr: l.average_heartrate ? Math.round(l.average_heartrate) : null, maxHr: l.max_heartrate ? Math.round(l.max_heartrate) : null })),
    bestEfforts: (d.best_efforts || []).map((e) => ({ name: e.name, sec: e.elapsed_time, mi: mi(e.distance), pr: e.pr_rank || null })),
    hrZones: hrZones(streams, d.max_heartrate ? Math.max(190, Math.round(d.max_heartrate)) : null),
    streams,
  };
  await env.PLATFORM_STATE.put(key, JSON.stringify(out));
  return out;
}
// What Rocky gets when he asks for a run's detail (no raw streams, they are for charts).
function detailForCoach(x) { if (!x) return null; const c = { ...x }; delete c.streams; return c; }

// Returns the stored token set, refreshing it first if it is (about to be) expired.
async function stravaToken(env) {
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

function athleteOf(t) {
  const a = (t && t.athlete) || null;
  return a ? { id: a.id, name: [a.firstname, a.lastname].filter(Boolean).join(" ").trim() } : null;
}

async function stravaActivities(env, days, force) {
  if (!force) {
    const raw = await env.PLATFORM_STATE.get(STRAVA_ACTS);
    if (raw) {
      const c = JSON.parse(raw);
      if (Date.now() - (c.fetchedAt || 0) < STRAVA_CACHE_MS && (c.days || 0) >= days) return c;
    }
  }
  const t = await stravaToken(env);
  if (!t) return null;
  const after = Math.floor((Date.now() - days * 86400000) / 1000);
  const acts = [];
  for (let page = 1; page <= 3; page++) {
    const r = await fetch("https://www.strava.com/api/v3/athlete/activities?" + new URLSearchParams({ after: String(after), per_page: "100", page: String(page) }),
      { headers: { Authorization: "Bearer " + t.access_token } });
    if (r.status === 401) { await env.PLATFORM_STATE.delete(STRAVA_KEY); throw new Error("strava token rejected; reconnect"); }
    if (!r.ok) throw new Error("strava " + r.status + ": " + (await r.text()).slice(0, 200));
    const batch = await r.json();
    if (!Array.isArray(batch) || !batch.length) break;
    batch.forEach((a) => acts.push(normAct(a)));
    if (batch.length < 100) break;
  }
  acts.sort((a, b) => (a.start < b.start ? 1 : a.start > b.start ? -1 : 0));
  const out = { connected: true, fetchedAt: Date.now(), days, athlete: athleteOf(t), acts };
  await env.PLATFORM_STATE.put(STRAVA_ACTS, JSON.stringify(out));
  return out;
}

async function coachToday(body, env) {
  const brain = await loadBrain(env);
  const data = await anthropic(systemWithBrain(TODAY_SYSTEM, brain, ""), [], [{ role: "user", content: "DATA:\n" + JSON.stringify(body) + "\n\nWrite the card." }], env, { model: coachModel(env), maxTokens: 2000 });
  const texts = (data.content || []).filter((x) => x.type === "text" && x.text).map((x) => x.text);
  const raw = (texts.length ? texts[texts.length - 1] : "").trim();
  const m = raw.match(/\{[\s\S]*\}/);
  let parsed = null;
  try { parsed = JSON.parse(m ? m[0] : raw); } catch (e) {}
  if (!parsed || !parsed.headline) throw new Error("coach returned no card");
  const calls = { go:1, easy:1, rest:1, swap:1, race:1, done:1 };
  return { headline: NO_DASHES(parsed.headline).slice(0, 80), why: NO_DASHES(parsed.why).slice(0, 320), call: calls[parsed.call] ? parsed.call : "go" };
}


// Full-year run history digest for the coach: every run (pace, HR, elevation per mile, efficiency), monthly totals, trends.
// Efficiency = meters per heartbeat (speed / avg HR); rising at similar HR + hills = real aerobic gains.
function runDigest(acts) {
  const isRun = (a) => /run/i.test(a.type) && a.mi >= 0.5 && a.paceSec && a.paceSec >= 300 && a.paceSec <= 1200;
  const runs = (acts || []).filter(isRun).sort((x, y) => (x.date < y.date ? -1 : 1));
  if (!runs.length) return null;
  const fmt = (s) => s ? Math.floor(s / 60) + ":" + String(Math.round(s % 60)).padStart(2, "0") : "-";
  const eff = (a) => a.hr ? Math.round((1609.34 / a.paceSec) * 60 / a.hr * 100) / 100 : null;
  const rows = runs.map((a) => [a.date, a.mi + "mi", fmt(a.paceSec) + "/mi", a.hr ? "HR" + a.hr : "", a.maxHr ? "max" + a.maxHr : "",
    a.elevFt + "ft(" + Math.round(a.elevFt / a.mi) + "ft/mi)", a.cadence ? "cad" + a.cadence : "", eff(a) ? "eff" + eff(a) : "",
    a.workoutType === 1 ? "RACE" : "", a.name].filter(Boolean).join(" "));
  const months = {};
  runs.forEach((a) => { const k = a.date.slice(0, 7); const m = months[k] || (months[k] = { mi: 0, runs: 0, elevFt: 0, sec: 0 }); m.mi += a.mi; m.runs++; m.elevFt += a.elevFt; m.sec += a.paceSec * a.mi; });
  const monthly = Object.keys(months).sort().map((k) => { const m = months[k]; return k + ": " + m.mi.toFixed(1) + "mi, " + m.runs + " runs, " + m.elevFt + "ft climb (" + Math.round(m.elevFt / m.mi) + "ft/mi), avg " + fmt(m.sec / m.mi) + "/mi"; });
  const day = 86400000, now = Date.now();
  const win = (a0, a1) => runs.filter((a) => { const t = Date.parse(a.date + "T12:00:00"); return t >= now - a1 * day && t < now - a0 * day; });
  const sum = (rs) => { const mi = rs.reduce((s, a) => s + a.mi, 0); const hrRs = rs.filter((a) => a.hr); return { mi: Math.round(mi * 10) / 10, runs: rs.length,
    avgPace: mi ? fmt(rs.reduce((s, a) => s + a.paceSec * a.mi, 0) / mi) : "-", avgHr: hrRs.length ? Math.round(hrRs.reduce((s, a) => s + a.hr, 0) / hrRs.length) : null,
    avgEff: hrRs.length ? Math.round(hrRs.reduce((s, a) => s + eff(a), 0) / hrRs.length * 100) / 100 : null,
    ftPerMi: mi ? Math.round(rs.reduce((s, a) => s + a.elevFt, 0) / mi) : null, longest: rs.reduce((m, a) => Math.max(m, a.mi), 0) }; };
  return {
    note: "Every run since the start of his Strava history window. eff = meters per heartbeat (higher = fitter). ft/mi = climbing per mile; he trains almost only on hilly park routes (~80-110 ft/mi), so his flat-road race pace runs faster than his training pace at the same effort.",
    last28: sum(win(0, 28)), prior28: sum(win(28, 56)), thisYear: sum(runs.filter((a) => a.date >= new Date().getFullYear() + "-01-01")),
    monthly, runs: rows
  };
}


async function runDebrief(env, id, force) {
  const key = "debrief:v" + PROMPT_VERSION + ":" + id; // a new prompt version regenerates old debriefs
  if (!force) { const c = await env.PLATFORM_STATE.get(key); if (c) return JSON.parse(c); }
  const det = detailForCoach(await stravaDetail(env, id));
  const sa = await stravaActivities(env, 400, false); const dg = sa && sa.acts ? runDigest(sa.acts) : null;
  const data = await anthropic(DEBRIEF_SYSTEM, [], [{ role: "user", content: "RUN:\n" + JSON.stringify(det) + "\n\nHISTORY:\n" + JSON.stringify(dg) }], env, { model: coachModel(env), maxTokens: 1500 });
  const txt = (data.content || []).filter((x) => x.type === "text").map((x) => x.text).join("");
  const m = txt.match(/\{[\s\S]*\}/); let out = null; try { out = JSON.parse(m ? m[0] : txt); } catch (e) {}
  if (!out || !out.headline) throw new Error("no debrief");
  const nd = NO_DASHES;
  out = { id: id, headline: nd(out.headline).slice(0, 90), bullets: (out.bullets || []).slice(0, 5).map(nd), next: nd(out.next), ts: Date.now() };
  await env.PLATFORM_STATE.put(key, JSON.stringify(out), { expirationTtl: 60 * 86400 });
  return out;
}
async function runInsights(env, body, force) {
  const day = new Date(Date.now() - 4 * 3600000).toISOString().slice(0, 10);
  const key = "insights:v" + PROMPT_VERSION + ":" + day;
  if (!force) { const c = await env.PLATFORM_STATE.get(key); if (c) return JSON.parse(c); }
  const sa = await stravaActivities(env, 400, false); const dg = sa && sa.acts ? runDigest(sa.acts) : null;
  const hsRaw = await env.PLATFORM_STATE.get(HEALTH_KEY); const hs = hsRaw ? JSON.parse(hsRaw) : {};
  const rec = Object.keys(hs).sort().slice(-21).map((d) => hs[d].recovery ? Object.assign({ date: d }, hs[d].recovery, { sleep: undefined }) : null).filter(Boolean);
  const data = await anthropic(INSIGHTS_SYSTEM, [], [{ role: "user", content: "RUN_HISTORY:\n" + JSON.stringify(dg) + "\n\nRECOVERY (Apple Watch, last 21 days):\n" + JSON.stringify(rec) + "\n\nAPP (plan, readiness, shoes, races):\n" + JSON.stringify(body || {}) }], env, { model: coachModel(env), maxTokens: 2500 });
  const txt = (data.content || []).filter((x) => x.type === "text").map((x) => x.text).join("");
  const m = txt.match(/\{[\s\S]*\}/); let out = null; try { out = JSON.parse(m ? m[0] : txt); } catch (e) {}
  if (!out || !out.headline) throw new Error("no insights");
  const nd = NO_DASHES;
  out = { day: day, headline: nd(out.headline), cards: (out.cards || []).slice(0, 6).map((c) => ({ title: nd(c.title), stat: nd(c.stat), meaning: nd(c.meaning) })), focus: nd(out.focus), ts: Date.now() };
  await env.PLATFORM_STATE.put(key, JSON.stringify(out), { expirationTtl: 3 * 86400 });
  return out;
}

async function chatCoach(body, env) {
  const ctx = body.context ? ("CONTEXT (live data):\n" + JSON.stringify(body.context)) : "";
  let hist = "";
  try { const hsRaw = await env.PLATFORM_STATE.get(HEALTH_KEY); const hs = hsRaw ? JSON.parse(hsRaw) : {};
    const rec = Object.keys(hs).sort().slice(-21).map((d) => hs[d].recovery ? Object.assign({ date: d }, hs[d].recovery) : null).filter(Boolean);
    if (rec.length) hist += "RECOVERY (Apple Watch: hrv ms, rhr bpm, sleepHrs, vo2, last 21 days):\n" + JSON.stringify(rec) + "\n\n"; } catch (e) {}
  try { const sa = await stravaActivities(env, 400, false); const dg = sa && sa.acts ? runDigest(sa.acts) : null; if (dg) hist += "RUN_HISTORY (Strava, every run, ~13 months):\n" + JSON.stringify(dg); } catch (e) { hist = ""; }
  const mem = (body.memory && body.memory.length) ? ("MEMORY (durable facts about John):\n- " + body.memory.join("\n- ")) : "";
  const toneLine = body.tone === "direct"
    ? "\n\nTONE: Direct. Be blunt and concise, no fluff, no cheerleading. Get to the point in as few words as possible."
    : "\n\nTONE: Encouraging. Be warm, supportive and motivating, while still concrete.";
  const voiceLine = body.voice
    ? "\n\nSPOKEN MODE: John is talking to you out loud and your reply will be read aloud by a voice. Answer like a person talking: 1 to 4 short natural sentences, no lists, no tables, no headers, no links, no emoji, no symbols. Say numbers the way you'd speak them. If he asks for something long (a full plan, a breakdown), give the short spoken version and say the details are in the chat."
    : "";
  const brain = await loadBrain(env);
  const system = systemWithBrain(COACH_SYSTEM, brain, [ctx, hist, mem].filter(Boolean).join("\n\n") + toneLine + voiceLine);
  // Drop empty/"Done." assistant turns from history: if the model sees itself answering "Done." it copies the pattern.
  const isFiller = (m) => m.role === "assistant" && (!m.content || /^\s*done\.?\s*$/i.test(String(m.content)));
  const raw = (Array.isArray(body.messages) ? body.messages.slice(-24) : []).filter((m) => !isFiller(m));
  // collapse consecutive same-role turns left behind by the filter (API requires alternation)
  const messages = [];
  raw.forEach((m) => {
    const last = messages[messages.length - 1];
    if (last && last.role === m.role && typeof last.content === "string" && typeof m.content === "string") last.content += "\n\n" + m.content;
    else messages.push({ role: m.role, content: m.content });
  });
  while (messages.length && messages[0].role !== "user") messages.shift();

  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  const lastText = typeof (lastUser && lastUser.content) === "string" ? lastUser.content : "";
  const research = /\b(research|deep ?dive|look (it|this|that|them)? ?up|verify|fact.?check|sources?|links?|compare|find me|search)\b/i.test(lastText);
  const tools = CHAT_TOOLS.map((t) => (t.name === "web_search" ? { ...t, max_uses: research ? 8 : 3 } : t));
  const actions = [];
  let replyParts = [];
  const sources = [];
  const stops = [];
  // Agent loop: let the model call client tools (log_food/weight/lift/remember),
  // acknowledge each so its turn continues, and capture the final spoken reply.
  for (let step = 0; step < 4; step++) {
    const data = await anthropic(system, tools, messages, env, { model: coachModel(env), maxTokens: research ? 8000 : 4096 });
    const blocks = data.content || [];
    // collect web-search citations so the app can show real links
    blocks.forEach((b) => { (b.citations || []).forEach((c) => { if (c && c.url && !sources.includes(c.url)) sources.push(c.url); }); });
    // cited text arrives as many adjacent fragments; join with "" so sentences don't break mid-line
    const txt = blocks.filter((b) => b.type === "text" && b.text).map((b) => b.text).join("").replace(/[ \t]+\n/g, "\n").trim();
    if (txt) replyParts.push(txt);
    const clientCalls = blocks.filter((b) => b.type === "tool_use" && CLIENT_TOOLS[b.name]);
    const serverCalls = blocks.filter((b) => b.type === "tool_use" && b.name === "strava_run_detail");
    stops.push(data.stop_reason + (txt ? "" : ":notext"));
    if (data.stop_reason === "pause_turn") { messages.push({ role: "assistant", content: blocks }); continue; }
    if (data.stop_reason !== "tool_use" || (!clientCalls.length && !serverCalls.length)) break;
    // record the actions for the client to actually execute
    clientCalls.forEach((b) => actions.push({ tool: b.name, input: b.input }));
    // server tools run here and hand real data back to the model
    const results = clientCalls.map((b) => ({ type: "tool_result", tool_use_id: b.id, content: "Applied in the app. Now answer John in plain words: confirm what changed and respond to anything else he asked." }));
    for (const b of serverCalls) {
      let content = "Not found.";
      try { const det = detailForCoach(await stravaDetail(env, Number(b.input && b.input.id))); if (det) content = JSON.stringify(det); } catch (e) { content = "Error: " + String(e.message || e); }
      results.push({ type: "tool_result", tool_use_id: b.id, content });
    }
    messages.push({ role: "assistant", content: blocks });
    messages.push({ role: "user", content: results });
  }
  let reply = replyParts.join("\n").trim();
  if (!reply) {
    // Model ended its turn with no words. Ask once more for an actual answer.
    try {
      const note = "(Note: your last turn had no text. Reply to John's last message now in plain words.)";
      const retry = messages.slice();
      const last = retry[retry.length - 1];
      if (last && last.role === "user") {
        retry[retry.length - 1] = typeof last.content === "string"
          ? { role: "user", content: last.content + "\n\n" + note }
          : { role: "user", content: [...last.content, { type: "text", text: note }] };
      } else retry.push({ role: "user", content: note });
      const data = await anthropic(system, tools, retry, env, { model: coachModel(env), maxTokens: 4096 });
      reply = (data.content || []).filter((b) => b.type === "text" && b.text).map((b) => b.text).join("").trim();
      stops.push("retry:" + data.stop_reason + (reply ? "" : ":notext"));
    } catch (e) { stops.push("retry:error:" + String(e.message || e).slice(0, 80)); }
  }
  if (!reply) reply = actions.length ? "Updated it in the app." : "Sorry, I glitched there. Ask me again?";
  if (sources.length && !/sources?:/i.test(reply)) reply += "\n\nSources:\n" + sources.slice(0, 8).join("\n");
  return { reply, actions, sources, stops };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(env) });
    if (url.pathname === "/healthz") return json({ ok: true }, 200, env);

    // Strava sends the browser here after Authorize. No Bearer header is possible on a
    // redirect, so the one-time `state` nonce we minted in /strava/connect is the auth.
    if (url.pathname === "/strava/callback" && request.method === "GET") {
      const appUrl = (env.APP_URL || "https://jozuna19.github.io/the-platform/");
      const bounce = (q) => Response.redirect(appUrl + "?strava=" + q, 302);
      const code = url.searchParams.get("code"), state = url.searchParams.get("state");
      if (url.searchParams.get("error") || !code || !state) return bounce("error");
      const ok = await env.PLATFORM_STATE.get("strava:state:" + state);
      if (!ok) return bounce("error");
      await env.PLATFORM_STATE.delete("strava:state:" + state);
      try {
        const r = await fetch(STRAVA_TOKEN_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({ client_id: env.STRAVA_CLIENT_ID, client_secret: env.STRAVA_CLIENT_SECRET, code, grant_type: "authorization_code" }),
        });
        if (!r.ok) return bounce("error");
        const tok = await r.json();
        await env.PLATFORM_STATE.put(STRAVA_KEY, JSON.stringify(tok));
        await env.PLATFORM_STATE.delete(STRAVA_ACTS);
        return bounce("connected");
      } catch (e) { return bounce("error"); }
    }

    if (!authorized(request, env)) return json({ error: "unauthorized" }, 401, env);

    try {
      if (url.pathname === "/strava/connect" && request.method === "POST") {
        if (!env.STRAVA_CLIENT_ID || !env.STRAVA_CLIENT_SECRET) return json({ error: "strava not configured" }, 500, env);
        const state = crypto.randomUUID();
        await env.PLATFORM_STATE.put("strava:state:" + state, "1", { expirationTtl: 600 });
        const authUrl = "https://www.strava.com/oauth/authorize?" + new URLSearchParams({
          client_id: env.STRAVA_CLIENT_ID, redirect_uri: url.origin + "/strava/callback",
          response_type: "code", approval_prompt: "auto", scope: "read,activity:read_all", state,
        });
        return json({ url: authUrl }, 200, env);
      }
      if (url.pathname === "/strava/status" && request.method === "GET") {
        const raw = await env.PLATFORM_STATE.get(STRAVA_KEY);
        if (!raw) return json({ connected: false }, 200, env);
        const t = JSON.parse(raw);
        return json({ connected: true, athlete: athleteOf(t), expiresAt: t.expires_at || null }, 200, env);
      }
      if (url.pathname === "/strava/activities" && request.method === "GET") {
        const days = Math.min(400, Math.max(7, parseInt(url.searchParams.get("days") || "70", 10) || 70));
        const force = url.searchParams.get("force") === "1";
        const out = await stravaActivities(env, days, force);
        return json(out || { connected: false }, 200, env);
      }
      if (url.pathname.startsWith("/strava/activity/") && request.method === "GET") {
        const id = Number(url.pathname.split("/").pop());
        if (!id) return json({ error: "bad id" }, 400, env);
        const out = await stravaDetail(env, id);
        return json(out || { error: "not connected" }, out ? 200 : 409, env);
      }
      if (url.pathname === "/strava/disconnect" && request.method === "POST") {
        await env.PLATFORM_STATE.delete(STRAVA_KEY);
        await env.PLATFORM_STATE.delete(STRAVA_ACTS);
        return json({ ok: true }, 200, env);
      }
      if (url.pathname === "/brain" && request.method === "PUT") {
        // Rocky (desktop) pushes the coach-brain markdown. Plain text body; capped so a bad push can't blow up the prompt.
        const text = (await request.text()).slice(0, 60000);
        await env.PLATFORM_STATE.put(BRAIN_KEY, text);
        return json({ ok: true, chars: text.length, savedAt: new Date().toISOString() }, 200, env);
      }
      if (url.pathname === "/brain" && request.method === "GET") {
        const text = await loadBrain(env);
        return json({ chars: text.length, text }, 200, env);
      }
      if (url.pathname === "/ai/debrief" && request.method === "POST") {
        const b = await request.json(); const id = Number(b.id);
        if (!id) return json({ error: "id required" }, 400, env);
        try { return json(await runDebrief(env, id, !!b.force), 200, env); } catch (e) { return json({ error: String(e.message || e) }, 502, env); }
      }
      if (url.pathname === "/ai/insights" && request.method === "POST") {
        const b = await request.json();
        try { return json(await runInsights(env, b.app || {}, !!b.force), 200, env); } catch (e) { return json({ error: String(e.message || e) }, 502, env); }
      }
      if (url.pathname === "/ai/today" && request.method === "POST") {
        const body = await request.json();
        const card = await coachToday(body, env);
        return json(card, 200, env);
      }
      if (url.pathname === "/state" && (request.method === "GET" || request.method === "PUT")) {
        // one writer at a time, with a revision check (state.js)
        const r = env.STATE_STORE
          ? await env.STATE_STORE.get(env.STATE_STORE.idFromName("john")).fetch("https://state-store/", { method: request.method, headers: request.headers, body: request.method === "PUT" ? await request.text() : undefined })
          : await stateFallback(request, env);
        const headers = { "Content-Type": "application/json", ...cors(env) };
        const rev = r.headers.get(REV_HEADER);
        if (rev != null) headers[REV_HEADER] = rev;
        return new Response(await r.text(), { status: r.status, headers });
      }
      if (url.pathname === "/ai/parse" && request.method === "POST") {
        const { text } = await request.json();
        if (!text || !text.trim()) return json({ items: [] }, 200, env);
        const items = await parseFood(text.trim(), env);
        return json({ items }, 200, env);
      }
      if (url.pathname === "/ai/voices" && request.method === "GET") {
        // ElevenLabs voices available on John's account (premade + any he added). Key stays server side.
        if (!env.ELEVENLABS_API_KEY) return json({ configured: false, voices: [] }, 200, env);
        const r = await fetch("https://api.elevenlabs.io/v1/voices", { headers: { "xi-api-key": env.ELEVENLABS_API_KEY } });
        if (!r.ok) return json({ configured: true, error: "elevenlabs " + r.status, voices: [] }, 200, env);
        const d = await r.json();
        const voices = (d.voices || []).map((v) => ({ id: v.voice_id, name: v.name, labels: v.labels || {}, preview: v.preview_url || "" }));
        return json({ configured: true, voices }, 200, env);
      }
      if (url.pathname === "/ai/tts" && request.method === "POST") {
        // Text in, MP3 out. Used by the app to speak Rocky's replies in a real voice.
        if (!env.ELEVENLABS_API_KEY) return json({ error: "no_key" }, 501, env);
        const { text, voiceId } = await request.json();
        const clean = String(text || "").slice(0, 1500);
        if (!clean.trim()) return json({ error: "empty" }, 400, env);
        const vid = String(voiceId || env.ELEVENLABS_VOICE_ID || "").replace(/[^A-Za-z0-9]/g, "");
        if (!vid) return json({ error: "no_voice" }, 400, env);
        const r = await fetch("https://api.elevenlabs.io/v1/text-to-speech/" + vid + "?output_format=mp3_44100_64", {
          method: "POST",
          headers: { "xi-api-key": env.ELEVENLABS_API_KEY, "Content-Type": "application/json", Accept: "audio/mpeg" },
          body: JSON.stringify({ text: clean, model_id: env.ELEVENLABS_MODEL || "eleven_turbo_v2_5",
            voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.15, use_speaker_boost: true } }),
        });
        if (!r.ok) { const t = await r.text(); return json({ error: "elevenlabs " + r.status, detail: t.slice(0, 200) }, 502, env); }
        return new Response(r.body, { status: 200, headers: { "Content-Type": "audio/mpeg", "Cache-Control": "no-store", ...cors(env) } });
      }
      if (url.pathname === "/ai/chat" && request.method === "POST") {
        const body = await request.json();
        const out = await chatCoach(body, env);
        return json(out, 200, env);
      }
      if (url.pathname === "/ai/digest" && request.method === "POST") {
        const s = await request.json();
        const sys = digestSystem(s);
        const data = await anthropic(sys, [], [{ role: "user", content: "Write the recap." }], env);
        const texts = (data.content || []).filter((x) => x.type === "text" && x.text).map((x) => x.text);
        return json({ text: (texts.join("\n") || "").trim() || "No recap available." }, 200, env);
      }
      if (url.pathname === "/ai/suggest" && request.method === "POST") {
        const b = await request.json();
        const sys = suggestSystem(b);
        const data = await anthropic(sys, [], [{ role: "user", content: "Suggest now." }], env);
        const texts = (data.content || []).filter((x) => x.type === "text" && x.text).map((x) => x.text);
        const raw = (texts.length ? texts[texts.length - 1] : "").trim();
        const m = raw.match(/\{[\s\S]*\}/);
        let parsed = { suggestions: [] };
        try { parsed = JSON.parse(m ? m[0] : raw); } catch (e) {}
        return json({ suggestions: Array.isArray(parsed.suggestions) ? parsed.suggestions.slice(0, 2) : [] }, 200, env);
      }
      if (url.pathname === "/health" && request.method === "GET") {
        // App reads Apple Health data (never writes it).
        const raw = await env.PLATFORM_STATE.get(HEALTH_KEY);
        return json(raw ? JSON.parse(raw) : {}, 200, env);
      }
      if (url.pathname === "/health" && request.method === "POST") {
        // Apple Health push. Own KV key so the app's /state sync can't overwrite it.
        // Accepts Health Auto Export's {data:{workouts:[...],metrics:[...]}} or a simple
        // {date,kcalToday,workout} shape (iOS Shortcut). One writer at a time, see health.js.
        const store = env.HEALTH_STORE.get(env.HEALTH_STORE.idFromName("john"));
        const r = await store.fetch("https://health-store/", { method: "POST", headers: request.headers, body: await request.text() });
        return json(await r.json(), r.status, env);
      }
      return json({ error: "not found" }, 404, env);
    } catch (e) {
      return json({ error: String(e.message || e) }, 500, env);
    }
  },
};
