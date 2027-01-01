/**
 * Apple Health ingest (POST /health). Contract and merge rules: worker/HEALTH.md.
 *
 * KV "health:john" is keyed by local date. The app and coach read:
 *   { kcalToday, workouts:[{id,type,kcal,min,mi,start,end,raw,ts}], metrics:{steps,move,exerciseMin,distanceMi},
 *     recovery:{hrv,rhr,vo2,resp,walkHr,sleepHrs,sleep}, body:{weightLb,at}, updated }
 * The other keys (samples, totals, rsamples, sleepSegs, kcalManual, dupIds) are merge bookkeeping.
 */

export const HEALTH_KEY = "health:john";
const TZ = "America/New_York";
const DAY_MS = 86400000;
const CHUNK = 500000; // Durable Object storage caps a value at 2 MB

const SUM = { step_count: "steps", active_energy: "move", apple_exercise_time: "exerciseMin", walking_running_distance: "distanceMi" };
const AVG = { heart_rate_variability: "hrv", resting_heart_rate: "rhr", vo2_max: "vo2", respiratory_rate: "resp", walking_heart_rate_average: "walkHr" };
const WEIGHT = { weight_body_mass: true, body_mass: true };
const UNIT = { kj: 1 / 4.184, km: 0.621371, m: 1 / 1609.344, kg: 2.2046226 };

const num = (v) => { const n = parseFloat(v); return isNaN(n) ? null : n; };
const round = (v, places) => Math.round(v * 10 ** places) / 10 ** places;
const total = (values) => values.reduce((a, b) => a + b, 0);
const convert = (v, units) => (v === null ? null : v * (UNIT[String(units || "").toLowerCase()] || 1));
const quantity = (q) => (q == null ? null : convert(num(q.qty != null ? q.qty : q), q.units));

const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
// The calendar day a moment falls on for John. The zone's own rules, so summer time is right too.
export const dayInNewYork = (ms) => dayFormat.format(new Date(ms));

// Stamps with an offset already carry the phone's local date. UTC ("Z") stamps do not.
function localDay(stamp, now) {
  const s = String(stamp || "").trim();
  if (!s) return dayInNewYork(now);
  if (/Z$/i.test(s) && !isNaN(Date.parse(s))) return dayInNewYork(Date.parse(s));
  return s.slice(0, 10);
}

const hourFormat = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" });
// The night a sleep segment belongs to, by its end: after 6 pm it is the next morning's. Both the day and the hour are
// John's, so a UTC ("Z") stamp is converted before either is read.
function nightOf(end, now) {
  const s = String(end).trim(), day = localDay(s, now), utc = /Z$/i.test(s) ? Date.parse(s) : NaN;
  const hour = isNaN(utc) ? +(s.match(/^\d{4}-\d\d-\d\d[ T](\d\d)/) || [])[1] : +hourFormat.format(new Date(utc));
  return hour >= 18 ? new Date(Date.parse(day) + DAY_MS).toISOString().slice(0, 10) : day;
}

function millis(stamp) {
  const iso = String(stamp || "").replace(/^(\d{4}-\d\d-\d\d) (\d\d:\d\d(?::\d\d(?:\.\d+)?)?)(?: ?([+-]\d\d):?(\d\d))?$/,
    (_, d, t, h, m) => d + "T" + t + (h ? h + ":" + m : ""));
  return Date.parse(iso);
}

/* ---------- daily metrics ---------- */

// A daily total restates the whole day, so it replaces what is stored. "Since Last Sync" never does,
// because it only covers what is new.
function isDailyTotal(points, headers) {
  if (/since/i.test(headers.period)) return false;
  if (/^da/i.test(headers.aggregation)) return true;
  if (/^(min|sec|hour|false)/i.test(headers.aggregation)) return false;
  return points.length === 1 && /^\d{4}-\d\d-\d\d(?:$|[ T]00:00(?::00)?(?![\d:]))/.test(points[0].stamp);
}

function byDay(data, now, value) {
  const days = {};
  (data || []).forEach((pt, idx) => {
    const q = value(pt);
    if (q === null) return;
    const stamp = String(pt.date || pt.start || "");
    const date = localDay(stamp, now);
    (days[date] || (days[date] = [])).push({ q, stamp, idx });
  });
  return days;
}

function addSum(day, key, points, daily) {
  day.metrics = day.metrics || {};
  day.samples = day.samples || {};
  day.totals = day.totals || {};
  // Samples are pruned after a few days. The stored number is then a floor, so a late partial sync cannot shrink it.
  if (day.metrics[key] != null && !day.samples[key]) day.totals[key] = day.metrics[key];
  if (daily) {
    day.totals[key] = total(points.map((p) => p.q));
    delete day.samples[key];
  } else {
    const bag = day.samples[key] || (day.samples[key] = {});
    points.forEach((p) => { bag[p.stamp || key + p.idx] = p.q; });
  }
  day.metrics[key] = Math.max(day.totals[key] || 0, total(Object.values(day.samples[key] || {})));
}

function addAverage(day, key, points, daily) {
  day.rsamples = day.rsamples || {};
  const bag = daily || !day.rsamples[key] ? (day.rsamples[key] = {}) : day.rsamples[key];
  points.forEach((p) => { bag[p.stamp || key + p.idx] = p.q; });
}

function addWeight(day, points, daily) {
  points.forEach((p) => {
    if (daily || !day.body || p.stamp >= day.body.at) day.body = { weightLb: round(p.q, 1), at: p.stamp };
  });
}

/* ---------- sleep ---------- */

function stageOf(value) {
  const s = String(value).toLowerCase().replace(/[^a-z]/g, "");
  return ["inbed", "awake", "deep", "rem", "core"].find((x) => s.includes(x)) || "asleep";
}

// Hours covered by the segments in `stages`. Overlaps (Watch and iPhone both recording) count once.
function hours(segments, stages) {
  const rows = segments.filter((s) => stages.includes(s.stage));
  const timed = rows.filter((s) => s.a !== null && s.b !== null).sort((x, y) => x.a - y.a);
  let ms = 0, end = -Infinity;
  timed.forEach((s) => { if (s.b > end) { ms += s.b - Math.max(s.a, end); end = s.b; } });
  return round(ms / 3600000 + total(rows.filter((s) => !timed.includes(s)).map((s) => s.qty || 0)), 2);
}

// Keep the longest reading of a night: a date-range export can cut off the hours before midnight.
function setNight(day, night) {
  if (!(night.asleep > 0)) return;
  day.rsamples = day.rsamples || {};
  if (day.rsamples.sleep && day.rsamples.sleep.asleep > night.asleep) return;
  day.rsamples.sleep = night;
}

function addSleep(getDay, data, now, touched) {
  const nights = new Set();
  (data || []).forEach((pt) => {
    if (pt.totalSleep == null && typeof pt.value === "string" && num(pt.value) === null) {
      const start = pt.startDate || pt.start || "", end = pt.endDate || pt.end || "";
      const a = millis(start), b = millis(end);
      const date = !pt.sleepEnd && end ? nightOf(end, now) : localDay(pt.sleepEnd || start, now);
      const day = getDay(date);
      day.sleepSegs = day.sleepSegs || {};
      day.sleepSegs[start + "|" + end] = { stage: stageOf(pt.value), a: isNaN(a) ? null : a, b: isNaN(b) ? null : b, qty: num(pt.qty) };
      nights.add(date);
      return;
    }
    const asleep = num(pt.totalSleep != null ? pt.totalSleep : (pt.asleep != null ? pt.asleep : pt.qty));
    if (asleep === null) return;
    const date = localDay(pt.date || pt.sleepEnd || pt.endDate || pt.start, now);
    setNight(getDay(date), { asleep, deep: num(pt.deep), rem: num(pt.rem), core: num(pt.core), awake: num(pt.awake), inBed: num(pt.inBed) });
    touched.add(date);
  });
  nights.forEach((date) => {
    const day = getDay(date), segs = Object.values(day.sleepSegs);
    setNight(day, {
      asleep: hours(segs, ["asleep", "core", "rem", "deep"]),
      deep: hours(segs, ["deep"]), rem: hours(segs, ["rem"]), core: hours(segs, ["core"]),
      awake: hours(segs, ["awake"]), inBed: hours(segs, ["inbed"]) || null,
    });
    touched.add(date);
  });
}

function refreshRecovery(day) {
  const rec = { ...(day.recovery || {}) };
  Object.entries(day.rsamples || {}).forEach(([key, bag]) => {
    if (key === "sleep") { rec.sleepHrs = bag.asleep; rec.sleep = bag; return; }
    const values = Object.values(bag);
    if (values.length) rec[key] = round(total(values) / values.length, 1);
  });
  if (Object.keys(rec).length) day.recovery = rec;
}

/* ---------- workouts ---------- */

// keep EVERYTHING Health Auto Export sends about the workout (avg/max HR, steps, elevation, speed, weather...),
// minus per-sample arrays (route, heartRateData...) so the store stays small.
function slim(v, depth) {
  if (Array.isArray(v)) return v.length > 24 ? undefined : v.map((x) => slim(x, depth + 1)).filter((x) => x !== undefined);
  if (!v || typeof v !== "object") return v;
  if (depth > 3) return undefined;
  const out = {};
  Object.keys(v).forEach((k) => { const s = slim(v[k], depth + 1); if (s !== undefined) out[k] = s; });
  return out;
}

function toWorkout(w, date, now) {
  const energy = w.activeEnergyBurned || w.activeEnergy || {};
  const distance = quantity(w.distance || w.totalDistance || w.walkingRunningDistance || null);
  return {
    id: String(w.id || ((w.name || "") + (w.start || ""))),
    type: String(w.name || "Workout").slice(0, 40),
    kcal: Math.round(quantity(energy) || quantity(w.totalEnergy) || 0),
    min: Math.round((num(w.duration) || 0) / 60),
    mi: distance === null ? null : round(distance, 2),
    start: String(w.start || w.end || date),
    end: w.end ? String(w.end) : null,
    raw: slim(w, 0),
    ts: now,
  };
}

function kind(type) {
  const t = String(type || "").toLowerCase();
  if (/run|jog/.test(t)) return "run";
  if (/walk|hik/.test(t)) return "walk";
  if (/cycl|bik|ride/.test(t)) return "ride";
  if (/strength|weight|lift/.test(t)) return "lift";
  return t.replace(/indoor|outdoor/g, "").trim();
}

function span(w) {
  if (!/\d\d:\d\d/.test(w.start || "")) return null;
  const a = millis(w.start);
  let b = millis(w.end);
  if (!(b > a)) b = a + (w.min || 0) * 60000;
  return b > a ? [a, b] : null;
}

// The same session saved twice (Watch and Strava both write to Apple Health).
function sameSession(x, y) {
  const a = span(x), b = span(y);
  if (!a || !b || kind(x.type) !== kind(y.type)) return false;
  return Math.min(a[1], b[1]) - Math.max(a[0], b[0]) > 0.5 * Math.min(a[1] - a[0], b[1] - b[0]);
}

const owns = (w, id) => w.id === id || (w.dupIds || []).includes(id);
const richness = (w) => Object.keys(w.raw || {}).length;

// `newer` wins wherever it actually has a value.
function overlay(older, newer) {
  const out = { ...older };
  Object.entries(newer).forEach(([k, v]) => {
    if (v == null || ((k === "kcal" || k === "min") && !v)) return;
    out[k] = v;
  });
  if (older.raw || newer.raw) out.raw = { ...older.raw, ...newer.raw };
  return out;
}

function fill(primary, other) {
  const out = overlay(other, primary);
  const ids = new Set([...(primary.dupIds || []), ...(other.dupIds || []), other.id]);
  ids.delete(out.id);
  if (ids.size) out.dupIds = [...ids];
  return out;
}

/** Returns true when the workout is new rather than an update of one already stored. */
function upsertWorkout(hs, getDay, edit, date, incoming) {
  const found = [];
  Object.keys(hs).forEach((d) => (hs[d].workouts || []).forEach((w) => {
    if (owns(w, incoming.id) || sameSession(w, incoming)) found.push({ d, w });
  }));
  found.sort((x, y) => Number(owns(y.w, incoming.id)) - Number(owns(x.w, incoming.id)));

  let merged = incoming, target = date;
  if (found.length) {
    const [first, ...rest] = found;
    if (first.w.id === incoming.id) {
      merged = overlay(first.w, incoming);
    } else if (owns(first.w, incoming.id) || richness(first.w) >= richness(incoming)) {
      merged = fill(first.w, incoming);
      target = first.d;
    } else {
      merged = fill(incoming, first.w);
    }
    rest.forEach((other) => { merged = fill(merged, other.w); });
  }

  getDay(target);
  edit(target);
  // An update keeps its place in the day's list.
  const at = found.length && found[0].d === target ? hs[target].workouts.indexOf(found[0].w) : -1;
  found.forEach(({ d, w }) => { edit(d); hs[d].workouts.splice(hs[d].workouts.indexOf(w), 1); });
  hs[target].workouts.splice(at < 0 ? hs[target].workouts.length : at, 0, merged);
  return !found.length;
}

/* ---------- merge ---------- */

/** Merges one POST /health body into the stored object (mutates it). Returns the `imported` count. */
export function mergeHealth(hs, body, headers = {}, now = Date.now()) {
  const head = { aggregation: headers.aggregation || "", period: headers.period || "" };
  const getDay = (d) => {
    const day = hs[d] || (hs[d] = { kcalToday: 0, workouts: [] });
    day.workouts = day.workouts || [];
    return day;
  };
  const burned = (d) => total((hs[d].workouts || []).map((w) => w.kcal || 0));
  const edited = new Set();
  // Call before changing a day's workouts: a total above their sum was typed in by a Shortcut and must survive.
  const edit = (d) => {
    if (edited.has(d)) return;
    edited.add(d);
    if (hs[d].kcalManual == null && hs[d].kcalToday > burned(d)) hs[d].kcalManual = hs[d].kcalToday;
  };
  const refreshKcal = (d) => { hs[d].kcalToday = Math.max(burned(d), hs[d].kcalManual || 0); };
  const touched = new Set();
  let imported = 0;

  if (body.data && (Array.isArray(body.data.workouts) || Array.isArray(body.data.metrics))) {
    // Health Auto Export
    (body.data.workouts || []).forEach((w) => {
      const date = localDay(w.start || w.end, now);
      if (upsertWorkout(hs, getDay, edit, date, toWorkout(w, date, now))) imported++;
    });
    edited.forEach(refreshKcal);
    edited.forEach((d) => touched.add(d));

    (body.data.metrics || []).forEach((m) => {
      const name = String(m.name || "").toLowerCase();
      if (name === "sleep_analysis") return addSleep(getDay, m.data, now, touched);
      const sumKey = SUM[name], avgKey = AVG[name], weight = WEIGHT[name];
      if (!sumKey && !avgKey && !weight) return;
      const days = byDay(m.data, now, (pt) => convert(num(pt.qty != null ? pt.qty : (avgKey ? pt.Avg : null)), m.units));
      Object.entries(days).forEach(([date, points]) => {
        const day = getDay(date), daily = isDailyTotal(points, head);
        if (sumKey) addSum(day, sumKey, points, daily);
        else if (avgKey) addAverage(day, avgKey, points, daily);
        else addWeight(day, points, daily);
        touched.add(date);
      });
    });
    touched.forEach((d) => { refreshRecovery(hs[d]); hs[d].updated = now; });

    // Drop merge bookkeeping for days that have gone quiet, to keep the store small.
    const cut = localDay("", now - 4 * DAY_MS);
    Object.keys(hs).forEach((d) => {
      if (d < cut && now - (hs[d].updated || 0) > DAY_MS) { delete hs[d].samples; delete hs[d].sleepSegs; }
    });
    return imported;
  }

  // simple Shortcut shape
  const date = localDay(body.date, now);
  const day = getDay(date);
  const kcalToday = num(body.kcalToday);
  if (kcalToday !== null) day.kcalToday = day.kcalManual = Math.round(kcalToday);
  const b = body.workout;
  if (b && (b.type || b.kcal != null)) {
    const w = { type: String(b.type || "Workout").slice(0, 40), kcal: Math.round(num(b.kcal) || 0), min: Math.round(num(b.min) || 0), ts: now };
    const same = day.workouts.find((x) => (b.id ? x.id === String(b.id) : !x.start && x.type === w.type && x.kcal === w.kcal && x.min === w.min));
    edit(date);
    if (same) Object.assign(same, w);
    else day.workouts.push({ id: String(b.id || now), ...w });
    if (kcalToday === null) refreshKcal(date);
  }
  day.updated = now;
  return 1;
}

/* ---------- serialized writer ---------- */

async function digest(text) {
  const bytes = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Durable Object that applies one POST /health at a time. Its storage holds the current copy and KV
 * "health:john" stays a mirror in the same format, so every reader is unchanged.
 */
export class HealthStore {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.queue = Promise.resolve();
  }

  fetch(request) {
    // KV awaits would otherwise let requests interleave.
    const run = this.queue.then(() => this.ingest(request));
    this.queue = run.catch(() => {});
    return run;
  }

  async ingest(request) {
    try {
      const body = await request.json();
      const { hs, seed } = await this.load();
      const imported = mergeHealth(hs, body, {
        aggregation: request.headers.get("automation-aggregation"),
        period: request.headers.get("automation-period"),
      });
      await this.save(hs, seed);
      return Response.json({ ok: true, imported });
    } catch (e) {
      return Response.json({ error: String(e.message || e) }, { status: 500 });
    }
  }

  async load() {
    const kv = await this.env.PLATFORM_STATE.getWithMetadata(HEALTH_KEY);
    const meta = await this.ctx.storage.get("meta");
    // A KV value without our metadata was written by something else (the old Worker, or a manual edit).
    // Adopt it once. `seed` stops a stale cached read of that same value from undoing later writes.
    const foreign = kv.value && !kv.metadata ? await digest(kv.value) : null;
    if (!meta || (foreign && foreign !== meta.seed)) return { hs: JSON.parse(kv.value || "{}"), seed: foreign };
    const keys = Array.from({ length: meta.chunks }, (_, i) => "c" + i);
    const parts = await this.ctx.storage.get(keys);
    return { hs: JSON.parse(keys.map((k) => parts.get(k)).join("")), seed: meta.seed };
  }

  async save(hs, seed) {
    const json = JSON.stringify(hs);
    const entries = { meta: { chunks: Math.ceil(json.length / CHUNK), seed } };
    for (let i = 0; i * CHUNK < json.length; i++) entries["c" + i] = json.slice(i * CHUNK, (i + 1) * CHUNK);
    await this.ctx.storage.put(entries);
    // KV allows one write per second per key.
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.env.PLATFORM_STATE.put(HEALTH_KEY, json, { metadata: { writer: "health-store" } });
      } catch (e) {
        if (attempt === 4) throw e;
        await new Promise((resolve) => setTimeout(resolve, 1100 * attempt));
      }
    }
  }
}
