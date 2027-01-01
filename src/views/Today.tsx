import { goTab, openSheet, today, useStore, viewing } from "../data/app";
import { lastSync } from "../domain/body";
import { gapDays, niceDate } from "../domain/dates";
import { dayMuscles, recovering, runMuscles } from "../domain/muscles";
import { pillars, type Pillar } from "../domain/pillars";
import { fmtPace, goalRace, MARATHON_DAY, paceFor, planDone, planFor, planLabel, curZones, RUN_TYPE, runsOn, splitRun } from "../domain/run";
import { isDayDone, kindInfo, plannedKind, sessionFor, setsSummary } from "../domain/training";
import { HABITS, stackStatus, toggleHabit } from "../domain/stack";
import { trainingDays } from "../domain/streaks";
import { useAtom } from "../ui/atom";
import { BodyModel, MapToggle, useMapOpen } from "../ui/BodyModel";
import { Icon } from "../ui/icons";
import { Card, Stat } from "../ui/kit";
import { OrbitHud } from "../ui/OrbitHud";
import { WeekStrip } from "../ui/WeekStrip";
import { CoachCardView, ReadinessCard, StreakStats, WeightCard } from "./shared";
import { PlanUpdates } from "./suggestions";

export function dayHighlight(store: ReturnType<typeof useStore>, k: string) {
  const kind = plannedKind(store.db, k), plan = planFor(store.db, k);
  const run = plan?.type ?? splitRun(store.db, k);
  const targets = !kind && run ? runMuscles(run) : dayMuscles(store.db, k, kind);
  return { ...targets, recovering: recovering(store.db, k) };
}

function Countdown({ day }: { day: string }) {
  const store = useStore();
  const left = gapDays(day, MARATHON_DAY), goal = goalRace(store.db, day);
  if (left < 0) return null;
  return (
    <button class="countdown" onClick={() => goTab("run")}>
      <Icon name="flag" size={16} />
      <span><b>Atlanta Marathon</b><small>March 7, 2027{goal && goal.d < MARATHON_DAY ? " · next: " + goal.name : ""}</small></span>
      <span class="countdown-n mono">{left}<small>{left === 1 ? "day" : "days"}</small></span>
    </button>
  );
}

function Sessions({ day }: { day: string }) {
  const store = useStore();
  const db = store.db, kind = plannedKind(db, day), plan = planFor(db, day);
  const done = plan ? planDone(store.strava, plan) : null;
  const info = kind ? kindInfo(db, kind) : null;
  const session = sessionFor(db, day), sets = setsSummary(db, day);
  const zones = curZones(db, store.strava, day);
  const open = splitRun(db, day), ran = open ? runsOn(store.strava, day)[0] : null;
  return (
    <Card title="Session" brackets>
      {info && (
        <button class="session" onClick={() => goTab("train")} data-done={isDayDone(db, day) || undefined}>
          <span class="session-icon ember"><Icon name="train" /></span>
          <span class="session-main">
            <b>{info.name}{info.rest ? " day" : ""}</b>
            <small>{info.rest ? "Hit protein, get your steps." : info.cardio ? (db.log[day]?.done ? "Logged" : "Not logged yet") : session.exercises.slice(0, 3).map((x) => x.name).join(" · ") || info.tag}</small>
          </span>
          <span class="session-end mono">{!info.rest && !info.cardio && sets.total ? sets.done + "/" + sets.total : ""}<Icon name="right" size={16} /></span>
        </button>
      )}
      {plan && (
        <button class="session" onClick={() => goTab("run")} data-done={!!done || undefined}>
          <span class="session-icon cyan"><Icon name="run" /></span>
          <span class="session-main">
            <b>{planLabel(plan)}</b>
            <small>{done ? "Done · " + done.mi.toFixed(2) + " mi @ " + fmtPace(done.runs[0].paceSec) : paceFor(plan, zones)}</small>
          </span>
          <span class="session-end"><Icon name="right" size={16} /></span>
        </button>
      )}
      {open && (
        <button class="session" onClick={() => goTab("run")} data-done={!!ran || undefined}>
          <span class="session-icon cyan"><Icon name="run" /></span>
          <span class="session-main">
            <b>{RUN_TYPE[open].n}{open === "long" ? "" : " run"}</b>
            <small>{ran ? "Done · " + ran.mi.toFixed(2) + " mi @ " + fmtPace(ran.paceSec) : RUN_TYPE[open].pace}</small>
          </span>
          <span class="session-end"><Icon name="right" size={16} /></span>
        </button>
      )}
      {!info && !plan && !open && (
        <button class="session" onClick={() => goTab("train")}>
          <span class="session-icon ember"><Icon name="plus" /></span>
          <span class="session-main"><b>Nothing on the plan</b><small>Pick what you're training on the Train tab.</small></span>
          <span class="session-end"><Icon name="right" size={16} /></span>
        </button>
      )}
    </Card>
  );
}

/* 4 segments around a ring, one per habit; filled when done */
function StackRing({ done }: { done: boolean[] }) {
  const r = 22, c = 2 * Math.PI * r, seg = c / 4, gap = 5;
  const n = done.filter(Boolean).length;
  return (
    <div class="stack-ring" role="img" aria-label={n + " of 4 done"}>
      <svg viewBox="0 0 56 56" aria-hidden="true">
        {done.map((on, i) => (
          <circle key={i} cx="28" cy="28" r={r} class={on ? "seg on" : "seg"} stroke-dasharray={`${seg - gap} ${c - seg + gap}`} stroke-dashoffset={-(i * seg) + c / 4} />
        ))}
      </svg>
      <b class="mono">{n}/4</b>
    </div>
  );
}

export function DailyStack({ day }: { day: string }) {
  const store = useStore();
  const s = stackStatus(store.db, store.health, day);
  const steps = s.steps.value, goal = store.db.settings.stepTarget;
  return (
    <Card title="Daily stack" class="stack">
      <div class="stack-body">
        <StackRing done={[s.creatine, s.electrolytes, s.protein.done, s.steps.done]} />
        <div class="stack-items">
          {HABITS.map((h) => (
            <button key={h.key} class="habit" aria-pressed={s[h.key]} onClick={() => toggleHabit(store, day, h.key)}>
              <span class="habit-box" aria-hidden="true">{s[h.key] && <Icon name="check" size={14} stroke={3} />}</span>
              <span><b>{h.name}</b><small>{h.sub}</small></span>
            </button>
          ))}
          <div class="habit auto" data-done={s.protein.done || undefined}>
            <span class="habit-box" aria-hidden="true">{s.protein.done && <Icon name="check" size={14} stroke={3} />}</span>
            <span><b>Protein</b><small class="mono">{Math.round(s.protein.value)} / {s.protein.floor} g</small></span>
          </div>
          <div class="habit auto" data-done={s.steps.done || undefined}>
            <span class="habit-box" aria-hidden="true">{s.steps.done && <Icon name="check" size={14} stroke={3} />}</span>
            <span><b>Steps</b><small class="mono">{steps === null ? "no step data yet" : Math.round(steps).toLocaleString("en-US") + " / " + (goal ? goal.toLocaleString("en-US") : "8k–12k")}</small></span>
          </div>
        </div>
      </div>
    </Card>
  );
}

function HealthCard({ day }: { day: string }) {
  const store = useStore();
  const hd = store.health[day] || {}, m = hd.metrics || {}, burned = Math.round(hd.kcalToday || 0);
  const sync = lastSync(store.health);
  const tiles: [string, string][] = [];
  if (m.steps != null) tiles.push([Math.round(m.steps).toLocaleString("en-US"), "steps"]);
  if (m.move != null) tiles.push([String(Math.round(m.move)), "move cal"]);
  if (m.exerciseMin != null) tiles.push([String(Math.round(m.exerciseMin)), "exercise min"]);
  if (m.distanceMi != null) tiles.push([m.distanceMi.toFixed(2), "miles"]);
  if (burned) tiles.push([String(burned), "workout cal"]);
  if (!tiles.length && !sync) return null;
  return (
    <Card title="Apple Health">
      {tiles.length ? <div class="stats">{tiles.map(([v, l]) => <Stat key={l} v={v} l={l} />)}</div> : <p class="muted small">Nothing yet for this day.</p>}
      {sync && <p class={"small " + (sync.stale ? "warn" : "muted")}>{sync.text}{sync.stale ? " · check your sync app" : ""}</p>}
    </Card>
  );
}

export function Today() {
  const store = useStore();
  const day = useAtom(viewing), now = useAtom(today);
  const list = pillars(store, day);
  const pick = (key: Pillar["key"]) => {
    if (key === "move") return document.getElementById("health")?.scrollIntoView({ behavior: "smooth", block: "center" });
    goTab(key === "fuel" ? "fuel" : list[0].label === "Run" ? "run" : "train");
  };
  const kind = plannedKind(store.db, day);
  const [mapOpen, toggleMap] = useMapOpen("today", false);
  /* today's session leads, then the compact telemetry hero, so the next action and the pillars sit above the fold on a phone */
  return (
    <div class="view view-today">
      <div class="col">
        <WeekStrip />
        <Countdown day={now} />
        <Sessions day={day} />
        <PlanUpdates />
        <Card class="hud-card" brackets title="Orbital telemetry" right={<span class="muted small">{day === now ? "live" : niceDate(day)}</span>}>
          <OrbitHud pillars={list} onPick={pick} />
        </Card>
        <DailyStack day={day} />
        <Card title="Streaks" right={<button class="link" aria-label="Streak calendar" onClick={() => openSheet("streaks")}>calendar</button>}>
          <StreakStats days={trainingDays(store.db, store.strava, store.health, now)} />
        </Card>
        {!store.connected() && (
          <Card title="Cloud sync is off">
            <p class="muted small">Connect to sync across devices and turn on the coach, Strava and Apple Health.</p>
            <button class="btn full" onClick={() => openSheet("settings")}>Connect</button>
          </Card>
        )}
        {day === now && <CoachCardView />}
        {day === now && <ReadinessCard />}
      </div>
      <div class="col">
        <Card title={"Muscle map · " + (kind ? kindInfo(store.db, kind).name : planFor(store.db, day) ? "Run" : "Open")} brackets class="model-card"
          right={<MapToggle open={mapOpen} onToggle={toggleMap} controls="today-map" />}>
          <BodyModel highlight={dayHighlight(store, day)} day={day} collapsed={!mapOpen} id="today-map" />
        </Card>
        <WeightCard day={day} />
        <div id="health"><HealthCard day={day} /></div>
      </div>
    </div>
  );
}
