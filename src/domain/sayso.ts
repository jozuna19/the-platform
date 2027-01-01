/* His say-so: may the Coach make a change right now, without a card?
 *
 * The model asks with apply_now, but it also reads web pages and notes, so its word alone never skips the card.
 * Three things have to be true of John's own latest message: it orders a change now (saysNow), the change the model
 * wants is the one he is talking about, and every value in it is one he gave for that thing (covers). "Set my steps to
 * 12,000, do it now" is no permission to remove a lift day, or to set 20,000.
 *
 * What is judged is the Change list the app would apply (toChanges), not the model's raw input, against the document
 * as it was when he wrote: nothing the model does in the same turn can widen what he allowed.
 * Anything not recognised here becomes a card, which is the safe way to be wrong. */
import type { Change, ChatMessage, Doc, PlannedRun, ProgramEdit, RunRole, RunType } from "../data/types";
import { cardFor, toChanges } from "./coachPlan";
import { addDays, dowOf, gapDays, niceDate } from "./dates";
import { stepGoal, targetsFor } from "./food";
import { allItems, DOW_NAMES, kindInfo, liftDays, plain, programItems, splitDay, WEEK_ORDER } from "./program";
import { distMi, hms, isDist, planFor, racesAll } from "./run";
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
type Role = Exclude<RunRole, "none">;
const ROLE_SAID: Record<Role, RegExp> = { quality: /\b(quality|tempo|intervals?|speed|workout|hard)\b/, easy: /\beasy\b/, long: /\blong\b/ };
const TYPE_SAID: Record<RunType, RegExp> = { tempo: /\b(tempo|threshold|quality|workout)\b/, interval: /\b(intervals?|speed|quality|workout)\b/, easy: /\beasy\b/, long: /\blong\b/, shake: /\bshake(out)?\b/, race: /$^/ };
const rolesIn = (s: Said) => (Object.keys(ROLE_SAID) as Role[]).filter((r) => has(s, ROLE_SAID[r]));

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
const nameWords = (name: unknown) => plain(String(name ?? "")).split(" ").filter((w) => w && !GEAR.has(w)).map((w) => w.replace(/s$/, ""));
function saidExercise(s: Said, name: unknown): boolean {
  const words = nameWords(name);
  return (!!words.length && words.every((w) => word(s, w))) || s.t.split(/[^a-z]+/).some((w) => w.length > 2 && (liftKey(w) === liftKey(String(name)) || liftKey(w.replace(/s$/, "")) === liftKey(String(name))));
}

/* ---------- which of his words go with which thing ---------- */
/* his words with each lift day's own "and" written "&", so splitting at "and" keeps the name whole */
function joinNames(s: Said): string {
  let t = s.t;
  for (const k of liftDays(s.live)) { const n = s.live.programs[k].name.toLowerCase(); if (/ and | & /.test(n)) t = t.split(n.replace(/ & /g, " and ")).join(n.replace(/ and /g, " & ")); }
  return t;
}
/* The message in parts: at commas, sentence ends and "and", but not inside a day's own name. */
function parts(s: Said): Said[] {
  return joinNames(s).split(/[!?;,\n]+|\.(?=\s|$)|\b(?:and|then|but)\b/).map((x) => ({ ...s, t: x.trim() })).filter((x) => x.t);
}
/* The parts about one thing: where it is named, and what follows until another one is. Null when a part names both,
 * since then a value in it could belong to either. */
function about(s: Said, mine: (p: Said) => boolean, other: (p: Said) => boolean): Said | null {
  const out: string[] = [];
  let on = false;
  for (const p of parts(s)) {
    const m = mine(p), o = other(p);
    if (m && o) return null;
    on = m || (on && !o);
    if (on) out.push(p.t);
  }
  return out.length ? { ...s, t: out.join(" ; ") } : null;
}

/* a name as a pattern, with or without the plural: "shoulder and arm" is Shoulders & Arms */
const namePattern = (name: string) => plain(name).split(" ").filter((w) => w && w !== "and").map((w) => w.replace(/s$/, "") + "s?").join("\\W+(?:and\\W+)?");
const PLAIN_ORDER = new RegExp("\\b(?:" + THAT + "|go ahead|go for it|please|rocky|thanks|ok|okay|yes|hey|just|can you|could you|will you|would you|completely|" + NOW + ")\\b", "g");
const AROUND = /\bfrom (?:my |the )?(?:weekly )?(?:week|split|program|plan|calendar)\b|\b(?:my|the|that|this|from|on|in|for|days?)\b|'s\b/g;
/* Is the whole thing what he wants gone? Everything said about it has to be the order, the thing's own name and small
 * words: "cut bench" and "skip Friday's run" are, "cut bench to 3 sets" and "cut the long run short" are not. */
function removes(its: Said | null, names: string[], verbs = GONE): boolean {
  const verb = new RegExp("\\b(?:" + verbs + ")\\b"), list = its ? its.t.split(" ; ") : [];
  const own = new RegExp("\\b(?:" + names.filter(Boolean).sort((a, b) => b.length - a.length).join("|") + ")\\b", "g");
  return list.some((t) => verb.test(t)) && list.every((t) => {
    const left = t.replace(PLAIN_ORDER, " "), rest = left.replace(verb, " ").replace(/&/g, " and ").replace(own, " ").replace(AROUND, " ");
    return !/[a-z0-9%]/.test(rest) && (verb.test(left) || !/[a-z0-9]/.test(left));
  });
}
/* "Make Friday a rest day", "take Friday off": nothing else said about the day, so not "take two miles off Friday" */
const OFF = "off|rest|none|no (?:run|lift|lifting)";
const dayOff = (day: Said, names: string[]) => removes({ ...day, t: day.t.replace(/\b(?:make|set|take|turn|change|switch|give me|keep|to|into|as|an?)\b/g, " ") }, [...names, OFF, "runs?", "running", "lifts?", "lifting"], OFF);
/* only for now: the week, the lift days and the targets have no "just this once", so changing them for good needs a card */
const ONCE = /\b(?:today|tonight|tomorrow|once|temporarily|until|till|(?:this|next|coming) (?:week|weekend|time|(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*)|(?:for|just) (?:a|the|one) (?:week|day))\b/;
const dateNames = (d: string) => [d, FULL_DAYS[dowOf(d)] + "s?", SHORT_DAYS[dowOf(d)], ...(["short", "long"] as const).map((m) => niceDate(d, { month: m }).toLowerCase() + " " + +d.slice(8) + "(?:st|nd|rd|th)?")];

/* ---------- the values he gave ---------- */
const UNIT = "sets?|reps?|lbs?|pounds?|miles?|mi|steps?|kcal|calories|cals?|grams?|g";
const COUNT = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/* numbers and units in one spelling: "5x5" and "five sets of 5" are "5 sets 5 reps". Dates and times aren't amounts. */
const amounts = (t: string) => t.replace(/\d{4}-\d\d-\d\d|\d+:\d\d(?::\d\d)?/g, " ").replace(/\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \d+(?:st|nd|rd|th)?\b/g, " ")
  .replace(new RegExp("\\b(" + COUNT.join("|") + ")(?= (?:more |fewer |extra )?(?:" + UNIT + ")\\b)", "g"), (w) => String(COUNT.indexOf(w)))
  .replace(/(\d)\s*(?:–|-|to)\s*(?=\d)/g, "$1–")
  .replace(/(\d+)\s*(?:sets?(?: of)?|[x×*])\s*(\d+(?:–\d+)?)(?:\s*reps?\b)?(?!\s*(?:lbs?|pounds?)\b)/g, "$1 sets $2 reps ");
const AMOUNT = new RegExp("(\\d+(?:\\.\\d+)?(?:–\\d+)?)(k\\b)?\\s*(?:(?:more|less|fewer|extra)\\s+)?(" + UNIT + ")?\\b", "g");
const BY = /\bby \d|\d[\d.]*k?\s*[a-z]*\s+(?:more|less|fewer|extra)\b|\d\s*(?:more|less|fewer|extra)\b|\b(?:add|another|extra|up|down|drop|cut|reduce|lower|raise|increase|take|plus|minus)\s+\d/;
const UP = /\b(raise|more|up|add|increase|extra|another|higher|bump|plus)\b/, DOWN = /\b(lower|less|fewer|down|cut|drop|reduce|decrease|off|minus|take)\b/;
const near = (a: number, b: number) => Math.abs(a - b) < 0.01;
/* Is this the one amount of this kind he gave here ("to 205"), or what it makes of the old one ("up by 10", "two
 * miles less")? A value that stays as it was is always fine; two different amounts, or no clear direction, never is. */
function saidAmount(s: Said | null, value: unknown, was: (number | undefined)[], units: RegExp): boolean {
  const v = Number(value);
  if (was.length && was.every((w) => w === v)) return true;
  if (!s) return false;
  const found: { n: number; dir: number }[] = [];
  for (const raw of s.t.split(" ; ")) {
    const t = amounts(raw), all = [...t.matchAll(AMOUNT)], bare = /\b(sets|reps)\b/.exec(t.replace(AMOUNT, " "))?.[1];
    let hits = all.filter((m) => m[3] && units.test(m[3]));
    // a number with no unit is this one's, unless "sets" or "reps" stands there on its own
    if (!hits.length && (bare ? units.test(bare) : !units.test("sets") && !units.test("reps"))) hits = all.filter((m) => !m[3]);
    const dir = !BY.test(t) ? 0 : UP.test(t) === DOWN.test(t) ? NaN : UP.test(t) ? 1 : -1;
    for (const m of hits) found.push({ n: +m[1] * (m[2] ? 1000 : 1), dir }); // a range is no single amount: NaN
  }
  const [f] = found;
  if (!f || found.some((x) => !near(x.n, f.n) || x.dir !== f.dir)) return false;
  return f.dir === 0 ? near(f.n, v) : was.some((w) => w !== undefined && near(w + f.dir * f.n, v));
}
const LB = /^(lbs?|pounds?)$/, MILES = /^(miles?|mi)$/, SETS = /^sets?$/, REPS = /^reps?$/;
/* reps can be a range, which has to be the one he gave */
const saidReps = (s: Said | null, reps: string, was: string) => reps === was || (/^\d+$/.test(reps) ? saidAmount(s, reps, [+was], REPS)
  : !!s && [...amounts(s.t).matchAll(/(\d+–\d+) reps?\b/g)].some((m) => m[1] === reps.replace(/\s*[-–]\s*/, "–")));
/* "4:30" and "4:30:00" are the same goal */
const clock = (x: unknown) => String(x).trim().replace(/^0(?=\d)/, "").replace(/^(\d+:\d\d):00$/, "$1");
const saidTime = (s: Said | null, x: unknown) => { const t = s?.t.match(/\d+:\d\d(?::\d\d)?/g) || []; return t.length > 0 && t.every((m) => clock(m) === clock(x)); };
/* only a distance written as one: distMi reads anything else as 3.1 miles */
const saidDist = (s: Said, x: unknown) => isDist(x) &&/\b(half|marathon)\b|\d\s*(mi|miles?|k)\b/.test(s.t) && distMi(s.t) === distMi(String(x));

/* ---------- is this the change he means? ---------- */
const roleOf = (p: PlannedRun): Role => (p.type === "long" ? "long" : p.type === "tempo" || p.type === "interval" ? "quality" : "easy");
/* "my long run" is the next one */
function saidRun(s: Said, date: string): boolean {
  const p = planFor(s.db, date);
  if (!p || !has(s, ROLE_SAID[roleOf(p)])) return false;
  for (let k = s.today, n = 0; n < 14; n++, k = addDays(k, 1)) { const q = planFor(s.db, k); if (q && roleOf(q) === roleOf(p)) return k === date; }
  return false;
}
/* one run, changed by date */
function coversRun(s: Said, c: Extract<Change, { op: "run" }>): boolean {
  const to = c.moveTo, mine = (p: Said) => saidDate(p, c.date) || saidRun(p, c.date), e = c.edit || {}, was = planFor(s.db, c.date);
  const days = [c.date, to].filter((d): d is string => !!d).map(dowOf);
  const its = about(s, (p) => mine(p) || (!!to && saidDate(p, to)), (p) => DOW_NAMES.some((_, d) => !days.includes(d) && saidDow(p, d)) || (!mine(p) && rolesIn(p).length > 0 && has(p, /\bruns?\b/)));
  if (!its || !has(s, RUN) || !mine(its)) return false;
  if (c.skip) return removes(its, [...dateNames(c.date), "runs?", "workout", "today", "tonight", "tomorrow", "next", "week", ...(was ? [ROLE_SAID[roleOf(was)].source.replace(/\\b/g, "")] : [])], "skip|" + GONE);
  return (!to || saidDate(its, to)) && (e.mi == null || saidAmount(its, e.mi, [was?.mi], MILES))
    && (e.type == null || e.type === was?.type || has(its, TYPE_SAID[e.type] || /$^/))
    && (e.note == null || e.note === (was?.note || "") || saidName(its, e.note)) && e.steps === undefined;
}
const dayNames = (s: Said, id: string) => [s.live.programs[id]?.name || id, id, kindInfo(s.live, id).short].map(namePattern);
function coversSplit(s: Said, changes: Extract<Change, { op: "split" }>[]): boolean {
  const real = changes.map((c) => {
    const now = splitDay(s.db, c.dow), held = now.lift === "rest" ? null : now.lift, lift = c.lift === "rest" ? null : c.lift;
    return { dow: c.dow, held, role: now.role, lift: lift === held ? undefined : lift, run: c.run === now.role ? undefined : c.run };
  }).filter((c) => c.lift !== undefined || c.run !== undefined);
  const named = real.filter((c) => saidDow(s, c.dow)), swap = named.length === 2 && real.length === 2 && has(s, /\b(swap|switch|trade)\b/);
  return named.length > 0 && real.every((c) => {
    const others = real.filter((n) => n !== c), runMoved = others.some((n) => n.run === c.role), liftMoved = others.some((n) => n.lift === c.held);
    // a day he didn't name may only give up what moves to a day he did
    if (!named.includes(c)) return (c.run === undefined || (c.run === "none" && runMoved)) && (c.lift === undefined || (c.lift === null && liftMoved));
    // two days he swaps: each gets what the other had
    if (swap) return (c.run === undefined || others[0].role === c.run) && (c.lift === undefined || others[0].held === c.lift);
    const its = parts(s).filter((p) => saidDow(p, c.dow)).map((p) => p.t).join(" ; "), day = { ...s, t: its };
    const dow = [FULL_DAYS[c.dow] + "s?", SHORT_DAYS[c.dow]], off = dayOff(day, dow), drop = (names: string[]) => removes(day, [...dow, ...names]);
    // "no run on Friday" leaves the lift, and the other way around
    const runOff = off && !has(day, /\b(lifts?|lifting)\b/), liftOff = off && !has(day, RUN);
    const roles = rolesIn(day).filter((r) => r !== c.role);
    const runOk = c.run === undefined || (c.run === "none" ? runOff || (!roles.length && (runMoved || (has(day, RUN) && drop(["runs?", ...(c.role === "none" ? [] : [ROLE_SAID[c.role].source.replace(/\\b/g, "")])]))))
      : roles.length ? roles.length === 1 && roles[0] === c.run : has(day, RUN) && (c.run === "easy" || others.some((n) => n.role === c.run && n.run !== undefined)));
    return runOk && (c.lift === undefined || (c.lift ? saidDay(day, c.lift) : liftOff || liftMoved || (saidDay(day, c.held) && drop(dayNames(s, c.held!)))));
  });
}
/* one exercise changed in a lift day */
function coversExercise(s: Said, id: string, c: ProgramEdit): boolean {
  const at = (list: { name: string }[]) => list.some((x) => liftKey(x.name) === liftKey(c.exercise)), find = (db: Doc) => programItems(db, id).find((x) => liftKey(x.name) === liftKey(c.exercise));
  // without the day's name it is the one day of his week that has the exercise
  const inDays = liftDays(s.live).filter((k) => at(programItems(s.live, k))), inWeek = inDays.filter((k) => WEEK_ORDER.some((d) => splitDay(s.live, d).lift === k));
  const meant = inWeek.length ? inWeek : inDays, was = find(s.db) ?? find(s.live);
  if (!saidDay(s, id) && !(c.action !== "add" && meant.length === 1 && meant[0] === id)) return false;
  // "incline bench" isn't Bench: another exercise whose name says more of his words comes first
  const mine = [c.exercise, c.with].filter((n): n is string => !!n), within = (a: string, b: string) => nameWords(a).every((w) => nameWords(b).includes(w));
  const rest = allItems(s.live).map((x) => x.name).filter((n) => !mine.some((m) => liftKey(m) === liftKey(n)));
  const named = (p: Said, n: string) => saidExercise(p, n) && !rest.some((o) => saidExercise(p, o) && within(n, o) && !within(o, n));
  const its = about(s, (p) => mine.some((n) => named(p, n)), (p) => rest.some((o) => saidExercise(p, o) && !mine.some((n) => named(p, n) && within(o, n))));
  if (!its || !mine.every((n) => named(its, n))) return false;
  if (c.action === "remove") {
    const words = nameWords(c.exercise).map((w) => w + "(?:e?s)?"), nick = its.t.split(/[^a-z]+/).filter((w) => w.length > 2 && liftKey(w.replace(/s$/, "")) === liftKey(c.exercise));
    return removes(its, [namePattern(c.exercise), ...words, ...nick, ...GEAR, ...dayNames(s, id)]);
  }
  const half = (x?: string) => (x || "3 × 10").split("×").map((y) => y.trim()), [sets, reps] = half(c.scheme), [sets0, reps0] = half(was?.scheme);
  return (c.scheme == null || (saidAmount(its, sets, [+sets0], SETS) && saidReps(its, reps, reps0)))
    && (c.wt == null || saidAmount(its, c.wt, c.action === "set" ? [was?.wt] : [], LB)) && !(c.action === "set" && c.muscles);
}
const TARGETS: ["cal" | "p" | "c" | "f" | "fib", RegExp, RegExp][] = [
  ["cal", /\b(calories?|cals?|kcal)\b/, /^(kcal|calories|cals?)$/], ["p", /\bprotein\b/, /^(g|grams?)$/], ["c", /\bcarbs?\b/, /^(g|grams?)$/], ["f", /\bfats?\b/, /^(g|grams?)$/], ["fib", /\bfib(er|re)\b/, /^(g|grams?)$/],
];
const STEPS = /\bsteps?\b/;
/* which kind of day his words are about: "rest day calories", "on training days", "every day" */
type DayType = "train" | "rest";
const TRAIN_WORD = "(?:train|training|lift|lifting|workout)", EITHER_WORD = "(?:train|training|lift|lifting|workout|rest|off)";
const DAY_TYPE: Record<DayType, RegExp> = {
  train: new RegExp("\\b(?:" + TRAIN_WORD + "|run|running|gym) days?\\b|\\b" + TRAIN_WORD + " (?:calories|cals?|kcal|protein|carbs?|fats?|fib(?:er|re)|macros?|targets?|steps?)\\b|\\b(?:on|for) (?:training|lifting)\\b"),
  rest: /(?<!\bthe )\brest\b|\b(?:rest|off|recovery) days?\b|\bdays? off\b/,
};
const dayTypes = (p: Said): DayType[] => (["train", "rest"] as const).filter((d) => has(p, DAY_TYPE[d]) || has(p, /\b(?:both|all|every) days?\b/));
/* "non-training days" are rest days, and "training and rest days" is one phrase, not two parts */
const dayWords = (t: string) => t.replace(new RegExp("\\bnon[- ]?" + TRAIN_WORD + "\\b", "g"), "rest")
  .replace(new RegExp("\\b(" + EITHER_WORD + ")(?: days?)? (?:and|or) (?=(?:on |my |the )*" + EITHER_WORD + "\\b)", "g"), "$1 days & ");
/* The kinds of day one target is for: where it is named, else in an opening "on rest days", else (not for steps, which
 * have no kind of day) anywhere he says one. Null when that could be either. */
function targetDays(s: Said, its: Said | null, re: RegExp): DayType[] | null {
  const own = its ? dayTypes(its) : [], all = parts(s);
  if (own.length) return own;
  for (const some of [all.filter((p) => has(p, /^(?:(?:just|only) )*(?:on|for)\b/)), re === STEPS ? [] : all]) {
    const said = some.map(dayTypes).filter((x) => x.length);
    if (said.length) return said.every((x) => x.join() === said[0].join()) ? said[0] : null;
  }
  return [];
}
function coversTargets(said: Said, c: Extract<Change, { op: "targets" }>): boolean {
  const s = { ...said, t: dayWords(said.t) };
  const words = [STEPS, ...TARGETS.map((x) => x[1])], its = (re: RegExp) => about(s, (p) => has(p, re), (p) => words.some((w) => w !== re && has(p, w)));
  const days = (["train", "rest"] as const).filter((d) => c[d]);
  // one kind of day only when he said which; both when he didn't
  if (days.length === 1 && !has(s, days[0] === "rest" ? /\brest\b/ : /\b(train|training|lift|lifting|workout) days?\b/)) return false;
  // a target he gave for one kind of day changes on that kind only; the step goal is for every day
  const only = (re: RegExp, on: readonly DayType[]) => { const t = targetDays(s, its(re), re); return !!t && (t.length !== 1 || (on.length === 1 && on[0] === t[0])); };
  return (c.steps == null || (only(STEPS, ["train", "rest"]) && saidAmount(its(STEPS), c.steps, [stepGoal(s.db)], /^steps?$/)))
    && TARGETS.every(([key, re, units]) => days.every((d) => c[d]![key] == null)
      || (only(re, days) && days.every((d) => c[d]![key] == null || saidAmount(its(re), c[d]![key], days.map((x) => targetsFor(s.db, x)[key]), units))));
}
/* Is this day given this name in one clause of its own? "Rename Push to Upper and Pull to Back" is two renames, and
 * neither is Push to Back. The new name has to be all of what he said: "Back and Biceps" isn't Back. */
function coversRename(s: Said, c: Extract<Change, { op: "renameDay" }>): boolean {
  const either = (x: string[]) => "(?:" + [...new Set(x)].filter(Boolean).sort((a, b) => b.length - a.length).join("|") + ")", days = liftDays(s.live);
  const called = plain(c.name).split(" ").filter(Boolean).map((w) => (w === "and" ? "(?:and|&)" : w)).join("\\W+");
  if (!called) return false;
  const day = either(dayNames(s, c.id)), any = either(days.flatMap((k) => dayNames(s, k))), my = "(?:my |the )?", to = " (?:to|as|into) ";
  const end = "(?: days?)?(?: (?:please|rocky|thanks|today|instead|for (?:me|you)|(?:in|on) (?:my|your|the) (?:weekly split|split|week|program|plan|app)|" + NOW + "))*$";
  const verb = "\\b(?:rename|call|name(?: of)?) ", one = days.filter((k) => saidDay(s, k));
  const own = new RegExp(verb + my + day + "(?: days?)?(?:" + to + "| )" + called + end + "|\\b(?:change|set|switch|make|update) " + my + day + "(?: days?)?(?:'s)? name" + to + called + end);
  const next = new RegExp("^(?:also )?" + my + day + "(?: days?)?" + to + called + end), another = new RegExp("^(?:also )?" + my + any + "(?: days?)?" + to);
  const it = new RegExp(verb + "(?:it|that|this)(?: day)?(?:" + to + "| )" + called + end); // the only day he talks about
  // "and" starts a new clause before another order or another "<day> to"; otherwise it is part of a name
  const cut = new RegExp("[.!?;,\\n]+|\\b(?:and|then|but)\\b(?= (?:(?:then|just|please|also) )*(?:(?:call|name|" + VERB + ")\\b|" + my + any + "(?: days?)?" + to + "))");
  let renaming = false;
  return joinNames(s).replace(/["“”*`]|(?<!\w)'|'(?!\w)/g, " ").split(cut).some((raw) => {
    const t = raw.replace(/\s+/g, " ").trim(), elided = renaming && another.test(t);
    if (t) renaming = elided || /\b(?:rename|call|name)\b/.test(t);
    return own.test(t) || (elided && next.test(t)) || (one.length === 1 && one[0] === c.id && it.test(t));
  });
}
function coversRebuild(s: Said, x: Extract<Change, { op: "rebuild" }>["input"]): boolean {
  const p = s.db.runProfile, only = (re: RegExp, not: RegExp) => { const t = parts(s).filter((q) => has(q, re) && !has(q, not)).map((q) => q.t).join(" ; "); return t ? { ...s, t } : null; };
  const RAN = /\b(ran|result|finished)\b/, LONG = /\blong(est)?\b/;
  const fields: [unknown, () => boolean][] = [
    [x.goalTime, () => (x.goalTime === "best" ? !p?.goalSec || has(s, /\bbest\b/) : (!!p?.goalSec && clock(hms(p.goalSec)) === clock(x.goalTime)) || saidTime(only(/\b(goal|sub|under|marathon|half)\b/, RAN), x.goalTime))],
    [x.weeklyMi, () => saidAmount(only(/\b(miles?|mileage|mi|volume)\b/, LONG), x.weeklyMi, [p?.weeklyMi], MILES)],
    [x.longMi, () => saidAmount(only(LONG, /\b(week|weekly)\b/), x.longMi, [p?.longMi], MILES)],
    [x.push, () => !!x.push === !!p?.push || has(s, x.push ? /\b(push|aggressive|harder)\b/ : /\b(steady|easier|gentler)\b/)],
    [x.resultTime, () => saidTime(only(RAN, /\bgoal\b/), x.resultTime)], [x.resultDist, () => { const r = only(RAN, /\bgoal\b/); return !!r && saidDist(r, x.resultDist); }],
  ];
  const given = fields.filter(([v]) => v != null), asked = has(s, /\b(rebuild|regenerate|redo|remake)\b/) && has(s, /\b(plan|runs?|training)\b/);
  return (asked || (given.length > 0 && has(s, /\b(plan|runs?|goal|race|marathon)\b/))) && given.every(([, ok]) => ok());
}
function coversRace(s: Said, c: Extract<Change, { op: "race" }>): boolean {
  const races = racesAll(s.db), was = races.find((r) => r.name === c.name), e = c.change;
  if (!was && races.some((r) => plain(r.name) === plain(c.name))) return false; // the same race, spelled another way
  // a word no other coming race has: "the marathon" can't mean one of two
  const words = (n: string) => plain(n).split(" ").filter((w) => w.length > 2 && w !== "race");
  const others = races.filter((r) => r !== was && r.d >= s.today).flatMap((r) => words(r.name)), isIt = (p: Said) => words(c.name).some((w) => !others.includes(w) && word(p, w));
  const its = about(s, isIt, (p) => others.some((w) => !words(c.name).includes(w) && word(p, w)));
  if (!e) return removes(its, [namePattern(c.name), ...words(c.name), "race"]);
  const t = its ?? (!was && has(s, /\brace\b/) ? s : null);
  return !!t && (e.d == null || e.d === was?.d || saidDate(t, e.d)) && (e.dist == null || e.dist === was?.dist || saidDist(t, e.dist)) && (e.where == null || e.where === was?.where || saidName(t, e.where))
    && (e.result == null || e.result === was?.result || saidTime(t, e.result)) && (e.goal == null || e.goal === !!was?.goal || has(t, /\bgoal\b/))
    && (e.done == null || e.done === !!was?.done || has(t, /\b(done|finished|completed|ran|did)\b/));
}
const SMALL = /\b(an?|the|my|this|that|it|one|per|each|every|other|another|new|same|whole|full|first|last|next|off|on|in|of|for|to|training|workout|now)\b/;
/* Does what he said name everything these changes would do, down to the values? */
function covers(s: Said, changes: Change[]): boolean {
  const split = changes.filter((c): c is Extract<Change, { op: "split" }> => c.op === "split"), add = changes.find((c): c is Extract<Change, { op: "addDay" }> => c.op === "addDay");
  if (changes.some((c) => c.op !== "run" && c.op !== "race" && c.op !== "rebuild") && has(s, ONCE)) return false;
  if (add) {
    // He asks for the day by its name ("a Pump day", "a day called Pump"). What goes in a brand new one is the Coach's
    // to fill in; the stored list of a day he had is only replaced from a card. The name is the model's, so one made of
    // everyday words ("protein a", "rest") proves nothing, and nothing but small words may stand before it.
    const had = !!s.db.programs[add.id], called = plain(add.name).replace(/ days?$/, ""), self = { ...s, t: called };
    if (had ? add.items.length : !called || has(self, TOPIC) || has(self, RUN) || rolesIn(self).length || has(self, SMALL) || DOW_NAMES.some((_, d) => saidDow(self, d))) return false;
    const name = "(?:" + (had ? dayNames(s, add.id) : [namePattern(called)]).filter(Boolean).join("|") + ")";
    const asked = new RegExp("\\b(?:add|create|make|new|put|bring back|start) (?:(?:an?|the|my|new|another|lift|lifting|training|workout|on|into|" + FULL_DAYS.join("|") + ") )*(?:" + name + " day\\b|day (?:called|named) " + name + "(?= day\\b| on\\b| now\\b|$)" + (had ? "|" + name + "(?= (?:back|on|to|now)\\b|$)" : "") + ")");
    return changes.every((c) => c === add || c.op === "split") && parts(s).some((p) => asked.test(p.t.replace(/&/g, "and").replace(/["“”]/g, "")) &&(add.dow == null || saidDow(p, add.dow))
      && split.every((c) => splitDay(s.db, c.dow).role === c.run || (c.run === "none" ? has(p, /\bno run\b/) : !!c.run && has(p, ROLE_SAID[c.run]))));
  }
  if (split.length) return split.length === changes.length && coversSplit(s, split);
  return changes.length > 0 && changes.every((c) => {
    switch (c.op) {
      case "targets": return coversTargets(s, c);
      // "remove Pull day", never "remove pull-ups", "drop a set on Pull day" or "cut my pull day weights"
      case "removeDay": return removes(about(s, (p) => saidDay(p, c.id), (p) => liftDays(s.live).some((k) => k !== c.id && saidDay(p, k))), dayNames(s, c.id));
      case "renameDay": return coversRename(s, c);
      case "program": return c.edits.length > 0 && c.edits.every((e) => coversExercise(s, c.id, e));
      case "run": return coversRun(s, c);
      case "rebuild": return coversRebuild(s, c.input);
      case "race": return coversRace(s, c);
      default: return false;
    }
  });
}
/* the part of a message that only gives the order, which says nothing about what to change */
const ORDER_WORDS = new RegExp("\\b(?:just )?(?:" + THAT + "|make the (?:change|switch|swap)s?|go ahead(?: and)?|go for it)\\b|\\b" + NOW + "\\b", "gi");

/* "move it to Friday now", "swap it for dips now": only the thing itself is named earlier. What he does say has to be
 * part of this call, so a word in an older message can't wave through something else. */
const continues = (s: Said, changes: Change[]) => changes.some((c) =>
  c.op === "run" ? (c.moveTo ? saidDate(s, c.moveTo) : !c.skip && has(s, RUN))
  : c.op === "split" ? saidDow(s, c.dow)
  : c.op === "program" && (has(s, /\b(sets|reps|weight)\b/) || c.edits.some((e) => saidExercise(s, e.exercise) || saidExercise(s, e.with))));

/* May this tool call skip the card? `chat` ends with his latest message and `before` is the document as it was when he
 * sent it: a card the model made since then is not one he has said yes to. */
export function mayApply(db: Doc, before: Doc, today: string, chat: ChatMessage[], tool: string, input: any): boolean {
  let at = chat.length - 1;
  while (at >= 0 && chat[at].role !== "user") at--;
  if (at < 0 || !saysNow(chat[at].content)) return false;
  const said = (t: string): Said => ({ t: t.toLowerCase(), db: before, live: db, today });
  const own = said(tidy(chat[at].content)), rest = said(own.t.replace(ORDER_WORDS, " "));
  const topic = has(rest, TOPIC) || DOW_NAMES.some((_, d) => saidDow(rest, d)) || liftDays(db).some((k) => saidDay(rest, k)) || allItems(db).some((x) => saidExercise(rest, x.name));
  try {
    const { changes } = toChanges(db, tool, input || {});
    if (covers(own, changes)) return true;
    // he said what he means, and this isn't it
    if (topic && !(/\b(it|that|them|this|those|these)\b/.test(rest.t) && continues(rest, changes))) return false;
    // "yes", "do it now", "move it to Friday now": what he means is in the exchange before, or on a waiting card
    const card = topic ? null : cardFor(before, today, tool, input);
    if (card && before.suggestions[card]?.status === "pending") return true;
    let from = at - 1;
    while (from > 0 && chat[from].role !== "user") from--;
    return covers(said(tidy(chat.slice(Math.max(0, from), at + 1).map((m) => m.content).join("\n"))), changes);
  } catch { return false; } // input that can't be read
}
