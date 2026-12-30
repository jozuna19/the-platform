/* Rocky's read on the numbers, plus efficiency, hill-adjusted pace and race-based predictions. */
import { useEffect } from "preact/hooks";
import { store, today, useStore } from "../data/app";
import { GOAL_HI, GOAL_RANGE, rollingAvg, weighIns } from "../domain/body";
import { addDays, niceDate } from "../domain/dates";
import { fmtPace, hms, isRunAct, predictSec, readiness, shoeMiles, shoesOf, upcomingRaces, vdotFrom } from "../domain/run";
import type { Activity } from "../data/types";
import { atom, useAtom } from "../ui/atom";
import { Card, Skeleton } from "../ui/kit";
import { WeightChart } from "../ui/WeightChart";

interface Read { day: string; headline: string; cards?: { title: string; stat: string; meaning: string }[]; focus?: string }
const read = atom<Read | null>(null);
let busy = false;

async function loadInsights(force = false) {
  const k = today.get();
  if (busy || !store.connected() || !store.strava.fetchedAt || (!force && read.get()?.day === k)) return;
  busy = true;
  if (force) read.set(null);
  const db = store.db, r = readiness(store.health, store.strava, k), miles = shoeMiles(db, store.strava);
  const j = await store.api<Read>("/ai/insights", {
    force,
    app: {
      readiness: { score: r.score, level: r.level, reasons: r.reasons },
      shoes: shoesOf(db).filter((s) => !s.retired).map((s) => s.name + ": " + Math.round(miles[s.id] || 0) + "/" + s.limit + " mi"),
      nextRaces: upcomingRaces(db, k).slice(0, 3).map((x) => x.name + " " + x.d),
      goal: db.runProfile?.goalSec ? hms(db.runProfile.goalSec) : "best",
    },
  });
  busy = false;
  read.set(j?.headline ? { ...j, day: k } : { day: k, headline: "Couldn't load Rocky's read right now. Tap refresh.", cards: [], focus: "" });
}

const efficiency = (a: Activity) => (a.hr && a.paceSec ? ((1609.34 / a.paceSec) * 60) / a.hr : null);
/* about 18 s/mi per 100 ft/mi of climbing */
const flatEquivalent = (a: Activity) => a.paceSec - 0.18 * (a.mi ? a.elevFt / a.mi : 0);
const average = (a: (number | null)[]) => { const v = a.filter((x): x is number => !!x); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };

function Spark({ values, color, invert }: { values: (number | null)[]; color: string; invert?: boolean }) {
  const W = 320, H = 90, p = 6;
  const known = values.filter((x): x is number => x != null);
  if (known.length < 3) return <p class="empty">Not enough runs yet.</p>;
  const lo = Math.min(...known);
  let hi = Math.max(...known);
  if (hi - lo < 1e-6) hi = lo + 1;
  const X = (i: number) => p + ((W - 2 * p) * i) / (values.length - 1);
  const Y = (x: number) => { let q = (x - lo) / (hi - lo); if (invert) q = 1 - q; return H - p - (H - 2 * p) * q; };
  const rolling = values.map((_, i) => average(values.slice(Math.max(0, i - 4), i + 1)));
  const path = rolling.map((x, i) => (x == null ? "" : `${X(i).toFixed(1)},${Y(x).toFixed(1)}`)).filter(Boolean).join(" L");
  return (
    <svg class="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height: "90px" }}>
      {values.map((x, i) => (x == null ? null : <circle key={i} cx={X(i)} cy={Y(x)} r="2.4" fill={color} opacity="0.45" />))}
      <path d={"M" + path} fill="none" stroke={color} stroke-width="2.2" stroke-linecap="round" />
    </svg>
  );
}

export function Insights() {
  const s = useStore();
  const k = useAtom(today), r = useAtom(read);
  useEffect(() => void loadInsights(), [s.strava.fetchedAt > 0, k]);
  // local calendar day, 180 days back: toISOString() is UTC and moved the cutoff a day ahead after 7 PM ET
  const cutoff = addDays(k, -180);
  const all = s.strava.acts.filter(isRunAct).slice().sort((a, b) => (a.date < b.date ? -1 : 1));
  const runs = all.filter((a) => a.date >= cutoff);
  const eff = runs.map(efficiency), flat = runs.map(flatEquivalent);
  const early = average(eff.slice(0, 5)), late = average(eff.slice(-5));
  const change = early && late ? Math.round((late / early - 1) * 100) : null;
  const climb = runs.length ? Math.round(runs.reduce((a, x) => a + x.elevFt, 0) / runs.reduce((a, x) => a + x.mi, 0)) : 0;
  const races = all.filter((a) => a.workoutType === 1 && a.mi >= 2.9);
  return (
    <Card title="Your numbers · Rocky's read" right={<button class="link" onClick={() => void loadInsights(true)}>refresh</button>}>
      {r ? (
        <>
          <p class="card-lead">{r.headline}</p>
          <div class="insights">
            {(r.cards || []).map((c) => <div key={c.title}><span class="eyebrow">{c.title}</span><b class="mono">{c.stat}</b><p>{c.meaning}</p></div>)}
          </div>
          {r.focus && <p class="focus">{r.focus}</p>}
        </>
      ) : <><Skeleton h={16} w="70%" /><Skeleton h={70} /></>}
      <div class="chart-block">
        <p class="eyebrow">Fitness (distance per heartbeat) {change != null && <b class={change >= 0 ? "up" : "down"}>{change >= 0 ? "+" : ""}{change}%</b>}</p>
        <Spark values={eff} color="var(--emerald)" />
        <p class="small muted">Each dot is a run, the line is your 5-run average. Going up means more speed for the same effort.</p>
      </div>
      <div class="chart-block">
        <p class="eyebrow">Hills · {climb} ft of climb per mile</p>
        <Spark values={flat} color="var(--cyan)" invert />
        <p class="small muted">Your recent pace {fmtPace(average(runs.slice(-5).map((a) => a.paceSec)))}/mi is about <b>{fmtPace(average(flat.slice(-5)))}/mi on flat ground</b>.</p>
      </div>
      {races.length > 0 && (
        <div class="chart-block">
          <p class="eyebrow">Race-based marathon prediction</p>
          <ul class="kv">
            {races.map((a) => <li key={a.id}><span>{a.name.slice(0, 22)} · {niceDate(a.date, { month: "short", day: "numeric" })}</span><b class="mono">{hms(predictSec(vdotFrom(a.mi * 1609.34, a.min * 60), 42195))}</b></li>)}
          </ul>
          <p class="small muted">For the Atlanta Marathon on March 7. Predictions assume you build the long-run miles.</p>
        </div>
      )}
    </Card>
  );
}

/* The cut, in numbers: the date-scaled weight trend toward the goal band. Shown with or without Strava. */
export function BodyInsights() {
  const s = useStore();
  const w = weighIns(s.db, s.health);
  const trend = w.length ? rollingAvg(w) : [];
  const avg = trend.length ? trend[trend.length - 1] : null;
  return (
    <Card title="Cut tracking · weight trend">
      {w.length >= 2 ? <WeightChart points={w} toGo={avg !== null ? avg - GOAL_HI : null} /> : <p class="empty">Log a few weigh-ins to see the trend toward {GOAL_RANGE} lb.</p>}
    </Card>
  );
}
