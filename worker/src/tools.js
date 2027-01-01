/**
 * The coach's tools: what the model can ask for in /ai/chat. The app runs the client tools
 * (src/domain/coach.ts and coachPlan.ts) and reports the real result of each one back.
 *
 * Every plan tool is a suggestion by default: the app shows John a card with exact before and after, and he
 * accepts or dismisses it. `apply_now: true` makes the change straight away, with Undo.
 */

const str = (description) => ({ type: "string", ...(description ? { description } : {}) });
const number = (description) => ({ type: "number", ...(description ? { description } : {}) });
const oneOf = (values, description) => ({ type: "string", enum: values, ...(description ? { description } : {}) });
const listOf = (properties, required, description) => ({ type: "array", ...(description ? { description } : {}), items: { type: "object", properties, required } });

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const RUN_ROLES = ["quality", "easy", "long", "none"];
const RUN_TYPES = ["easy", "tempo", "interval", "long", "shake"];
const PRIORITY = ["upperChest", "lateralDelts", "rearDelts", "lats", "biceps"];
const DATE = "YYYY-MM-DD";

const PLAN_INPUT = {
  reason: str("One short plain sentence on why, shown to John on the card."),
  apply_now: { type: "boolean", description: "true ONLY when John's latest message explicitly says to make the change right now (\"do it now\", \"just change it\", \"apply it\"). A plain request or your own idea is not that: leave this out and he gets a card to accept." },
};
const HOW = " By default this only SUGGESTS: John gets a card to accept or dismiss and nothing changes until he accepts. The result tells you which happened.";
const planTool = (name, description, properties, required) => ({
  name, description: description + HOW, input_schema: { type: "object", properties: { ...properties, ...PLAN_INPUT }, required },
});

const EXERCISE = {
  name: str(), sets: number(), reps: str("Reps per set: \"8\", a range \"8-10\", or seconds \"45s\"."), weight: number("Starting weight in lb. Leave out when unknown."),
  muscles: { type: "array", items: { type: "string", enum: PRIORITY }, description: "Priority muscles this works directly, for his weekly volume count. Leave out to let the app decide by name." },
};

const LOG_TOOLS = [
  { name: "log_food", description: "Log food John ate to today's food log.", input_schema: { type: "object", properties: { items: listOf({ name: str(), amt: str(), cal: number(), protein: number(), carbs: number(), fat: number(), fiber: number() }, ["name", "cal", "protein"]) }, required: ["items"] } },
  { name: "log_weight", description: "Record John's bodyweight for today.", input_schema: { type: "object", properties: { lb: number() }, required: ["lb"] } },
  { name: "log_lift", description: "Record a strength set he did.", input_schema: { type: "object", properties: { lift: str(), wt: number(), reps: number() }, required: ["lift", "wt", "reps"] } },
  { name: "remember", description: "Save a durable fact about John for future conversations. This never changes his plan.", input_schema: { type: "object", properties: { note: str() }, required: ["note"] } },
  { name: "log_feel", description: "Record how John feels today. The app may then suggest easing off or stepping up.", input_schema: { type: "object", properties: { mood: oneOf(["wrecked", "tired", "sore", "good", "great"]), tags: { type: "array", items: { type: "string" }, description: "e.g. sore legs, slept bad, cramping, stressed" } }, required: ["mood"] } },
];

const PLAN_TOOLS = [
  planTool("edit_split", "Change his repeating weekly split: which lift day and which run each weekday holds, every week. A weekday can hold a lift and a run together. To MOVE something between weekdays send both days in one call: moving the quality run from Wed to Thu is [{weekday:\"Wed\",run:\"none\"},{weekday:\"Thu\",run:\"quality\"}]. Fields you leave out stay as they are. The week holds one long run. Coming runs are refitted to the new days.", {
    changes: listOf({ weekday: oneOf(WEEKDAYS), lift: str("The name of one of CONTEXT.trainingDays, \"rest\", or \"none\" for no lift."), run: oneOf(RUN_ROLES, "quality is the tempo or interval day") }, ["weekday"]),
  }, ["changes"]),
  planTool("add_training_day", "Create a NEW named lift day with its own exercises, and optionally put it on a weekday. Use this for a 4th or 5th lift day he doesn't have yet. A name or id already in CONTEXT.trainingDays is refused when you send exercises: change that day with edit_program, put it on a weekday with edit_split, or pick a different name. To bring back a day he removed, send its name; without exercises it comes back with its own list. The weekday keeps its run unless you send run.", {
    name: str("What the day is called, e.g. Pump Day"), exercises: listOf(EXERCISE, ["name", "sets", "reps"], "Required for a new day."), weekday: oneOf(WEEKDAYS, "The weekday it repeats on. Leave out to only create it."), run: oneOf(RUN_ROLES, "Only to change that weekday's run too."),
  }, ["name"]),
  planTool("rename_training_day", "Rename a lift day. Its exercises, weekday and history stay.", { day: str("Current name, from CONTEXT.trainingDays"), name: str("New name") }, ["day", "name"]),
  planTool("remove_training_day", "Remove a whole lift day from his program and from every weekday that uses it. Past workouts stay. To only free up one weekday, use edit_split with lift \"none\" instead.", { day: str("Name, from CONTEXT.trainingDays") }, ["day"]),
  planTool("edit_program", "Change the exercises of one lift day, for every future session of it: add or remove an exercise, swap one for another, or set sets, reps or weight.", {
    day: str("Name of the lift day, from CONTEXT.trainingDays"),
    changes: listOf({
      action: oneOf(["add", "remove", "swap", "set"]), exercise: str("The exercise to add, remove, replace or adjust, named as in CONTEXT.trainingDays"), with: str("For swap: the new exercise"),
      sets: EXERCISE.sets, reps: EXERCISE.reps, weight: EXERCISE.weight, muscles: EXERCISE.muscles,
    }, ["action", "exercise"]),
  }, ["day", "changes"]),
  planTool("set_targets", "Change his daily targets. Send only the ones that change.", {
    calories: number("kcal"), protein: number("g"), carbs: number("g"), fat: number("g"), fiber: number("g"), steps: number("steps a day"), day_type: oneOf(["both", "train", "rest"], "Which days the macros are for. Default both."),
  }, []),
  planTool("move_run", "Move ONE planned run to another date, this time only. A run already on that date trades places with it. For every week, use edit_split.", { from: str(DATE), to: str(DATE) }, ["from", "to"]),
  planTool("skip_run", "Drop ONE planned run.", { date: str(DATE) }, ["date"]),
  planTool("edit_run", "Change ONE run's type, miles or note, or add a run on a date that has none (miles needed).", { date: str(DATE), type: oneOf(RUN_TYPES), miles: number(), note: str() }, ["date"]),
  planTool("edit_plan", "Change SEVERAL runs by date in one go. For a single run use move_run, skip_run or edit_run.", {
    changes: listOf({ date: str(DATE), type: oneOf(RUN_TYPES), mi: number(), note: str(), moveTo: str(DATE + " to move this run to"), remove: { type: "boolean" } }, ["date"]),
  }, ["changes"]),
  planTool("rebuild_plan", "Regenerate the whole run plan from his profile with a new goal time ('best' clears it), current weekly miles, longest run, build style, or a new race or time-trial result. Paces and every future run recompute. Run days come from the weekly split: change those with edit_split.", {
    goalTime: str("h:mm:ss for the goal race, or 'best'"), weeklyMi: number(), longMi: number(), push: { type: "boolean" }, resultDist: oneOf(["1 mi", "5K", "10K", "10 mi", "Half", "Marathon"]), resultTime: str(),
  }, []),
  planTool("edit_race", "Add, fix, or remove a race on his calendar (name is the key).", { name: str(), date: str(DATE), where: str(), dist: str(), goal: { type: "boolean" }, done: { type: "boolean" }, result: str(), remove: { type: "boolean" } }, ["name"]),
];

const SERVER_TOOLS = [
  { type: "web_search_20250305", name: "web_search", max_uses: 3 },
  { name: "strava_run_detail", description: "Fetch FULL detail for one of John's Strava activities by its id (ids are in CONTEXT.running.recentActivities): mile splits with pace and HR, laps, best efforts (1K, 1 mile, 5K...), HR zone minutes, cadence, calories, elevation, temperature, perceived exertion, description. Use this whenever he asks to break down, analyze, or compare a run.", input_schema: { type: "object", properties: { id: number() }, required: ["id"] } },
];

export const CHAT_TOOLS = [...SERVER_TOOLS, ...LOG_TOOLS, ...PLAN_TOOLS];
const CLIENT = new Set([...LOG_TOOLS, ...PLAN_TOOLS].map((t) => t.name));
export const isClientTool = (name) => CLIENT.has(name);

/* An app from before results were reported back knows only these, and applies them as soon as they arrive. */
const LEGACY = new Set(["edit_plan", "rebuild_plan", "edit_race"]);
export const LEGACY_TOOLS = [...SERVER_TOOLS, ...LOG_TOOLS.map((t) => (t.name === "log_feel"
  ? { ...t, input_schema: { ...t.input_schema, properties: { ...t.input_schema.properties, mood: oneOf(["wrecked", "tired", "good", "great"]) } } } : t)),
...PLAN_TOOLS.filter((t) => LEGACY.has(t.name)).map((t) => {
  const { reason: _reason, apply_now: _now, ...properties } = t.input_schema.properties;
  return { ...t, description: t.description.replace(HOW, ""), input_schema: { ...t.input_schema, properties } };
})];
export const LEGACY_NOTE = "\n\nOLDER APP VERSION: this phone runs an older app. Only edit_plan, rebuild_plan and edit_race can change his plan here, they apply right away with no card, and you can't see whether they saved. Say what you sent, never that it is done. For any other plan change tell him to update the app first.";
export const LEGACY_RESULT = "Sent to the app. You can't see whether it saved. Tell John what you asked the app to change and that the note in this chat shows the outcome. Do not say it is done. Then respond to anything else he asked.";
