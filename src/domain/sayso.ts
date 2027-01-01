/* His say-so: may the Coach make a change right now, without a card?
 *
 * The model asks with apply_now, but it also reads web pages and notes, so its word alone never skips the card.
 * Three things have to be true of John's own latest message: it orders a change now (saysNow), the change the model
 * wants is the one he is talking about, and every number, date and kind of run in it is one he gave (names). "Set my
 * steps to 12,000, do it now" is no permission to remove a lift day, or to set 20,000. All of it is checked against
 * the document as it was when he wrote, so nothing the model does in the same turn can widen what he allowed.
 * Anything not recognised here becomes a card, which is the safe way to be wrong. */
import type { ChatMessage, Doc, ProgramItem, RunRole, RunType } from "../data/types";
import { cardFor, ROLE_WORDS } from "./coachPlan";
import { addDays, dowOf, gapDays, niceDate } from "./dates";
import { stepGoal, targetsFor } from "./food";
import { allItems, DOW_NAMES, findDay, kindInfo, liftDays, plain, programItems, splitDay, WEEK_ORDER } from "./program";
import { distMi, hms, planFor, racesAll } from "./run";
import { liftKey } from "./training";

/* ---------- does the message order a change now? ---------- */
const VERB = "(?:do|make|apply|change|move|swap|add|remove|drop|skip|set|switch|put|rename|update|delete|fix|save|rebuild|edit|create|cut|raise|lower)";
const NOW = "(?:right now|right away|now|immediately|asap)";
const TAIL = "(?: (?:please|rocky|thanks|today|for me|" + NOW + "))*";
const THAT = "(?:do|apply|change|save|accept|make) (?:it|that|them|this)";
/* a clause that is an order from its first word to its last; "I do that every Friday" starts and ends otherwise */
const ORDER = new RegExp("^(?:" + THAT + TAIL + "|just " + VERB + "\\b.*|make the (?:change|switch|swap)s?" + TAIL + "|go ahead\\b.*|go for it" + TAIL + "|" + VERB + "\\b.*\\b" + NOW + TAIL + ")$", "i");
/* the words people put before an order */
const LEAD = /^(?:ok|okay|yes|yep|yeah|yup|sure|hey|hi|rocky|please|alright|great|perfect|cool|thanks|now|so|then|and|(?:can|could|will|would) you)\b\s*/i;
const YES = /^\W*(yes|yep|yeah|yup|sure|ok|okay|confirm(ed)?|please do)( (please|do it|go ahead|rocky|now|thanks|sounds good))*\W*$/i; // the whole message, answering his coach
const DOUBT = /n't\b|\b(dont|wont|cant|shouldnt|not|no|never|cannot|hold off|wait|if|maybe|later|should|what|how|why|when)\b/i;
const tidy = (text: string) => text.replace(/’/g, "'").replace(/(\d),(?=\d{3}\b)/g, "$1") // 12,000 is one number, not two clauses
  .replace(/\b(without asking|(don'?t|no need to) ask)( me)?\b/gi, " ").replace(/[ \t]+/g, " ").trim();
const clauses = (t: string) => t.split(/[.!?;,\n]+/).map((c) => {
  let s = c.trim();
  for (let next = s.replace(LEAD, ""); next !== s; next = s.replace(LEAD, "")) s = next;
  return s;
}).filter(Boolean);
export function saysNow(text: string): boolean {
  const t = tidy(text);
  // a question isn't an order, unless it is a polite one: "can you move it now?"
  const asking = t.includes("?") && !/^\W*(hey |rocky\W+|ok |please )*(can|could|will|would) you\b/i.test(t);
  return !asking && !DOUBT.test(t) && (YES.test(t) || clauses(t).some((c) => ORDER.test(c)));
}

/* ---------- what he said ---------- */
/* db: the document when he wrote the message. live: as it is now, only for finding a lift day added this turn. */
interface Said { t: string; db: Doc; live: Doc; today: string }
const has = (s: Said, re: RegExp) => re.test(s.t);
const word = (s: Said, w: string) => new RegExp("\\b" + w + "(?:s|es)?\\b").test(s.t);

const FULL_DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const SHORT_DAYS = ["sun", "mon", "tues?", "wed", "thu(?:rs?)?", "fri", "sat"];
const RUN = /\b(runs?|running|jog|tempo|intervals?|quality|long|easy|shakeout|miles?|mi|mileage)\b/;
const GONE = "(?:remove|delete|drop|cut|cancel|ditch|scrap|get rid of|take out)";
const TOPIC = /\b(runs?|running|tempo|intervals?|quality|miles?|mileage|lifts?|lifting|split|steps?|calories|kcal|macros?|targets?|protein|carbs?|fat|fib(?:er|re)|sets|reps|weight|race|marathon|plan|goal|day|rest|today|tomorrow)\b/;
const ROLE_SAID: Record<Exclude<RunRole, "none">, RegExp> = { quality: /\b(quality|tempo|intervals?|speed|workout|hard)\b/, easy: /\beasy\b/, long: /\blong\b/ };
const TYPE_SAID: Record<RunType, RegExp> = { tempo: /\b(tempo|threshold|quality|workout)\b/, interval: /\b(intervals?|speed|quality|workout)\b/, easy: /\beasy\b/, long: /\blong\b/, shake: /\bshake(out)?\b/, race: /$^/ };

const saidDow = (s: Said, dow: number) => has(s, new RegExp("\\b(?:" + FULL_DAYS[dow] + "|" + SHORT_DAYS[dow] + ")s?\\b"));
/* a date, by its name or number; a bare weekday is the coming one */
function saidDate(s: Said, d: unknown): boolean {
  if (typeof d !== "string" || isNaN(dowOf(d))) return false;
  const gap = gapDays(s.today, d), month = (m: "short" | "long") => niceDate(d, { month: m }).toLowerCase();
  return s.t.includes(d) || has(s, new RegExp("\\b(?:" + month("short") + "|" + month("long") + ") " + +d.slice(8) + "(?:st|nd|rd|th)?\\b"))
    || (saidDow(s, dowOf(d)) && gap >= 0 && gap <= (has(s, /\bnext\b/) ? 14 : 7))
    || (gap === 0 && has(s, /\b(today|tonight)\b/)) || (gap === 1 && has(s, /\btomorrow\b/));
}
const saidName = (s: Said, name: string) => { const n = plain(name); return !!n && (" " + plain(s.t) + " ").includes(" " + n + " "); };
const saidDay = (s: Said, id: string | null) => !!id && (saidName(s, s.live.programs[id]?.name || id) || saidName(s, id) || saidName(s, kindInfo(s.live, id).short));
/* an exercise, by every word of its name but the equipment ("incline press" is his Incline DB Press) */
const GEAR = new Set(["db", "dumbbell", "barbell", "cable", "machine", "heavy", "seated", "standing"]);
function saidExercise(s: Said, name: unknown): boolean {
  const words = plain(String(name ?? "")).split(" ").filter((w) => w && !GEAR.has(w)).map((w) => w.replace(/s$/, ""));
  return (!!words.length && words.every((w) => word(s, w))) || s.t.split(/[^a-z]+/).some((w) => w.length > 2 && (liftKey(w) === liftKey(String(name)) || liftKey(w.replace(/s$/, "")) === liftKey(String(name))));
}

/* ---------- the values he gave ---------- */
const COUNT = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/* every number in the text: 12000, 12k, three. Dates and times aren't amounts. */
function numbers(s: Said): number[] {
  const t = s.t.replace(/\d{4}-\d\d-\d\d|\d+:\d\d(?::\d\d)?/g, " ").replace(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d+/g, " ");
  return [...[...t.matchAll(/(\d+(?:\.\d+)?)(k\b)?/g)].map((m) => +m[1] * (m[2] ? 1000 : 1)), ...COUNT.flatMap((w, n) => (new RegExp("\\b" + w + "\\b").test(t) ? [n] : []))];
}
/* A number he gave, one that stays as it was, or "10 more" than it was. */
function saidNum(s: Said, value: unknown, was: (number | undefined)[] = []): boolean {
  const v = Number(value), list = numbers(s), near = (a: number, b: number) => Math.abs(a - b) < 0.01;
  if (was.some((w) => w === v) || list.some((n) => near(n, v))) return true;
  return has(s, /\b(by|more|less|fewer|extra|another|add|up|down)\b/) && was.some((w) => w !== undefined && list.some((n) => near(Math.abs(v - w), n)));
}
/* "4:30" and "4:30:00" are the same goal */
const clock = (x: unknown) => String(x).trim().replace(/^0(?=\d)/, "").replace(/^(\d+:\d\d):00$/, "$1");
const saidTime = (s: Said, x: unknown) => (s.t.match(/\d+:\d\d(?::\d\d)?/g) || []).some((m) => clock(m) === clock(x));
const saidDist = (s: Said, x: unknown) => s.t.includes(String(x).toLowerCase()) || (/\b(half|marathon)\b|\d\s*(mi|k)\b/.test(s.t) && distMi(s.t) === distMi(String(x)));

/* ---------- is this the change he means? ---------- */
const roleOf = (type: RunType): Exclude<RunRole, "none"> => (type === "long" ? "long" : type === "tempo" || type === "interval" ? "quality" : "easy");
/* "my long run" is the next one */
function saidRun(s: Said, date: unknown): boolean {
  const p = typeof date === "string" ? planFor(s.db, date) : null, role = p && roleOf(p.type);
  if (!p || !role || !has(s, ROLE_SAID[role])) return false;
  for (let k = s.today, n = 0; n < 14; n++, k = addDays(k, 1)) { const q = planFor(s.db, k); if (q && roleOf(q.type) === role) return k === p.d; }
  return false;
}
/* one run changed by date */
function coversRun(s: Said, c: { date?: unknown; moveTo?: unknown; remove?: boolean; type?: unknown; mi?: unknown }): boolean {
  if (!has(s, RUN) || !(saidDate(s, c.date) || saidRun(s, c.date))) return false;
  if (c.remove) return has(s, new RegExp("\\b(?:skip|" + GONE + ")\\b"));
  const was = planFor(s.db, String(c.date));
  return (!c.moveTo || saidDate(s, c.moveTo)) && (c.mi == null || saidNum(s, c.mi, [was?.mi]))
    && (c.type == null || c.type === was?.type || has(s, TYPE_SAID[c.type as RunType] || /$^/));
}
function coversSplit(s: Said, changes: any[]): boolean {
  const none = (x: unknown) => x == null || /^(none|run|rest|off|)$/i.test(String(x).trim());
  const real = changes.map((c) => {
    const dow = weekdayOf(c?.weekday), now = splitDay(s.db, Math.max(0, dow)), held = now.lift === "rest" ? null : now.lift;
    const lift = c.lift === undefined ? undefined : none(c.lift) ? null : findDay(s.live, c.lift), run = c.run === undefined ? undefined : none(c.run) ? "none" : ROLE_WORDS[String(c.run).toLowerCase()] ?? String(c.run);
    return { dow, held, role: now.role as string, lift: lift === held ? undefined : lift, run: run === now.role ? undefined : run };
  }).filter((c) => c.lift !== undefined || c.run !== undefined);
  const named = real.filter((c) => c.dow >= 0 && saidDow(s, c.dow)), swap = named.length > 1 && has(s, /\b(swap|switch|trade)\b/);
  const roles = Object.entries(ROLE_SAID).filter(([, re]) => has(s, re)).map(([r]) => r);
  return named.length > 0 && real.every((c) => {
    // a day he didn't name may only give up what moves to a day he did
    if (!named.includes(c)) return (c.run === undefined || (c.run === "none" && named.some((n) => n.run === c.role))) && (c.lift === undefined || (c.lift === null && named.some((n) => n.lift === c.held)));
    // two days he swaps: each gets what the other had
    const others = swap ? named.filter((n) => n !== c) : [];
    const runOk = c.run === undefined || others.some((n) => n.role === c.run) || (c.run === "none" ? has(s, RUN) || has(s, /\b(off|rest)\b/)
      : roles.length ? roles.includes(c.run) : has(s, RUN) && (c.run === "easy" || real.some((n) => n !== c && n.role === c.run && n.run !== undefined)));
    return runOk && (c.lift === undefined || others.some((n) => n.held === c.lift) || (c.lift ? saidDay(s, c.lift) : saidDay(s, c.held) || has(s, /\b(lift|lifting|rest|off)\b/)));
  });
}
const weekdayOf = (x: unknown) => DOW_NAMES.findIndex((d) => d.toLowerCase() === String(x ?? "").slice(0, 3).toLowerCase());
/* one exercise changed in a lift day: the day and the exercise are his, and so are the sets, reps and weight */
function coversExercise(s: Said, id: string, c: any): boolean {
  const items = (db: Doc) => programItems(db, id), at = (list: ProgramItem[]) => list.find((x) => liftKey(x.name) === liftKey(String(c?.exercise ?? "")));
  const was = at(items(s.db)) ?? at(items(s.live)), [sets, reps] = (was?.scheme || "").split("×").map((x) => x.trim());
  // without the day's name it is the one day of his week that has the exercise
  const inDays = liftDays(s.live).filter((k) => at(programItems(s.live, k))), inWeek = inDays.filter((k) => WEEK_ORDER.some((d) => splitDay(s.live, d).lift === k));
  const meant = inWeek.length ? inWeek : inDays;
  if (!saidExercise(s, c?.exercise) || !(saidDay(s, id) || (c.action !== "add" && meant.length === 1 && meant[0] === id))) return false;
  if (c.action === "remove") return has(s, new RegExp("\\b" + GONE + "\\b"));
  if (c.action === "swap" && !saidExercise(s, c.with)) return false;
  return (c.sets == null || saidNum(s, c.sets, [+sets])) && (c.weight == null || saidNum(s, c.weight, c.action === "set" ? [was?.wt] : []))
    && (c.reps == null || String(c.reps) === reps || (String(c.reps).match(/\d+/g) || [NaN]).every((n) => saidNum(s, n, [+reps])))
    && (c.action !== "set" || !c.muscles);
}
const TARGETS: [string, RegExp, "cal" | "p" | "c" | "f" | "fib" | null][] = [
  ["steps", /\bsteps?\b/, null], ["calories", /\b(calories?|cals?|kcal)\b/, "cal"], ["protein", /\bprotein\b/, "p"], ["carbs", /\bcarbs?\b/, "c"], ["fat", /\bfats?\b/, "f"], ["fiber", /\bfib(er|re)\b/, "fib"],
];
/* Does what he said name everything this call would change, down to the values? */
function names(s: Said, tool: string, x: any): boolean {
  const gone = new RegExp("\\b" + GONE + "\\b"), list: any[] = Array.isArray(x.changes) ? x.changes : [];
  switch (tool) {
    case "set_targets":
      return TARGETS.every(([k, re, key]) => x[k] == null || ((has(s, re) || has(s, key ? /\b(targets|macros)\b/ : /\btargets\b/))
        && saidNum(s, x[k], key ? [targetsFor(s.db, "train")[key], targetsFor(s.db, "rest")[key]] : [stepGoal(s.db)])));
    case "remove_training_day": {
      // "remove Pull day", never "remove pull-ups", "drop a set on Pull day" or "cut my pull day weights"
      const id = findDay(s.live, x.day);
      const called = id ? [s.live.programs[id].name, id].map((n) => plain(n).replace(/ /g, "\\W+(?:and\\W+)?")) : [];
      return !!id && new RegExp("\\b" + GONE + " (?:(?:my|the|that|this|whole|entire) )*(?:" + called.join("|") + ")(?: days?)?(?:(?= (?:now|right|from my|completely|please)\\b)|\\s*(?:[.,!?;\\n]|$))").test(s.t.replace(/&/g, "and"));
    }
    case "rename_training_day": return has(s, /\b(rename|call|name)\b/) && saidDay(s, findDay(s.live, x.day)) && saidName(s, String(x.name ?? ""));
    case "add_training_day": { // he asks for the day; what goes in a new one is the Coach's to fill in
      const dow = weekdayOf(x.weekday), run = x.run == null ? null : ROLE_WORDS[String(x.run).toLowerCase()];
      return has(s, /\b(add|create|make|new|put|bring back|start)\b/) && (has(s, /\bday\b/) || saidName(s, String(x.name ?? ""))) && (x.weekday == null || (dow >= 0 && saidDow(s, dow)))
        && (run === null || (dow >= 0 && splitDay(s.db, dow).role === run) || (run === "none" ? has(s, /\bno run\b/) : !!run && has(s, ROLE_SAID[run])));
    }
    case "edit_split": return coversSplit(s, list);
    case "edit_program": { const id = findDay(s.live, x.day); return !!id && list.length > 0 && list.every((c) => coversExercise(s, id, c)); }
    case "move_run": return !!x.to && coversRun(s, { date: x.from, moveTo: x.to });
    case "skip_run": return coversRun(s, { date: x.date, remove: true });
    case "edit_run": return coversRun(s, { date: x.date, type: x.type, mi: x.miles });
    case "edit_plan": return list.length > 0 && list.every((c) => coversRun(s, c || {}));
    case "rebuild_plan": {
      const p = s.db.runProfile, best = x.goalTime === "best", asked = has(s, /\b(rebuild|regenerate|redo|remake)\b/) && has(s, /\b(plan|runs?|training)\b/);
      const fields: [unknown, () => boolean][] = [
        [x.goalTime, () => (best ? !p?.goalSec || has(s, /\bbest\b/) : saidTime(s, x.goalTime) || (!!p?.goalSec && clock(hms(p.goalSec)) === clock(x.goalTime)))],
        [x.weeklyMi, () => +x.weeklyMi === p?.weeklyMi || (has(s, /\b(miles?|mileage|mi|volume)\b/) && saidNum(s, x.weeklyMi, [p?.weeklyMi]))],
        [x.longMi, () => +x.longMi === p?.longMi || (has(s, /\blong(est)?\b/) && saidNum(s, x.longMi, [p?.longMi]))],
        [x.push, () => !!x.push === !!p?.push || has(s, x.push ? /\b(push|aggressive|harder)\b/ : /\b(steady|easier|gentler)\b/)],
        [x.resultTime, () => saidTime(s, x.resultTime)], [x.resultDist, () => saidDist(s, x.resultDist)],
      ];
      const given = fields.filter(([v]) => v != null);
      return (asked || (given.length > 0 && has(s, /\b(plan|runs?|goal|race|marathon)\b/))) && given.every(([, ok]) => ok());
    }
    case "edit_race": {
      // a word no other coming race has: "the marathon" can't mean one of two
      const races = racesAll(s.db), was = races.find((r) => r.name === x.name), words = (n: unknown) => plain(String(n ?? "")).split(" ").filter((w) => w.length > 2 && w !== "race");
      const others = new Set(races.filter((r) => r !== was && r.d >= s.today).flatMap((r) => words(r.name))), named = words(x.name).some((w) => !others.has(w) && word(s, w));
      if (x.remove) return has(s, gone) && named;
      const fields: [unknown, unknown, () => boolean][] = [
        [x.date, was?.d, () => saidDate(s, x.date)], [x.dist, was?.dist, () => saidDist(s, x.dist)], [x.where, was?.where, () => saidName(s, String(x.where))],
        [x.result, was?.result, () => saidTime(s, x.result)], [x.goal, !!was?.goal, () => has(s, /\bgoal\b/)], [x.done, !!was?.done, () => has(s, /\b(done|finished|completed|ran|did)\b/)],
      ];
      return (named || (!was && has(s, /\brace\b/))) && fields.every(([v, old, ok]) => v == null || v === old || ok());
    }
  }
  return false;
}
/* the part of a message that only gives the order, which says nothing about what to change */
const ORDER_WORDS = new RegExp("\\b(?:just )?(?:" + THAT + "|make the (?:change|switch|swap)s?|go ahead(?: and)?|go for it)\\b|\\b" + NOW + "\\b", "gi");

/* "move it to Friday now", "swap it for dips now": only the thing itself is named earlier. What he does say has to be
 * part of this call, so a word in an older message can't wave through something else. */
function continues(s: Said, tool: string, x: any): boolean {
  const list: any[] = Array.isArray(x.changes) ? x.changes : [];
  if (tool === "move_run") return saidDate(s, x.to);
  if (tool === "edit_run") return has(s, RUN);
  if (tool === "edit_split") return list.some((c) => { const d = weekdayOf(c?.weekday); return d >= 0 && saidDow(s, d); });
  if (tool === "edit_program") return list.some((c) => saidExercise(s, c?.exercise) || saidExercise(s, c?.with)) || has(s, /\b(sets|reps|weight)\b/);
  return false;
}

/* May this tool call skip the card? `chat` ends with his latest message and `before` is the document as it was when he
 * sent it: a card the model made since then is not one he has said yes to. */
export function mayApply(db: Doc, before: Doc, today: string, chat: ChatMessage[], tool: string, input: any): boolean {
  let at = chat.length - 1;
  while (at >= 0 && chat[at].role !== "user") at--;
  if (at < 0 || !saysNow(chat[at].content)) return false;
  const said = (t: string): Said => ({ t: t.toLowerCase(), db: before, live: db, today });
  const own = said(tidy(chat[at].content)), rest = said(own.t.replace(ORDER_WORDS, " "));
  const topic = has(rest, TOPIC) || DOW_NAMES.some((_, d) => saidDow(rest, d)) || liftDays(db).some((k) => saidDay(rest, k)) || allItems(db).some((x) => saidExercise(rest, x.name));
  const x = input || {};
  try {
    if (names(own, tool, x)) return true;
    // he said what he means, and this isn't it
    if (topic && !(/\b(it|that|them|this|those|these)\b/.test(rest.t) && continues(rest, tool, x))) return false;
    // "yes", "do it now", "move it to Friday now": what he means is in the exchange before, or on a waiting card
    const card = topic ? null : cardFor(before, today, tool, input);
    if (card && before.suggestions[card]?.status === "pending") return true;
    let from = at - 1;
    while (from > 0 && chat[from].role !== "user") from--;
    return names(said(tidy(chat.slice(Math.max(0, from), at + 1).map((m) => m.content).join("\n"))), tool, x);
  } catch { return false; } // input that can't be read
}
