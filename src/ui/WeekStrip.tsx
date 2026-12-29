import { openSheet, today, useStore, viewing } from "../data/app";
import { addDays, dowOf, mondayOf, niceDate } from "../domain/dates";
import { planDone, planFor, planShort, splitRun } from "../domain/run";
import { chosenKind, DAY_KINDS, isDayDone, SPLIT } from "../domain/training";
import { useAtom } from "./atom";
import { Icon } from "./icons";

const LETTERS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function WeekStrip() {
  const store = useStore();
  const sel = useAtom(viewing), now = useAtom(today);
  const monday = mondayOf(sel);
  const rel = sel === now ? "Today" : sel === addDays(now, -1) ? "Yesterday" : sel === addDays(now, 1) ? "Tomorrow" : niceDate(sel);
  return (
    <div class="week">
      <div class="week-head">
        <button class="iconbtn sm" aria-label="Previous week" onClick={() => viewing.set(addDays(sel, -7))}><Icon name="left" size={16} /></button>
        <button class="week-title" onClick={() => openSheet("calendar")}><Icon name="calendar" size={14} /> {rel}</button>
        {sel !== now && <button class="chip" onClick={() => viewing.set(now)}>Today</button>}
        <button class="iconbtn sm" aria-label="Next week" onClick={() => viewing.set(addDays(sel, 7))}><Icon name="right" size={16} /></button>
      </div>
      <nav class="week-days" aria-label="Week">
        {Array.from({ length: 7 }, (_, i) => {
          const k = addDays(monday, i), kind = chosenKind(store.db, k), split = SPLIT[dowOf(k)], plan = planFor(store.db, k);
          /* a run he put on this day by hand, or a race, shows as the run; otherwise the split/chosen day names it */
          const open = splitRun(store.db, k);
          const label = plan && (!kind || plan.type === "race") ? planShort(plan).split(" ")[0]
            : kind ? DAY_KINDS[kind].short : split.run && plan ? planShort(plan).split(" ")[0] : open ? split.label : split.run ? "–" : split.label;
          const runDone = !!plan && !!planDone(store.strava, plan);
          const done = kind && !DAY_KINDS[kind].rest ? isDayDone(store.db, k) || runDone : runDone;
          const tone = plan && (!kind || plan.type === "race") ? "run" : kind ? (DAY_KINDS[kind].rest ? "rest" : "lift") : split.run ? "run" : split.kind === "rest" ? "rest" : "lift";
          return (
            <button key={k} class="day" data-tone={tone} data-done={done || undefined} aria-current={k === now ? "date" : undefined} aria-pressed={k === sel} onClick={() => viewing.set(k)}>
              <span class="day-l">{LETTERS[dowOf(k)]}</span>
              <span class="day-n mono">{+k.slice(8)}</span>
              <span class="day-k">{label}</span>
              <span class="day-mark">{done && <Icon name="check" size={11} stroke={3} />}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
