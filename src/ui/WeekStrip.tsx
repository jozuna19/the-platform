import { openSheet, today, useStore, viewing } from "../data/app";
import type { Doc } from "../data/types";
import { addDays, dowOf, mondayOf, niceDate } from "../domain/dates";
import { planDone, planFor, planShort, splitRun } from "../domain/run";
import { chosenKind, isDayDone, isLiftKind, kindInfo, ROLE_LABEL, splitDay, suggestedKind } from "../domain/training";
import { useAtom } from "./atom";
import { Icon } from "./icons";

const LETTERS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

type Part = { text: string; tone: "lift" | "run" | "rest" };
/* What a day is called on the strip: one label, or two when it holds a lift and a run. A day the split gives
 * to both leads with the lift; a run he put on a lift day by hand, or a race, leads with the run. */
export function dayParts(db: Doc, k: string): Part[] {
  const chosen = chosenKind(db, k), kind = chosen ?? suggestedKind(db, k), split = splitDay(db, dowOf(k)), plan = planFor(db, k);
  const open = splitRun(db, k);
  const run: Part | null = plan ? { text: planShort(plan).split(" ")[0], tone: "run" } : open ? { text: ROLE_LABEL[split.role], tone: "run" } : null;
  const lift: Part | null = kind && !kindInfo(db, kind).rest ? { text: kindInfo(db, kind).short, tone: "lift" } : null;
  if (lift && run) return plan?.type === "race" || (!chosen && !split.run) ? [run, lift] : [lift, run];
  if (chosen && !lift && plan?.type !== "race") return [{ text: kindInfo(db, chosen).short, tone: "rest" }, ...(run ? [run] : [])];
  if (lift || run) return [(lift || run)!];
  return [split.run ? { text: "–", tone: "run" } : { text: kind ? kindInfo(db, kind).short : split.label, tone: "rest" }];
}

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
          const db = store.db, k = addDays(monday, i), split = splitDay(db, dowOf(k)), plan = planFor(db, k);
          const [main, second] = dayParts(db, k);
          const ran = !!plan && !!planDone(store.strava, plan), lifted = isDayDone(db, k);
          // a day the split gives to a lift and a run is done when both are
          const both = !!plan && !!split.run && isLiftKind(db, split.lift) && (chosenKind(db, k) ?? split.lift) === split.lift;
          const done = both ? ran && lifted : ran || lifted;
          return (
            <button key={k} class="day" data-tone={main.tone} data-done={done || undefined} aria-current={k === now ? "date" : undefined} aria-pressed={k === sel} onClick={() => viewing.set(k)}>
              <span class="day-l">{LETTERS[dowOf(k)]}</span>
              <span class="day-n mono">{+k.slice(8)}</span>
              <span class="day-k">{main.text}</span>
              {second && <span class="day-k2" data-tone={second.tone}>{second.text}</span>}
              <span class="day-mark">{done && <Icon name="check" size={11} stroke={3} />}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
