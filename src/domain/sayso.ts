/* His say-so: may the Coach make a change right now, without a card?
 *
 * The model asks with apply_now, but it also reads web pages and notes, so its word alone never skips the card.
 * Two things have to be true of John's own latest message: it orders a change now (saysNow), and the change the
 * model wants is the one he is talking about (covers). "Set my steps to 12,000, do it now" is no permission to
 * remove a lift day. Anything not recognised here becomes a card, which is the safe way to be wrong. */
import type { ChatMessage, Doc, RunRole } from "../data/types";
import { cardFor } from "./coachPlan";
import { addDays, dowOf, niceDate } from "./dates";
import { allItems, DOW_NAMES, findDay, kindInfo, liftDays, plain, splitDay } from "./program";
import { distMi, planFor } from "./run";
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

/* ---------- is this the change he means? ---------- */
const FULL_DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const SHORT_DAYS = ["sun", "mon", "tues?", "wed", "thu(?:rs?)?", "fri", "sat"];
const RUN = /\b(runs?|running|jog|tempo|intervals?|quality|long|easy|shakeout|miles?|mi|mileage)\b/;
const GONE = "(?:remove|delete|drop|cut|cancel|ditch|scrap|get rid of|take out)";
const TOPIC = /\b(runs?|running|tempo|intervals?|quality|miles?|mileage|lifts?|lifting|split|steps?|calories|kcal|macros?|targets?|protein|carbs?|fat|fib(?:er|re)|sets|reps|weight|race|marathon|plan|goal|day|rest|today|tomorrow)\b/;
const ROLE_SAID: Record<RunRole, RegExp> = { quality: /\b(quality|tempo|intervals?|speed|workout|hard)\b/, easy: /\beasy\b/, long: /\blong\b/, none: /\b(off|rest|no run|none)\b/ };

interface Said { t: string; db: Doc; today: string }
const has = (s: Said, re: RegExp) => re.test(s.t);
const word = (s: Said, w: string) => new RegExp("\\b" + w + "(?:s|es)?\\b").test(s.t);
const saidDow = (s: Said, dow: number) => has(s, new RegExp("\\b(?:" + FULL_DAYS[dow] + "|" + SHORT_DAYS[dow] + ")s?\\b"));
const saidDate = (s: Said, d: unknown) => typeof d === "string" && !isNaN(dowOf(d)) && (
  saidDow(s, dowOf(d)) || s.t.includes(d) || has(s, new RegExp("\\b(?:" + niceDate(d, { month: "short" }).toLowerCase() + "|" + niceDate(d, { month: "long" }).toLowerCase() + ") " + +d.slice(8) + "\\b"))
  || (d === s.today && has(s, /\b(today|tonight)\b/)) || (d === addDays(s.today, 1) && has(s, /\btomorrow\b/)));
const saidName = (s: Said, name: string) => { const n = plain(name); return !!n && (" " + plain(s.t) + " ").includes(" " + n + " "); };
const saidDay = (s: Said, id: string | null) => !!id && (saidName(s, s.db.programs[id]?.name || id) || saidName(s, id) || saidName(s, kindInfo(s.db, id).short));
/* an exercise, by every word of its name but the equipment ("incline press" is his Incline DB Press) */
const GEAR = new Set(["db", "dumbbell", "barbell", "cable", "machine", "heavy", "seated", "standing"]);
function saidExercise(s: Said, name: unknown): boolean {
  const words = plain(String(name ?? "")).split(" ").filter((w) => w && !GEAR.has(w)).map((w) => w.replace(/s$/, ""));
  return (!!words.length && words.every((w) => word(s, w))) || s.t.split(/[^a-z]+/).some((w) => w.length > 2 && (liftKey(w) === liftKey(String(name)) || liftKey(w.replace(/s$/, "")) === liftKey(String(name))));
}
const saidRun = (s: Said, date: unknown) => { const p = typeof date === "string" ? planFor(s.db, date) : null; return !!p && has(s, ROLE_SAID[p.type === "long" ? "long" : p.type === "tempo" || p.type === "interval" ? "quality" : "easy"]); };

/* one run changed by date */
function coversRun(s: Said, c: { date: unknown; moveTo?: unknown; remove?: boolean }): boolean {
  if (!has(s, RUN)) return false;
  if (c.remove) return has(s, new RegExp("\\b(?:skip|" + GONE + ")\\b")) && (saidDate(s, c.date) || saidRun(s, c.date));
  return c.moveTo ? saidDate(s, c.moveTo) : saidDate(s, c.date) || saidRun(s, c.date);
}
function coversSplit(s: Said, changes: any[]): boolean {
  const day = (c: any) => DOW_NAMES.findIndex((d) => d.toLowerCase() === String(c?.weekday ?? "").slice(0, 3).toLowerCase());
  const real = changes.map((c) => {
    const dow = day(c), now = splitDay(s.db, Math.max(0, dow));
    const none = (x: unknown) => x == null || /^(none|run|rest|off|)$/i.test(String(x).trim());
    const lift = c.lift === undefined ? undefined : none(c.lift) ? null : findDay(s.db, c.lift), run = c.run === undefined ? undefined : none(c.run) ? "none" : String(c.run);
    const held = now.lift === "rest" ? null : now.lift;
    return { dow, held, role: now.role as string, lift: lift === held ? undefined : lift, run: run === now.role ? undefined : run };
  }).filter((c) => c.lift !== undefined || c.run !== undefined);
  const named = real.filter((c) => c.dow >= 0 && saidDow(s, c.dow)), trade = named.length > 1 && has(s, /\b(swap|switch|trade)\b/);
  return named.length > 0 && real.every((c) => {
    // a day he didn't name may only give up what moves to a day he did
    if (!named.includes(c)) return (c.run === undefined || (c.run === "none" && named.some((n) => n.run === c.role))) && (c.lift === undefined || (c.lift === null && named.some((n) => n.lift === c.held)));
    return trade || ((c.run === undefined || has(s, RUN) || has(s, ROLE_SAID[c.run as RunRole] || /$^/))
      && (c.lift === undefined || (c.lift ? saidDay(s, c.lift) : saidDay(s, c.held) || has(s, /\b(lift|lifting|rest|off)\b/))));
  });
}
const TARGETS: [string, RegExp][] = [["steps", /\bsteps?\b/], ["calories", /\b(calories?|cals?|kcal)\b/], ["protein", /\bprotein\b/], ["carbs", /\bcarbs?\b/], ["fat", /\bfats?\b/], ["fiber", /\bfib(er|re)\b/]];
const REBUILD: [string, RegExp][] = [["goalTime", /\b(goal|best|sub)\b|\d:\d\d/], ["weeklyMi", /\b(miles?|mileage|mi|volume)\b/], ["longMi", /\blong(est)?\b/], ["push", /\b(push|steady|aggressive|harder|easier)\b/], ["resultTime", /\d:\d\d/]];
/* Does what he said name everything this call would change? */
function names(s: Said, tool: string, x: any): boolean {
  const given = (fields: [string, RegExp][]) => fields.filter(([k]) => x[k] != null), gone = new RegExp("\\b" + GONE + "\\b");
  switch (tool) {
    case "set_targets": return given(TARGETS).every(([k, re]) => has(s, re) || has(s, k === "steps" ? /\btargets\b/ : /\b(targets|macros)\b/));
    case "remove_training_day": {
      // "remove Pull day", never "remove pull-ups", "drop a set on Pull day" or "cut my pull day weights"
      const id = findDay(s.db, x.day);
      const called = id ? [s.db.programs[id].name, id].map((n) => plain(n).replace(/ /g, "\\W+(?:and\\W+)?")) : [];
      return !!id && new RegExp("\\b" + GONE + " (?:(?:my|the|that|this|whole|entire) )*(?:" + called.join("|") + ")(?: days?)?(?:(?= (?:now|right|from my|completely|please)\\b)|\\s*(?:[.,!?;\\n]|$))").test(s.t.replace(/&/g, "and"));
    }
    case "rename_training_day": return has(s, /\b(rename|call|name)\b/) && saidDay(s, findDay(s.db, x.day)) && saidName(s, String(x.name ?? ""));
    case "add_training_day": {
      const dow = DOW_NAMES.findIndex((d) => d.toLowerCase() === String(x.weekday ?? "").slice(0, 3).toLowerCase());
      return has(s, /\b(add|create|make|new|put|bring back|start)\b/) && (has(s, /\bday\b/) || saidName(s, String(x.name ?? ""))) && (dow < 0 || saidDow(s, dow)) && (x.run == null || has(s, RUN));
    }
    case "edit_split": return Array.isArray(x.changes) && coversSplit(s, x.changes);
    case "edit_program":
      return Array.isArray(x.changes) && x.changes.every((c: any) => saidExercise(s, c?.exercise) && (c.action !== "swap" || saidExercise(s, c.with)) && (c.action !== "remove" || has(s, gone)));
    case "move_run": return coversRun(s, { date: x.from, moveTo: x.to });
    case "skip_run": return coversRun(s, { date: x.date, remove: true });
    case "edit_run": return coversRun(s, { date: x.date });
    case "edit_plan": return Array.isArray(x.changes) && x.changes.length > 0 && x.changes.every((c: any) => coversRun(s, c || {}));
    case "rebuild_plan": {
      const fields = given(REBUILD);
      return (has(s, /\b(rebuild|regenerate|redo|remake)\b/) && has(s, /\b(plan|runs?|training)\b/)) || (fields.length > 0 && has(s, /\b(plan|runs?|goal|race|marathon)\b/) && fields.every(([, re]) => has(s, re)));
    }
    case "edit_race": {
      const words = plain(String(x.name ?? "")).split(" ").filter((w) => w.length > 2 && w !== "race"), named = words.some((w) => word(s, w));
      return x.remove ? has(s, gone) && named : named || (has(s, /\brace\b/) && (!x.dist || s.t.includes(String(x.dist).toLowerCase()) || distMi(s.t) === distMi(String(x.dist))));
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
  if (tool === "edit_split") return list.some((c) => SHORT_DAYS.some((_, d) => saidDow(s, d) && DOW_NAMES[d].toLowerCase() === String(c?.weekday ?? "").slice(0, 3).toLowerCase()));
  if (tool === "edit_program") return list.some((c) => saidExercise(s, c?.exercise) || saidExercise(s, c?.with)) || has(s, /\b(sets|reps|weight)\b/);
  return false;
}
/* the numbers of a targets call, as written in the messages: 12000, 12,000 (see tidy) or 12k */
const saidNumbers = (s: Said, x: any) => TARGETS.every(([k]) => x[k] == null || has(s, new RegExp("\\b" + x[k] + "\\b")) || (x[k] % 1000 === 0 && has(s, new RegExp("\\b" + x[k] / 1000 + "k\\b"))));

/* May this tool call skip the card? `chat` ends with his latest message. */
export function mayApply(db: Doc, today: string, chat: ChatMessage[], tool: string, input: any): boolean {
  let at = chat.length - 1;
  while (at >= 0 && chat[at].role !== "user") at--;
  if (at < 0 || !saysNow(chat[at].content)) return false;
  const said = (t: string): Said => ({ t: t.toLowerCase(), db, today });
  const own = said(tidy(chat[at].content)), rest = said(own.t.replace(ORDER_WORDS, " "));
  const topic = has(rest, TOPIC) || DOW_NAMES.some((_, d) => saidDow(rest, d)) || liftDays(db).some((k) => saidDay(rest, k)) || allItems(db).some((x) => saidExercise(rest, x.name));
  const x = input || {};
  try {
    if (names(own, tool, x)) return true;
    // he said what he means, and this isn't it
    if (topic && !(/\b(it|that|them|this|those|these)\b/.test(rest.t) && continues(rest, tool, x))) return false;
    // "yes", "do it now", "move it to Friday now": what he means is in the exchange before, or on a waiting card
    const card = topic ? null : cardFor(db, today, tool, input);
    if (card && db.suggestions[card]?.status === "pending") return true;
    let from = at - 1;
    while (from > 0 && chat[from].role !== "user") from--;
    const exchange = said(tidy(chat.slice(Math.max(0, from), at + 1).map((m) => m.content).join("\n")));
    return names(exchange, tool, x) && (tool !== "set_targets" || saidNumbers(exchange, x));
  } catch { return false; } // input that can't be read
}
