import { useState } from "preact/hooks";
import { coachCardState, refreshCoachCard, toast, today, useStore } from "../data/app";
import { FEEL_TAGS, feelFor, logWeight, MOODS, setFeel } from "../domain/coach";
import { GOAL_RANGE, GOAL_WEIGHT, RUNGS, START_WEIGHT, weighIns } from "../domain/body";
import { niceDate } from "../domain/dates";
import { HARD, planFor, readiness, swapToEasy, undoSwap } from "../domain/run";
import { useAtom } from "../ui/atom";
import { Bar, Card, Skeleton } from "../ui/kit";

export function CoachCardView() {
  const store = useStore();
  const state = useAtom(coachCardState), k = useAtom(today);
  const c = store.db.coachToday[k];
  if (!store.connected()) return null;
  const tag: Record<string, string> = { go: "Go", easy: "Take it easy", rest: "Rest", swap: "Change of plan", race: "Race day", done: "Logged" };
  return (
    <Card title="Rocky · today" right={<button class="link" onClick={() => void refreshCoachCard(true)}>refresh</button>}>
      {state === "loading" ? (
        <><Skeleton h={18} w="70%" /><Skeleton h={13} w="95%" /></>
      ) : c ? (
        <div class="coach-card" data-call={c.call}>
          <span class="pill" data-call={c.call}>{tag[c.call] || "Go"}</span>
          <p class="coach-head">{c.headline}</p>
          {c.why && <p class="muted">{c.why}</p>}
        </div>
      ) : (
        <p class="muted">{state === "error" ? "The coach is unavailable right now." : "Your card shows up once Strava and cloud sync have loaded."}</p>
      )}
    </Card>
  );
}

export function ReadinessCard() {
  const store = useStore();
  const k = useAtom(today);
  const r = readiness(store.health, store.strava, k), p = planFor(store.db, k), applied = store.db.readyApplied?.[k];
  if (!r.have && r.level === "none") {
    if (!store.connected()) return null;
    return (
      <Card title="Recovery check">
        <p class="muted small">Turn this on in Health Auto Export: add <b>Heart Rate Variability, Resting Heart Rate, Sleep Analysis</b> and <b>VO2 Max</b> to the automation that sends your workouts. After one night this card says whether to go hard, and swaps a hard day to easy when recovery is red.</p>
      </Card>
    );
  }
  const title = r.level === "green" ? "Good to go" : r.level === "yellow" ? "Go, but ease up" : r.level === "red" ? "Back off today" : "Recovery";
  return (
    <Card title="Recovery" class="ready" right={<b class="mono score" data-level={r.level}>{r.score ?? "–"}</b>}>
      <p class="card-lead" data-level={r.level}>{title}</p>
      <ul class="bullets">{r.reasons.map((x) => <li key={x}>{x}</li>)}</ul>
      {applied && !applied.undone ? (
        <p class="muted small">Swapped today's {applied.from?.type} {applied.from?.mi} mi to easy. <button class="link" onClick={() => { undoSwap(store, k); toast("Back to the original plan"); }}>undo</button></p>
      ) : p && HARD[p.type] && r.level === "yellow" ? (
        <button class="btn ghost full" onClick={() => { swapToEasy(store, k, "swapped: recovery"); toast("Today is easy now"); }}>Make today easy instead ({Math.min(p.mi, 3)} mi)</button>
      ) : null}
    </Card>
  );
}

/* the check-in for `day` (the selected day; today when not given) */
export function FeelCheckin({ day }: { day?: string }) {
  const store = useStore();
  const now = useAtom(today);
  const k = day || now;
  const f = feelFor(store.db, k);
  const save = (mood: string | null, tags: string[] | null) => {
    setFeel(store, k, mood, tags);
    if (k === now) void refreshCoachCard(true); // the coach card is about today only
  };
  return (
    <div class="feel">
      <span class="eyebrow">{k === now ? "How do you feel today?" : "How did you feel on " + niceDate(k) + "?"}</span>
      <div class="segmented wrap">
        {MOODS.map(([id, label]) => <button key={id} aria-pressed={f?.mood === id} onClick={() => save(id, null)}>{label}</button>)}
      </div>
      <div class="chips">
        {FEEL_TAGS.map((t) => {
          const on = !!f?.tags?.includes(t);
          return <button key={t} class="chip" aria-pressed={on} onClick={() => save(null, on ? f!.tags.filter((x) => x !== t) : [...(f?.tags || []), t])}>{t}</button>;
        })}
      </div>
    </div>
  );
}

function WeightChart({ points }: { points: number[] }) {
  if (points.length < 2) return null;
  const W = 320, H = 96, padX = 6, padY = 10;
  const trend = points.map((_, i) => { const seg = points.slice(Math.max(0, i - 6), i + 1); return seg.reduce((a, x) => a + x, 0) / seg.length; });
  const values = [...points, ...trend];
  const showGoal = Math.min(...values) <= GOAL_WEIGHT + 8;
  if (showGoal) values.push(GOAL_WEIGHT);
  let lo = Math.min(...values), hi = Math.max(...values);
  if (hi - lo < 2) { hi += 1; lo -= 1; }
  const x = (i: number) => padX + (W - 2 * padX) * (i / (points.length - 1));
  const y = (v: number) => padY + (H - 2 * padY) * (1 - (v - lo) / (hi - lo));
  return (
    <svg class="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height: "96px" }} aria-label="Weight trend">
      {showGoal && <line x1={padX} x2={W - padX} y1={y(GOAL_WEIGHT)} y2={y(GOAL_WEIGHT)} class="goal" />}
      {points.map((v, i) => <circle key={i} cx={x(i)} cy={y(v)} r="2" class="dot" />)}
      <path d={trend.map((v, i) => (i ? "L" : "M") + x(i).toFixed(1) + "," + y(v).toFixed(1)).join(" ")} class="trend" />
    </svg>
  );
}

export function WeightCard({ day }: { day: string }) {
  const store = useStore();
  const [draft, setDraft] = useState("");
  const w = weighIns(store.db, store.health);
  const current = w.length ? w[w.length - 1].v : null;
  const last7 = w.slice(-7), avg = last7.length ? last7.reduce((a, x) => a + x.v, 0) / last7.length : null;
  const ref = avg ?? current;
  return (
    <Card title="Bodyweight" class="weight" right={current !== null && <span class="mono muted">{current - START_WEIGHT > 0 ? "+" : ""}{(current - START_WEIGHT).toFixed(1)} lb</span>}>
      <p class="bignum mono">{current !== null ? current.toFixed(1) : "—"}<small> lb</small></p>
      <p class="muted small">{avg !== null ? "7-day avg " + avg.toFixed(1) + " lb" + (w.length >= 7 ? "" : " (" + w.length + "/7 logged)") : "Log daily. The trend is the number that matters."}{avg !== null ? " · goal " + GOAL_RANGE : " Goal " + GOAL_RANGE + " lb."}</p>
      <WeightChart points={w.slice(-30).map((x) => x.v)} />
      <div class="ladder">
        {RUNGS.map((r) => <div key={r} data-hit={ref !== null && ref <= r ? true : undefined}><i /><span class="mono">{r}</span></div>)}
      </div>
      <form class="row gap" onSubmit={(e) => {
        e.preventDefault();
        const v = parseFloat(draft);
        if (isNaN(v)) return;
        logWeight(store, day, v);
        setDraft("");
        toast("Weight logged");
      }}>
        <input type="number" step="0.1" min="120" max="400" inputMode="decimal" placeholder="Log weight (lb)" aria-label="Weight" value={draft} onInput={(e) => setDraft((e.target as HTMLInputElement).value)} />
        <button class="btn" type="submit">Save</button>
      </form>
    </Card>
  );
}

export function Progress({ label, value, target, unit, tone }: { label: string; value: number; target: number; unit: string; tone?: string }) {
  return (
    <div class="progress">
      <div class="row between"><span class="eyebrow">{label}</span><span class="mono small">{Math.round(value)}<span class="muted"> / {target} {unit}</span></span></div>
      <Bar p={target ? value / target : 0} tone={target && value > target * 1.05 && tone !== "emerald" ? "over" : tone} />
    </div>
  );
}
