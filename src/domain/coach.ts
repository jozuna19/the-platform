/* Everything that crosses the /ai/* contract: what the coach is told, and applying what it asks for.
 * Field names match the classic app; the Worker's prompts read them. */
import type { ChatMessage, DayKind, Doc, Food, Race, RunType } from "../data/types";
import type { Store } from "../data/store";
import { addDays, dowOf, gapDays } from "./dates";
import { DAY_KINDS, isDayDone, chosenKind, plannedKind, sessionFor, SPLIT_RUN_DAYS, splitRunSchedule } from "./training";
import { addFoods, burnedOn, dayType, foodOn, foodStreak, targetsFor, totals } from "./food";
import { GOAL_RANGE, START_WEIGHT, weighIns } from "./body";
import * as run from "./run";
import { buildWeekText } from "./marathon";

/* Part of the today card's cache key. Bump with the Worker's PROMPT_VERSION (worker/src/prompts.js) so
 * cards written from an older profile regenerate. */
export const COACH_PROMPT_VERSION = 2;
/* chat kept on the device (sync.js keeps the same window in the cloud), and how much of it goes to /ai/chat */
export const CHAT_KEEP = 100;
export const CHAT_SEND = 24;
/* a research reply (several web searches) can take a while; past this the coach stops waiting */
export const CHAT_TIMEOUT_MS = 120000;

export const MOODS: [string, string][] = [["wrecked", "Wrecked"], ["tired", "Tired"], ["good", "Good"], ["great", "Great"]];
export const FEEL_TAGS = ["sore legs", "slept bad", "cramping", "stressed"];
export const DOW_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function stampText(ms: number) {
  return new Date(ms).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

function budget(store: Store, k: string) {
  const db = store.db;
  const planned = run.planFor(db, k);
  const type = dayType(db, k, planned);
  const target = targetsFor(db, type);
  const burned = burnedOn(store.health, k);
  return { type, target, burned, calTarget: target.cal + (db.settings.eatBack ? burned : 0), eaten: totals(foodOn(db, k)) };
}

function recentSessions(db: Doc, today: string, n: number) {
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const k = addDays(today, -i), kind = chosenKind(db, k);
    if (!kind) continue;
    const info = DAY_KINDS[kind], e = db.log[k] || {}, ex = e.exercises || [];
    out.push(k + " " + info.name + (info.rest ? "" : info.cardio ? (e.done ? " (done)" : " (not logged)")
      : " · " + ex.length + " ex · " + ex.reduce((a, x) => a + Math.min(x.done || 0, x.target || 0), 0) + " sets" + (e.finished ? " · finished" : "") + (ex.length ? ": " + ex.map((x) => x.name).join(", ") : "")));
  }
  return out;
}
export const feelFor = (db: Doc, k: string) => db.feel?.[k] || null;

export function setFeel(store: Store, k: string, mood: string | null, tags: string[] | null) {
  store.update((db) => {
    const f = db.feel[k] || { mood: null, tags: [] };
    db.feel[k] = { ...f, mood: mood || f.mood, tags: tags || f.tags, ts: Date.now() };
  });
}

function weekOfPlan(db: Doc, today: string) {
  const wk = run.planWeek(db, today), span = run.planSpan(db);
  return wk >= 1 && wk <= span.weeks ? (buildWeekText(today) || wk + " of " + span.weeks) + " (" + run.planPhase(db, wk) + ")" : wk < 1 ? "plan starts " + span.start : "plan complete";
}
function thisWeek(store: Store, today: string) {
  const monday = addDays(today, -((dowOf(today) + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => {
    const k = addDays(monday, i), p = run.planFor(store.db, k);
    return { k, p, done: p ? run.planDone(store.strava, p) : null };
  }).filter((x) => x.p);
}
const raceLine = (today: string) => (r: Race) => r.name + " · " + r.d + " · in " + gapDays(today, r.d) + "d" + (r.goal ? " (GOAL)" : "");

/* the card is regenerated only when one of these changes */
export function coachKey(store: Store, today: string) {
  const db = store.db, p = run.planFor(db, today), f = feelFor(db, today), d = p ? run.planDone(store.strava, p) : null;
  return ["p" + COACH_PROMPT_VERSION, today, p ? p.type + p.mi : "none", f ? (f.mood || "") + "|" + (f.tags || []).join(",") : "", d ? "done" : "todo",
    run.trainStreak(store.strava, today), isDayDone(db, today) ? "lift" : "", Math.round(totals(foodOn(db, today)).cal / 300)].join("#");
}

export function todayPayload(store: Store, today: string, now = new Date()) {
  const { db, strava, health } = store;
  const p = run.planFor(db, today), kind = chosenKind(db, today), done = p ? run.planDone(strava, p) : null;
  const tot = totals(foodOn(db, today)), hd = health[today] || {}, m = hd.metrics || {};
  const since = addDays(today, -14), zones = run.curZones(db, strava, today);
  return {
    today, weekday: DOW_SHORT[dowOf(today)], localTime: now.getHours() + ":" + String(now.getMinutes()).padStart(2, "0"),
    plannedRun: p ? {
      type: p.type, mi: p.mi, label: run.planLabel(p), note: p.note, paceGuide: run.paceFor(p, zones),
      workout: p.steps ? p.steps.map((s) => run.stepTxt(s, zones)) : undefined, done: !!done,
      actual: done ? done.runs.map((a) => a.mi + " mi @ " + run.fmtPace(a.paceSec) + (a.hr ? " · HR " + a.hr : "")) : null,
    } : null,
    unplannedRunsToday: !p && run.runsOn(strava, today).length ? run.runsOn(strava, today).map((a) => a.mi + " mi @ " + run.fmtPace(a.paceSec)) : undefined,
    lifting: {
      today: kind ? DAY_KINDS[kind].name : "not logged yet (the week's split suggests " + (plannedKind(db, today) ? DAY_KINDS[plannedKind(db, today)!].name : "a run day") + ")",
      done: isDayDone(db, today), recentDays: recentSessions(db, today, 10),
    },
    feel: feelFor(db, today), consecutiveTrainingDays: run.trainStreak(strava, today),
    planWeek: weekOfPlan(db, today),
    thisWeek: thisWeek(store, today).map((x) => x.k + " " + run.planLabel(x.p!) + (x.done ? " (done)" : "")),
    weeklyMiles: run.weekMiles(strava, today, 5),
    recentActivities: strava.acts.filter((a) => a.date >= since).map((a) => ({ date: a.date, type: a.type, mi: a.mi, min: a.min, pace: a.paceSec ? run.fmtPace(a.paceSec) : null, hr: a.hr, name: a.name, glitch: run.isGlitch(a) || undefined })),
    foodToday: { kcal: Math.round(tot.cal), protein: Math.round(tot.p), itemsLogged: foodOn(db, today).length },
    health: { steps: m.steps != null ? Math.round(m.steps) : null, moveKcal: m.move != null ? Math.round(m.move) : null, workoutKcal: Math.round(hd.kcalToday || 0) },
    upcomingRaces: run.upcomingRaces(db, today).map(raceLine(today)),
    memory: db.memory.slice(-12),
  };
}

export function chatContext(store: Store, today: string) {
  const { db, strava, health } = store;
  const b = budget(store, today), t = b.target, tot = b.eaten;
  const w = weighIns(db, health), hd = health[today] || {};
  const kind: DayKind | null = chosenKind(db, today), le = db.log[today] || {};
  const info = kind ? DAY_KINDS[kind] : null;
  const todayWorkout = !info
    ? { type: "Not logged yet", note: "The week's split: Mon Lower, Tue Push, Wed Tempo run, Thu Pull, Fri Easy run, Sat Long run, Sun Rest. He can override any day." }
    : info.rest ? { type: "Rest day" }
    : info.cardio ? { type: info.name, done: !!le.done }
    : { name: info.name, focusArea: info.type, session: sessionFor(db, today).exercises.map((x) => x.name + " " + (x.done || 0) + "/" + (x.target || 0) + " sets" + (x.scheme ? " (" + x.scheme + ")" : "")), finished: !!le.finished };
  const p = run.planFor(db, today), done = p ? run.planDone(strava, p) : null;
  const since = addDays(today, -14), zones = run.curZones(db, strava, today);
  const prof = db.runProfile, fit = run.runFitness(db, strava), goal = run.goalRace(db, today);
  const ready = run.readiness(health, strava, today), miles = run.shoeMiles(db, strava);
  const left = (eaten: number, target: number) => ({ eaten: Math.round(eaten), target, remaining: target - Math.round(eaten) });
  return {
    now: stampText(Date.now()) + " (America/New_York). This is the CURRENT date and time. User messages are prefixed with the time John sent them.",
    today, trainingDay: b.type, goal: "~" + START_WEIGHT + " -> " + GOAL_RANGE + " lb recomposition cut, Atlanta Marathon Mar 7 2027",
    profile: {
      startWeight: START_WEIGHT, goalWeight: GOAL_RANGE, currentWeight: w.length ? w[w.length - 1].v : START_WEIGHT,
      meetBests: { squat: 485, bench: 309, deadlift: 562 }, gymLifts: { squat1RM: 385, bench1RM: 260 },
      training: "Weekly split: Mon Lower, Tue Push, Wed Tempo run, Thu Pull, Fri Easy run, Sat Long run, Sun Rest. He logs sets as he goes and can override any day. Today's targets: " + t.cal + " kcal / " + t.p + "g protein.",
    },
    todayWorkout,
    recentSessions: recentSessions(db, today, 10),
    calories: left(tot.cal, b.calTarget), protein: left(tot.p, t.p), carbs: left(tot.c, t.c), fat: left(tot.f, t.f),
    fiber: { eaten: Math.round(tot.fib), target: t.fib },
    exerciseBurnedToday: b.burned, eatBackOn: !!db.settings.eatBack,
    foodLoggedToday: foodOn(db, today).map((x) => x.name + (x.amt ? " " + x.amt : "") + " (" + Math.round(x.protein) + "p/" + Math.round(x.cal) + "kcal)"),
    recentWeights: w.slice(-5).map((x) => x.d + ": " + x.v + "lb"),
    recentLifts: db.lifts.slice(-12).map((x) => x.lift + " " + x.wt + "x" + x.reps),
    todayWorkouts: (hd.workouts || []).map((x) => x.type + " " + x.kcal + "kcal"),
    loggingStreak: foodStreak(db, today),
    running: {
      stravaConnected: strava.connected,
      goalRace: goal ? goal.name + " " + goal.d + " (in " + gapDays(today, goal.d) + " days)" : "no upcoming race",
      planWeek: weekOfPlan(db, today),
      planShape: SPLIT_RUN_DAYS.map((x) => DOW_SHORT[x.dow] + " " + (x.type === "tempo" ? "quality" : x.type)).join(", "),
      thisWeek: thisWeek(store, today).map((x) => x.k + " " + run.planLabel(x.p!) + (x.done ? " (done " + x.done.mi + " mi)" : "")),
      todayPlanned: p ? run.planLabel(p) + (p.note ? " (" + p.note + ")" : "") : null,
      todayDone: done ? done.runs.map((a) => a.mi + " mi @ " + run.fmtPace(a.paceSec) + (a.hr ? " HR " + a.hr : "")) : null,
      feelToday: feelFor(db, today),
      consecutiveTrainingDays: run.trainStreak(strava, today),
      weeklyMiles: run.weekMiles(strava, today, 6),
      recentActivities: strava.acts.filter((a) => a.date >= since).map((a) => a.date + " " + a.type + " " + (a.mi ? a.mi + "mi " : "") + Math.round(a.min) + "min" + (a.paceSec ? " @" + run.fmtPace(a.paceSec) : "") + (a.hr ? " HR" + a.hr : "") + (a.cadence ? " cad" + a.cadence : "") + (run.isGlitch(a) ? " (GPS glitch, ignore)" : "") + " (id " + a.id + ")"),
      upcomingRaces: run.upcomingRaces(db, today).map((r) => r.name + " " + r.d + " (in " + gapDays(today, r.d) + "d)" + (r.goal ? " GOAL" : "")),
      fullPlan: run.allPlan(db).filter((q) => q.d >= today).map((q) => q.d + " " + q.type + " " + q.mi + "mi" + (q.note ? " (" + q.note + ")" : "") + (q.edited ? " [edited]" : "")),
      readiness: ready.level === "none" ? "no recovery data yet" : { score: ready.score, level: ready.level, reasons: ready.reasons },
      shoes: run.shoesOf(db).filter((s) => !s.retired).map((s) => s.name + ": " + Math.round(miles[s.id] || 0) + "/" + s.limit + " mi" + (run.defaultShoeId(db) === s.id ? " (default)" : "")),
      coachProfile: prof ? { goalRace: prof.goalRace, goalTime: prof.goalSec ? run.hms(prof.goalSec) : "absolute best", runDays: SPLIT_RUN_DAYS.map((x) => DOW_SHORT[x.dow]), longDay: DOW_SHORT[splitRunSchedule().longDay], workoutDay: DOW_SHORT[splitRunSchedule().qualityDay], runDaysNote: "Run days follow the weekly split (Mon Lower, Tue Push, Wed Tempo run, Thu Pull, Fri Easy run, Sat Long run, Sun Rest) and can't be changed separately.", build: prof.push ? "push" : "steady" } : "not onboarded yet (tell him to tap Build my plan on the Run tab)",
      fitness: fit ? { basedOn: fit.label, predicted: { "5K": run.hms(run.predictSec(fit.vdot, 5000)), "10mi": run.hms(run.predictSec(fit.vdot, 16093.4)), half: run.hms(run.predictSec(fit.vdot, 21097.5)), marathon: run.hms(run.predictSec(fit.vdot, 42195)) }, paces: { easy: run.zoneTxt("E", zones), threshold: run.zoneTxt("T", zones), interval: run.zoneTxt("I", zones), halfPace: run.zoneTxt(prof?.goalSec ? "G" : "HM", zones) } } : null,
      todayWorkoutSteps: p?.steps ? p.steps.map((s) => run.stepTxt(s, zones)) : null,
      editing: "You CAN change single runs with edit_plan (add/move/resize/remove by date), races with edit_race, and regenerate the whole plan with rebuild_plan (new goal time, run days, long/workout day, weekly miles, a new race result). Do it when he asks, confirm what changed.",
    },
  };
}

export interface CoachAction { tool: string; input?: any }
const DOW_INDEX: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const plural = (n: number) => (n > 1 ? "s" : "");

/* Applies one tool call from /ai/chat. Returns the line to show in the chat, or null. */
export function applyAction(store: Store, today: string, a: CoachAction): string | null {
  if (!a?.tool) return null;
  const input = a.input || {};
  switch (a.tool) {
    case "log_food": {
      const items: Food[] = input.items || [];
      if (!items.length) return null;
      addFoods(store, today, items, "coach");
      const sum = (key: "protein" | "cal") => items.reduce((s, x) => s + (+x[key] || 0), 0);
      return "✓ Logged " + items.length + " item" + plural(items.length) + " · " + Math.round(sum("cal")) + " kcal / " + Math.round(sum("protein")) + "g protein";
    }
    case "log_weight": {
      const lb = +input.lb;
      if (!lb) return null;
      logWeight(store, today, lb);
      return "✓ Logged weight " + lb + " lb";
    }
    case "log_lift": {
      if (!input.lift) return null;
      store.db.lifts.push({ lift: input.lift, wt: +input.wt || 0, reps: +input.reps || 0, d: today, ts: store.stamp() });
      store.save();
      return "✓ Logged " + input.lift + " " + (+input.wt || 0) + "×" + (+input.reps || 0);
    }
    case "remember": {
      const note = String(input.note || "").trim();
      if (!note) return null;
      store.update((db) => { if (!db.memory.includes(note)) db.memory.push(note); });
      return "Saved to memory: " + note;
    }
    case "edit_plan": {
      const notes: string[] = [];
      for (const c of input.changes || []) {
        if (!c || !isDate(c.date)) continue;
        if (c.remove) { run.editPlan(store, c.date, null); notes.push("removed " + c.date); continue; }
        if (isDate(c.moveTo)) {
          run.moveRun(store, c.date, c.moveTo, { type: c.type as RunType | undefined, mi: c.mi, note: c.note });
          notes.push(c.date.slice(5) + " → " + c.moveTo.slice(5));
          continue;
        }
        run.editPlan(store, c.date, { type: c.type, mi: c.mi, note: c.note });
        notes.push(c.date.slice(5) + ": " + (c.type || "") + " " + (c.mi != null ? c.mi + " mi" : ""));
      }
      return notes.length ? "Plan updated · " + notes.join(" · ") : null;
    }
    case "rebuild_plan": {
      const P = store.db.runProfile;
      let daysRefused = false;
      if (!P) return "Tap Build my plan on the Run tab first, then I can rebuild it.";
      const goalSec = input.goalTime && input.goalTime !== "best" ? run.parseRaceTime(String(input.goalTime), run.distMi(run.goalRace(store.db, today, P.goalRace)?.dist || "26.2 mi")) : null;
      if (input.goalTime === "best") P.goalSec = null;
      else if (goalSec) P.goalSec = goalSec;
      // run days, long day and workout day come from the weekly split; requests to change them are not applied
      const dn = (x: unknown) => DOW_INDEX[String(x).slice(0, 3).toLowerCase()];
      const asked = [
        ...(Array.isArray(input.runDays) ? input.runDays : []), input.longDay, input.workoutDay,
      ].map(dn).filter((x: number | undefined) => x != null) as number[];
      const splitDays = splitRunSchedule().days;
      daysRefused = asked.some((d) => !splitDays.includes(d))
        || (Array.isArray(input.runDays) && input.runDays.length > 0 && splitDays.some((d) => !input.runDays.map(dn).includes(d)))
        || (!!input.longDay && dn(input.longDay) !== splitRunSchedule().longDay)
        || (!!input.workoutDay && dn(input.workoutDay) !== splitRunSchedule().qualityDay);
      run.alignProfileToSplit(store.db);
      if (input.weeklyMi) P.weeklyMi = +input.weeklyMi;
      if (input.longMi) P.longMi = +input.longMi;
      if (input.push != null) P.push = !!input.push;
      const sec = input.resultTime && run.DIST_M[input.resultDist] ? run.parseRaceTime(String(input.resultTime), run.DIST_M[input.resultDist] / 1609.34) : null;
      if (run.DIST_M[input.resultDist] && sec) P.ref = { m: run.DIST_M[input.resultDist], sec, label: input.resultDist + " in " + input.resultTime, dist: input.resultDist, manual: true, date: today };
      run.rebuildRunPlan(store, today);
      return "Plan rebuilt · " + (store.db.genPlan || []).filter((q) => q.d >= today).length + " runs to go"
        + (daysRefused ? " · run days stay on the weekly split: Wed tempo, Fri easy, Sat long" : "");
    }
    case "edit_race": {
      if (!input.name) return null;
      if (input.remove) { run.editRace(store, input.name, null); return "Removed race: " + input.name; }
      const change: Partial<Race> = {};
      if (input.date) change.d = input.date;
      if (input.where) change.where = input.where;
      if (input.dist) change.dist = input.dist;
      if (input.goal != null) change.goal = !!input.goal;
      if (input.done != null) change.done = !!input.done;
      if (input.result) change.result = input.result;
      run.editRace(store, input.name, change);
      return "Race updated: " + input.name + (input.date ? " → " + input.date : "");
    }
    case "log_feel": {
      const mood = String(input.mood || "").toLowerCase();
      if (!MOODS.some((m) => m[0] === mood)) return null;
      const tags = (input.tags || []).map(String).slice(0, 6);
      setFeel(store, today, mood, tags);
      return "Logged how you feel: " + mood + (tags.length ? " · " + tags.join(", ") : "");
    }
  }
  return null;
}

export function logWeight(store: Store, k: string, v: number) {
  store.update((db) => {
    db.weights = db.weights.filter((x) => x.d !== k);
    db.weights.push({ d: k, v });
  });
}

export function weekStats(store: Store, today: string) {
  const { db, health } = store;
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, -i));
  let logged = 0, workouts = 0;
  const all: Food[] = [];
  for (const k of days) {
    if (foodOn(db, k).length) { logged++; all.push(...foodOn(db, k)); }
    if (isDayDone(db, k)) workouts++;
  }
  const sum = totals(all), n = logged || 1;
  const w = weighIns(db, health), inWeek = w.filter((x) => days.includes(x.d));
  const change = inWeek.length >= 2 ? inWeek[inWeek.length - 1].v - inWeek[0].v : null;
  return {
    daysLogged: logged, avgCal: Math.round(sum.cal / n), avgProtein: Math.round(sum.p / n), avgCarbs: Math.round(sum.c / n),
    avgFat: Math.round(sum.f / n), avgFiber: Math.round(sum.fib / n), workoutsDone: workouts,
    weightChangeLb: change != null ? Math.round(change * 10) / 10 : null, latestWeight: w.length ? w[w.length - 1].v : null,
    goal: "~" + START_WEIGHT + " -> " + GOAL_RANGE + " lb recomposition cut",
  };
}

/* the newest messages, so the device never stores an endless conversation */
export const trimChat = (chat: ChatMessage[], keep = CHAT_KEEP) => (chat.length > keep ? chat.slice(-keep) : chat);

/* what /ai/chat receives: the last CHAT_SEND user/coach turns, each user turn stamped with when it was sent */
export function chatHistory(chat: ChatMessage[], n = CHAT_SEND) {
  return chat
    .filter((m) => m.role === "user" || m.role === "assistant")
    .slice(-n)
    .map((m) => ({ role: m.role, content: (m.role === "user" && m.ts ? "[" + stampText(m.ts) + "] " : "") + m.content }));
}

export interface ChatTurn { ok: boolean; reply?: string; notes: string[]; felt: boolean; error?: string | null }
/* One exchange with the coach. `day` is captured by the caller before anything is awaited, so a reply
 * that lands after midnight still logs to the day the message was about. Never throws. */
export async function chatTurn(store: Store, day: string, opts: { tone?: string; voice?: boolean } = {}): Promise<ChatTurn> {
  let out: { reply?: string; actions?: CoachAction[] } | null = null;
  try {
    out = await store.api<{ reply?: string; actions?: CoachAction[] }>("/ai/chat", {
      messages: chatHistory(store.db.chat), context: chatContext(store, day), memory: store.db.memory,
      tone: opts.tone || store.db.settings.coachTone || "encouraging", voice: !!opts.voice,
    }, "POST", { timeoutMs: CHAT_TIMEOUT_MS });
  } catch { out = null; }
  if (!out) return { ok: false, notes: [], felt: false, error: store.lastApiError || "network" };
  const notes: string[] = [];
  let felt = false;
  for (const action of out.actions || []) {
    try {
      const note = applyAction(store, day, action);
      if (note) notes.push(note);
      felt ||= action.tool === "log_feel";
    } catch { /* one bad action must not drop the reply */ }
  }
  return { ok: true, reply: out.reply, notes, felt };
}

export const mdlite = (s: string) => String(s).replace(/\*\*(.+?)\*\*/g, "$1").replace(/__(.+?)__/g, "$1").replace(/`(.+?)`/g, "$1").replace(/^#{1,6}\s*/gm, "").replace(/^\s*[-*]\s+/gm, "• ");
