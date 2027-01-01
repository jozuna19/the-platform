/* Everything that crosses the /ai/* contract: what the coach is told, and applying what it asks for.
 * Field names match the classic app; the Worker's prompts read them. */
import type { ChatMessage, DayKind, Doc, Food, Race } from "../data/types";
import type { Store } from "../data/store";
import type { Undo } from "./changes";
import { fingerprint, isPlanTool, next7Days, ON_SCREEN, planAction, planContext, unlessPending, type ActionResult } from "./coachPlan";
import { mayApply } from "./sayso";
import { addDays, clockTime, dowOf, gapDays, TZ } from "./dates";
import { chosenKind, isDayDone, isLiftKind, kindInfo, plannedKind, programItems, sessionFor, splitRunDays, splitRunSchedule, splitText } from "./training";
import { addFoods, burnedOn, dayType, foodOn, foodStreak, targetsFor, totals } from "./food";
import { GOAL_RANGE, START_WEIGHT, weighIns } from "./body";
import * as run from "./run";
import { buildWeekText } from "./marathon";

/* Part of the today card's cache key. Bump with the Worker's PROMPT_VERSION (worker/src/prompts.js) so
 * cards written from an older profile regenerate. */
export const COACH_PROMPT_VERSION = 3;
/* chat kept on the device (sync.js keeps the same window in the cloud), and how much of it goes to /ai/chat */
export const CHAT_KEEP = 100;
export const CHAT_SEND = 24;
/* a research reply (several web searches) can take a while; past this the coach stops waiting */
export const CHAT_TIMEOUT_MS = 120000;

export const MOODS: [string, string][] = [["wrecked", "Wrecked"], ["tired", "Tired"], ["good", "Good"], ["great", "Great"]];
export const FEEL_TAGS = ["sore legs", "slept bad", "cramping", "stressed"];
export const DOW_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function stampText(ms: number) {
  return new Date(ms).toLocaleString("en-US", { timeZone: TZ, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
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
    const info = kindInfo(db, kind), e = db.log[k] || {}, ex = e.exercises || [];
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

/* The plan as the card's advice rests on it: the next seven days' runs (workout, paces) and lifts (exercises, sets, loads),
 * the split and the races. What he logs isn't in here, so a set doesn't rewrite the card. */
function planPrint(store: Store, today: string): string {
  const { db, strava } = store, zones = run.curZones(db, strava, today);
  const days = Array.from({ length: 7 }, (_, i) => {
    const k = addDays(today, i), p = run.planFor(db, k), kind = plannedKind(db, k), lifting = isLiftKind(db, kind);
    return [
      p ? [p.type, p.mi, p.note, run.paceFor(p, zones), (p.steps || []).map((s) => run.stepTxt(s, zones))] : run.splitRun(db, k), kind,
      lifting ? sessionFor(db, k).exercises.map((x) => [x.name, x.scheme, x.wt]) : null,
      lifting ? programItems(db, kind).map((x) => [x.name, x.scheme, x.wt]) : null,
    ];
  });
  return fingerprint([days, splitText(db), run.upcomingRaces(db, today).map((r) => [r.name, r.d, r.dist, !!r.goal])]);
}
/* the card is regenerated only when one of these changes */
export function coachKey(store: Store, today: string) {
  const db = store.db, p = run.planFor(db, today), f = feelFor(db, today), d = p ? run.planDone(store.strava, p) : null;
  return ["p" + COACH_PROMPT_VERSION, today, p ? p.type + p.mi : "none", f ? (f.mood || "") + "|" + (f.tags || []).join(",") : "", d ? "done" : "todo",
    run.trainStreak(store.strava, today), isDayDone(db, today) ? "lift" : "", Math.round(totals(foodOn(db, today)).cal / 300), plannedKind(db, today) || "", planPrint(store, today)].join("#");
}

export function todayPayload(store: Store, today: string, now = new Date()) {
  const { db, strava, health } = store;
  const p = run.planFor(db, today), kind = chosenKind(db, today), done = p ? run.planDone(strava, p) : null;
  const tot = totals(foodOn(db, today)), hd = health[today] || {}, m = hd.metrics || {};
  const since = addDays(today, -14), zones = run.curZones(db, strava, today);
  return {
    today, weekday: DOW_SHORT[dowOf(today)], localTime: clockTime(now),
    plannedRun: p ? {
      type: p.type, mi: p.mi, label: run.planLabel(p), note: p.note, paceGuide: run.paceFor(p, zones),
      workout: p.steps ? p.steps.map((s) => run.stepTxt(s, zones)) : undefined, done: !!done,
      actual: done ? done.runs.map((a) => a.mi + " mi @ " + run.fmtPace(a.paceSec) + (a.hr ? " · HR " + a.hr : "")) : null,
    } : null,
    unplannedRunsToday: !p && run.runsOn(strava, today).length ? run.runsOn(strava, today).map((a) => a.mi + " mi @ " + run.fmtPace(a.paceSec)) : undefined,
    lifting: {
      today: kind ? kindInfo(db, kind).name : "not logged yet (the week's split suggests " + (plannedKind(db, today) ? kindInfo(db, plannedKind(db, today)!).name : "a run day") + ")",
      done: isDayDone(db, today), recentDays: recentSessions(db, today, 10),
    },
    weeklySplit: splitText(db),
    next7Days: next7Days(store, today),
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
  const info = kind ? kindInfo(db, kind) : null;
  const split = splitText(db), runDays = splitRunDays(db), schedule = splitRunSchedule(db);
  const todayWorkout = !info
    ? { type: "Not logged yet", note: "The week's split: " + split + ". He can override any day." }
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
      training: "Weekly split: " + split + ". He logs sets as he goes and can override any day. Today's targets: " + t.cal + " kcal / " + t.p + "g protein.",
    },
    ...planContext(store, today),
    todayWorkout,
    recentSessions: recentSessions(db, today, 10),
    calories: left(tot.cal, b.calTarget), protein: left(tot.p, t.p), carbs: left(tot.c, t.c), fat: left(tot.f, t.f),
    fiber: { eaten: Math.round(tot.fib), target: t.fib },
    exerciseBurnedToday: b.burned, eatBackOn: !!db.settings.eatBack,
    foodLoggedToday: foodOn(db, today).map((x) => x.name + (x.amt ? " " + x.amt : "") + " (" + Math.round(x.protein) + "p/" + Math.round(x.cal) + "kcal)"),
    recentWeights: w.slice(-5).map((x) => x.d + ": " + x.v + "lb"),
    recentLifts: db.lifts.slice(-12).map((x) => x.lift + " " + x.wt + "x" + x.reps + (x.rpe ? " RPE " + x.rpe : "") + (x.warm ? " (warm-up)" : "")),
    todayWorkouts: (hd.workouts || []).map((x) => x.type + " " + x.kcal + "kcal"),
    loggingStreak: foodStreak(db, today),
    running: {
      stravaConnected: strava.connected,
      goalRace: goal ? goal.name + " " + goal.d + " (in " + gapDays(today, goal.d) + " days)" : "no upcoming race",
      planWeek: weekOfPlan(db, today),
      planShape: runDays.map((x) => DOW_SHORT[x.dow] + " " + x.role).join(", "),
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
      coachProfile: prof ? { goalRace: prof.goalRace, goalTime: prof.goalSec ? run.hms(prof.goalSec) : "absolute best", runDays: runDays.map((x) => DOW_SHORT[x.dow]), longDay: DOW_SHORT[schedule.longDay] || "none", workoutDay: DOW_SHORT[schedule.qualityDay] || "none", runDaysNote: "Run days follow the weekly split (" + split + "). Change them with edit_split.", build: prof.push ? "push" : "steady" } : "not onboarded yet (tell him to tap Build my plan on the Run tab)",
      fitness: fit ? { basedOn: fit.label, predicted: { "5K": run.hms(run.predictSec(fit.vdot, 5000)), "10mi": run.hms(run.predictSec(fit.vdot, 16093.4)), half: run.hms(run.predictSec(fit.vdot, 21097.5)), marathon: run.hms(run.predictSec(fit.vdot, 42195)) }, paces: { easy: run.zoneTxt("E", zones), threshold: run.zoneTxt("T", zones), interval: run.zoneTxt("I", zones), halfPace: run.zoneTxt(prof?.goalSec ? "G" : "HM", zones) } } : null,
      todayWorkoutSteps: p?.steps ? p.steps.map((s) => run.stepTxt(s, zones)) : null,
      editing: "Every plan change goes out as a card he accepts, unless he tells you to make it right now (apply_now). The tool result says whether it was SAVED, is NOT SAVED YET, is waiting for him, or was NOT SAVED. Only say what the result says.",
    },
  };
}

export interface CoachAction { tool: string; input?: any; id?: string }
const plural = (n: number) => (n > 1 ? "s" : "");

/* Runs one tool call from /ai/chat and says what really happened: `note` is the line for the chat, `tell` is
 * what the model is told. Never throws. */
export function runAction(store: Store, today: string, a: CoachAction): ActionResult {
  const failed = (why: string): ActionResult => ({ status: "error", note: "Not saved: " + why, tell: "NOT SAVED. " + why + " Tell him it did not go through." });
  if (!a?.tool) return { status: "none", note: null, tell: "NOT SAVED. No tool was named." };
  try {
    if (isPlanTool(a.tool)) return planAction(store, today, a.tool, a.input);
    const note = logAction(store, today, a);
    if (!note) return { status: "none", note: null, tell: "NOT SAVED. The input was missing something, so nothing was logged. Ask him for what is missing." };
    if (!store.saved && !store.connected()) return failed("This device's storage is full.");
    return unlessPending(!store.saved, { status: "applied", note, tell: "SAVED. " + note }, note.replace(/^✓ /, ""));
  } catch (e) {
    return failed("Something went wrong in the app (" + String((e as Error)?.message || e).slice(0, 80) + ").");
  }
}
/* the chat line alone */
export const applyAction = (store: Store, today: string, a: CoachAction): string | null => runAction(store, today, a).note;

/* The logging tools: these record what he said happened, so they save straight away. */
function logAction(store: Store, today: string, a: CoachAction): string | null {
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
    case "log_feel": {
      const said = String(input.mood || "").toLowerCase(), sore = said === "sore";
      const mood = sore ? "tired" : said; // "sore" is a tired day with sore legs
      if (!MOODS.some((m) => m[0] === mood)) return null;
      const tags: string[] = [...new Set<string>([...(sore ? ["sore legs"] : []), ...(input.tags || []).map(String)])].slice(0, 6);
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

export interface ChatTurn { ok: boolean; reply?: string; notes: string[]; felt: boolean; error?: string | null; undos: Undo[]; suggested: boolean }
/* `pending`: the Worker stopped at tool calls and waits to hear what the app did with each one. `resume` is its
 * own state, sent back untouched. */
interface ChatReply { reply?: string; actions?: CoachAction[]; pending?: boolean; resume?: unknown }
/* tool rounds in one exchange; the Worker stops sooner */
const MAX_ROUNDS = 6;
/* One exchange with the coach. `day` is captured by the caller before anything is awaited, so a reply
 * that lands after midnight still logs to the day the message was about. Never throws.
 *
 * The coach can't say a change was made until it was: the Worker sends the tool calls here first, the app runs
 * them and answers with the real result of each, and only then does the model write its reply. */
export async function chatTurn(store: Store, day: string, opts: { tone?: string; voice?: boolean } = {}): Promise<ChatTurn> {
  const turn: ChatTurn = { ok: true, notes: [], felt: false, undos: [], suggested: false };
  const messages = chatHistory(store.db.chat);
  const unsaid: string[] = []; // what a Worker that doesn't wait for results may have got wrong
  // as they were when he sent this message: what the model does from here on can't add to what he allowed
  const chat = store.db.chat.slice(), before: Doc = JSON.parse(JSON.stringify(store.db));
  const act = async (asked: CoachAction) => {
    // the model may only skip the card for a change his own message orders (sayso.ts)
    const may = !asked?.input?.apply_now || mayApply(store.db, before, day, chat, asked.tool, asked.input);
    const action = may ? asked : { ...asked, input: { ...asked.input, apply_now: false } };
    let r = runAction(store, day, action);
    if (r.once) { // this device couldn't store it: find out now whether the cloud has it, before anyone is told
      await store.syncNow();
      if (store.saved) r = { undo: r.undo, ...r.once };
    }
    if (r.note) turn.notes.push(r.note);
    if (r.undo) turn.undos.push(r.undo);
    turn.suggested ||= r.status === "suggested";
    turn.felt ||= action?.tool === "log_feel" && (r.status === "applied" || r.status === "pending");
    return r;
  };
  const DOUBTFUL: Partial<Record<ActionResult["status"], string>> = {
    suggested: "the plan change is a suggestion until you accept it", error: "one change was not saved", pending: "one change is " + ON_SCREEN,
  };
  let resume: unknown, results: { id?: string; content: string; is_error: boolean }[] | undefined;
  for (let round = 0; round < MAX_ROUNDS; round++) {
    let out: ChatReply | null = null;
    try {
      out = await store.api<ChatReply>("/ai/chat", {
        messages, context: chatContext(store, day), memory: store.db.memory,
        tone: opts.tone || store.db.settings.coachTone || "encouraging", voice: !!opts.voice, confirm: true, resume, results,
      }, "POST", { timeoutMs: CHAT_TIMEOUT_MS });
    } catch { out = null; }
    if (!out && round === 0) return { ...turn, ok: false, error: store.lastApiError || "network" };
    if (!out) break; // the actions ran; only the closing words are missing
    if (!out.pending) {
      for (const action of out.actions || []) {
        const doubt = DOUBTFUL[(await act(action)).status];
        if (doubt) unsaid.push(doubt);
      }
      turn.reply = out.reply + (unsaid.length ? "\n\nTo be clear: " + [...new Set(unsaid)].join(", and ") + "." : "");
      return turn;
    }
    results = [];
    for (const a of out.actions || []) { // in order: a later call may build on an earlier one
      const r = await act(a);
      results.push({ id: a?.id, content: r.tell, is_error: r.status === "error" || r.status === "none" });
    }
    resume = out.resume;
  }
  turn.reply = turn.notes.length ? "I lost the connection before I could finish my answer. Here is what happened in the app:" : "I lost the connection before I could finish my answer. Nothing was changed.";
  return turn;
}

export const mdlite = (s: string) => String(s).replace(/\*\*(.+?)\*\*/g, "$1").replace(/__(.+?)__/g, "$1").replace(/`(.+?)`/g, "$1").replace(/^#{1,6}\s*/gm, "").replace(/^\s*[-*]\s+/gm, "• ");
