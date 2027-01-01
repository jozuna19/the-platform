import { useState } from "preact/hooks";
import { connectStrava, openSheet, today, toast, useStore, viewing } from "../data/app";
import { addDays, dowOf, gapDays, mondayOf, niceDate } from "../domain/dates";
import {
  actType, allPlan, curZones, fmtMin, fmtPace, goalLabel, goalMi, goalRace, distMi, hms, isRunAct, isTrainAct, manualPace, MARATHON_DAY, paceFor,
  planDone, planFor, planLabel, planPhase, planShort, planSpan, planWeek, predictSec, runFitness, runsOn, shoeMiles, shoesOf, defaultShoeId,
  editShoes, setDefaultShoe, stepTxt, upcomingRaces, watchTxt, weekMiles, ZONE_NAME, zoneTxt, RUN_TYPE, splitRun, type Zones,
} from "../domain/run";
import { kindInfo, plannedKind, ROLE_LABEL, splitDay } from "../domain/training";
import { BUILD_WEEKS, MARATHON_TITLE, marathonSnapshot, buildWeekText, HILL_WINDOW_DAYS, RACE_FT_PER_MI, RACE_GAIN_FT, RACE_MI } from "../domain/marathon";
import type { ManualRun, PlannedRun } from "../data/types";
import { useAtom } from "../ui/atom";
import { Icon } from "../ui/icons";
import { Bar, Card, Skeleton } from "../ui/kit";
import { WeekStrip } from "../ui/WeekStrip";
import { DebriefText } from "./debrief";
import { BodyInsights, Insights } from "./Insights";
import { CoachCardView, FeelCheckin, ReadinessCard } from "./shared";
import { PlanUpdates } from "./suggestions";

const short = { weekday: "short", month: "numeric", day: "numeric" } as const;

const ULTRA_TIPS = [
  ["Custom Workouts", "Workout app → Outdoor Run → ··· → Create Workout. Build the intervals from each run card here. The watch buzzes every split and tells you if you're too fast or too slow."],
  ["Pacer", "Race day: Outdoor Run → ··· → Pacer. Enter the distance and goal time and it holds you to even pace. Use it for the Atlanta Marathon."],
  ["Heart Rate Zones", "While running, turn the Digital Crown to the Zones view. Easy days should stay in Zone 2. If you're in Zone 4 on an easy day, slow down."],
  ["Vitals + Training Load", "Vitals shows overnight HRV, resting heart rate and sleep. Check it before workout days. Training Load (Fitness app) shows if this week is way above your normal."],
  ["Race Route", "For a loop you run a lot, Outdoor Run → Race Route races your last or best time on it. Good for a tune-up."],
  ["Action Button", "Settings → Action Button → Workout → Outdoor Run. One press to start, and a press mid-run marks a segment, like each interval."],
];

function Workout({ p, zones }: { p: PlannedRun; zones: Zones | null }) {
  const store = useStore();
  if (!store.db.runProfile) return null;
  const watch = watchTxt(p, zones, store.db.runProfile.goalSec);
  return (
    <>
      {!!p.steps?.length && <ol class="steps">{p.steps.map((s, i) => <li key={i}>{stepTxt(s, zones)}</li>)}</ol>}
      {watch && <details class="howto"><summary>Set it up on your Ultra</summary><p>{watch}</p></details>}
    </>
  );
}

function RaceStrip({ day }: { day: string }) {
  const store = useStore();
  const races = upcomingRaces(store.db, day);
  if (!races.length) return null;
  return (
    <div class="racestrip">
      {races.map((r, i) => {
        const left = gapDays(day, r.d);
        return (
          <div key={r.name} class="race" data-next={i === 0 || undefined} data-goal={r.goal || r.d === MARATHON_DAY || undefined}>
            <b>{r.name}</b>
            <span>{niceDate(r.d)} · <b class="mono">{left === 0 ? "today" : "in " + left + "d"}</b></span>
          </div>
        );
      })}
    </div>
  );
}

/* Publix Atlanta Marathon: the countdown from today, and the build so far from Strava and the Run log. */
export function MarathonCard() {
  const store = useStore();
  const now = useAtom(today);
  const snap = marathonSnapshot(store.strava, store.db.runs, now);
  const { countdown: cd, window: win, hills, longest } = snap;
  const fmt = (mi: number) => (Math.round(mi * 10) / 10).toFixed(1);
  /* the window the longest run comes from: the 10-week build, or before it starts the last 10 weeks */
  const span = win.started ? "build" : "last " + BUILD_WEEKS + " wk";
  return (
    <Card class="marathon" brackets accent="ember" title={MARATHON_TITLE}>
      <div class="mara-count">
        <p class="bignum mono">{cd.state === "after" ? "✓" : cd.days}</p>
        <div>
          <b>{cd.state === "before" ? (cd.days === 1 ? "day to go" : "days to go") : cd.state === "race" ? "Race day. Go get it." : "Race done"}</b>
          <small class="muted">{niceDate(MARATHON_DAY, { weekday: "short", month: "short", day: "numeric" })} · {cd.state === "before"
            ? cd.span + (win.week ? " · build week " + win.week + " of " + BUILD_WEEKS : " · build starts " + niceDate(win.buildStart, { month: "short", day: "numeric" }))
            : cd.text}</small>
        </div>
      </div>
      {snap.empty ? (
        <p class="empty mara-empty">No runs yet. Sync Strava or add a run in the Run log and your build shows up here.</p>
      ) : (
        <>
          <div class="mara-stats">
            <div><span class="eyebrow">This week</span><b class="mono">{fmt(snap.weekMi)} mi</b><small class="muted">{snap.weekRuns} run{snap.weekRuns === 1 ? "" : "s"}</small></div>
            <div><span class="eyebrow">Longest</span><b class="mono">{longest ? fmt(longest.mi) + " mi" : "—"}</b><small class="muted">{longest ? niceDate(longest.d, { month: "short", day: "numeric" }) + " · " + span : span}</small></div>
            <div><span class="eyebrow">Hills</span><b class="mono">{hills ? Math.round(hills.ftPerMi) + " ft/mi" : "—"}</b><small class="muted">race {RACE_FT_PER_MI}</small></div>
          </div>
          <p class="small mara-hills">
            {hills
              ? <b data-tone={hills.atRaceGrade ? "ok" : "low"}>{hills.text}</b>
              : "No elevation on recent runs yet. Strava runs bring it in; hand-logged runs don't have it."}
            <span class="muted"> {hills ? "Last " + HILL_WINDOW_DAYS / 7 + " weeks, " + hills.runs + " run" + (hills.runs === 1 ? "" : "s") + " with elevation. " : ""}Course: ~{RACE_GAIN_FT.toLocaleString("en-US")} ft over {RACE_MI} mi ({RACE_FT_PER_MI} ft/mi).</span>
          </p>
        </>
      )}
    </Card>
  );
}

function PlanProgress({ day }: { day: string }) {
  const store = useStore();
  const span = planSpan(store.db), wk = planWeek(store.db, day), goal = goalRace(store.db, day);
  return (
    <div class="planprog">
      <div class="row between small">
        <span>{wk < 1 ? "Plan starts " + niceDate(span.start) : wk > span.weeks ? "Plan complete · split days below" : (buildWeekText(day) || "Week " + wk + " of " + span.weeks) + " · " + planPhase(store.db, wk)}</span>
        {goal && <span class="mono muted">{gapDays(day, goal.d)}d to {wk > span.weeks ? "race day" : goalLabel(distMi(goal.dist))}</span>}
      </div>
      <Bar p={(wk - 1) / span.weeks} tone="cyan" />
    </div>
  );
}

/* the run card for the selected day */
function TodayRun({ day }: { day: string }) {
  const store = useStore();
  const now = useAtom(today);
  const db = store.db, p = planFor(db, day), done = p ? planDone(store.strava, p) : null;
  const zones = curZones(db, store.strava, day);
  const kind = plannedKind(db, day), info = kind ? kindInfo(db, kind) : null;
  const extra = !p ? runsOn(store.strava, day) : [];
  const open = splitRun(db, day);
  const sub = open
    ? RUN_TYPE[open].pace
    : p
    ? paceFor(p, zones) + (p.note && p.type !== "race" ? " · " + p.note : "")
    : info && !info.rest ? info.name + " day on the Train tab. Miles another day." : "Nothing on the run plan. Recover, or lift.";
  return (
    <Card class="runcard" brackets title={(day === now ? "Today · " : "") + niceDate(day, { weekday: "long", month: "short", day: "numeric" })}
      right={p && <button class="link" onClick={() => openSheet("plan", { d: day })}>edit</button>}>
      <h1 class="kind-name">{p ? planLabel(p) : open ? RUN_TYPE[open].n + (open === "long" ? "" : " run") : day === now ? "No run today" : "No run"}</h1>
      <p class="muted small">{sub}</p>
      {p && <Workout p={p} zones={zones} />}
      {done ? (
        <div class="runstat done"><Icon name="check" size={18} stroke={3} /><div><b>Done</b> · <span class="mono">{done.mi.toFixed(2)} mi @ {fmtPace(done.runs[0].paceSec)}{done.runs[0].hr ? " · HR " + done.runs[0].hr : ""}</span><small>from Strava · {done.runs[0].name}</small></div></div>
      ) : p ? (
        <div class="runstat"><i /><div><b>Planned</b> · <span class="mono">{p.mi} mi</span><small>{store.strava.connected === false ? "connect Strava to auto-check" : "checks itself off when Strava sees it"}</small></div></div>
      ) : extra.length ? (
        <div class="runstat done"><Icon name="check" size={18} stroke={3} /><div><b>Bonus run</b> · <span class="mono">{extra[0].mi.toFixed(2)} mi @ {fmtPace(extra[0].paceSec)}</span><small>not on the plan · counted anyway</small></div></div>
      ) : null}
      {day === now && <CoachCardView />}
      <FeelCheckin day={day} />
    </Card>
  );
}

function WeekPlan({ day }: { day: string }) {
  const store = useStore();
  const [picked, setPicked] = useState<string | null>(null);
  const db = store.db, sel = picked || day, zones = curZones(db, store.strava, day);
  const monday = mondayOf(day);
  const days = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const p = planFor(db, sel), runs = runsOn(store.strava, sel), open = splitRun(db, sel);
  const kind = plannedKind(db, sel), info = kind ? kindInfo(db, kind) : null;
  return (
    <Card title="This week">
      <div class="week-days">
        {days.map((k) => {
          const q = planFor(db, k), done = q ? !!planDone(store.strava, q) : false;
          const k2 = plannedKind(db, k), lift = k2 ? kindInfo(db, k2) : null;
          const open = splitRun(db, k);
          const label = q ? planShort(q) : open ? ROLE_LABEL[splitDay(db, dowOf(k)).role] : lift && !lift.rest ? lift.short : "–";
          return (
            <button key={k} class="day" data-tone={q || open ? "run" : "rest"} data-done={done || undefined} aria-current={k === day ? "date" : undefined} aria-pressed={k === sel} onClick={() => setPicked(k)}>
              <span class="day-l">{"SMTWTFS"[dowOf(k)]}</span><span class="day-n mono">{+k.slice(8)}</span><span class="day-k">{label}</span><span class="day-mark" />
            </button>
          );
        })}
      </div>
      <div class="rundetail-inline">
        {p ? (
          <>
            <p><b>{planLabel(p)}</b> · <span class="mono">{paceFor(p, zones)}</span></p>
            {p.note && p.type !== "race" && <p class="muted small">{p.note}</p>}
            {sel !== day && <Workout p={p} zones={zones} />}
          </>
        ) : (
          <p><b>{open ? RUN_TYPE[open].n + " run" : info && !info.rest ? info.name + " day" : "No run"}</b> · <span class="muted">{open ? RUN_TYPE[open].pace : info ? info.focus : "Recovery counts."}</span></p>
        )}
        {runs.length > 0 && <div class="chips">{runs.map((a) => <button key={a.id} class="chip" onClick={() => openSheet("run", { id: a.id })}>{a.mi.toFixed(1)} mi @ {fmtPace(a.paceSec)}</button>)}</div>}
      </div>
    </Card>
  );
}

function Fitness({ day }: { day: string }) {
  const store = useStore();
  const db = store.db, f = runFitness(db, store.strava);
  if (!f || !db.runProfile) return null;
  const goal = goalRace(db, day), mi = goalMi(db, day);
  const now = predictSec(f.vdot, mi * 1609.34), target = db.runProfile.goalSec;
  const gap = target ? Math.round((now - target) / 60) : null;
  const zones = curZones(db, store.strava, day);
  return (
    <Card title={goalLabel(mi) + " prediction"} brackets>
      <div class="row between">
        <p class="bignum mono">{hms(now)}</p>
        {target && <p class="bignum mono muted">{hms(target)}<small> goal</small></p>}
      </div>
      <p class="muted small">{gap == null ? "Going for your absolute best." : gap <= 0 ? "On track for your goal." : gap + " min to find before " + (goal?.name || "race day") + "."} Based on {f.label}{f.fromRace ? " (race)" : ""}.</p>
      <div class="paces">{["E", "T", "I", target ? "G" : "HM"].map((c) => <div key={c}><span class="eyebrow">{ZONE_NAME[c]}</span><b class="mono">{zoneTxt(c, zones)}</b></div>)}</div>
      <button class="btn ghost full" onClick={() => openSheet("onboarding")}>Rebuild my plan</button>
    </Card>
  );
}

function WeeklyMiles({ day }: { day: string }) {
  const store = useStore();
  const weeks = weekMiles(store.strava, day, 8);
  const max = Math.max(1, ...weeks.map((w) => w.mi));
  const now = weeks[weeks.length - 1], last = weeks[weeks.length - 2];
  return (
    <Card title="Weekly miles">
      <div class="wkbars">
        {weeks.map((w, i) => (
          <div key={w.start} data-current={i === weeks.length - 1 || undefined}>
            <span class="wkfill"><i style={{ transform: `scaleY(${w.mi / max})` }} /></span>
            <small class="mono">{+w.start.slice(5, 7)}/{+w.start.slice(8)}</small>
          </div>
        ))}
      </div>
      <p class="row between small"><span><b class="mono">{now.mi}</b> mi this week · {now.runs} run{now.runs === 1 ? "" : "s"}</span><span class="muted">last week <span class="mono">{last.mi}</span></span></p>
    </Card>
  );
}

function RecentRuns({ day }: { day: string }) {
  const store = useStore();
  const { acts, connected } = store.strava;
  const recent = acts.filter(isRunAct).slice(0, 8);
  const monday = mondayOf(day), other: Record<string, number> = {};
  acts.forEach((a) => { if (a.date >= monday && !/run/.test(actType(a)) && isTrainAct(a)) other[a.type] = (other[a.type] || 0) + 1; });
  const also = Object.entries(other).map(([t, n]) => n + " " + t.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()).join(" · ");
  return (
    <Card title="Recent runs · Strava">
      {recent.length ? (
        <div class="runlist">
          {recent.map((a) => (
            <button key={a.id} onClick={() => openSheet("run", { id: a.id })}>
              <span><b class="mono">{a.mi.toFixed(2)} mi</b><small>{a.name} · {niceDate(a.date)}</small></span>
              <span class="end"><b class="mono">{fmtPace(a.paceSec)}</b><small class="mono">{fmtMin(a.min)}{a.hr ? " · HR " + a.hr : ""}</small></span>
              <Icon name="right" size={15} />
            </button>
          ))}
        </div>
      ) : connected === null && store.connected() ? <><Skeleton h={44} /><Skeleton h={44} /></>
        : <p class="empty">{connected ? "No runs yet." : "Connect Strava to pull your runs."}</p>}
      {also && <p class="muted small">Also this week: {also}</p>}
    </Card>
  );
}

function RunLog() {
  const store = useStore();
  const manual = store.db.runs;
  const auto = store.strava.connected
    ? store.strava.acts.filter(isRunAct).map((a) => ({ d: a.date, mi: a.mi, min: a.min, pace: fmtPace(a.paceSec), src: "Strava" }))
    : Object.entries(store.health).flatMap(([d, h]) => (h.workouts || [])
      .filter((w) => w.mi != null && /run|jog/i.test(w.type || ""))
      .map((w) => ({ d, mi: w.mi!, min: w.min || 0, pace: w.min && w.mi ? manualPace(w.mi, "0:" + Math.round(w.min * 60)) : "—", src: "Apple Health" })));
  const rows = [
    ...manual.map((x) => ({ d: x.d, mi: x.mi, time: x.t, pace: manualPace(x.mi, x.t), src: "", record: x as ManualRun | null })),
    /* an automatic run that repeats a manual one (same day, within 0.3 mi) is the same run */
    ...auto.filter((a) => !manual.some((m) => m.d === a.d && Math.abs(m.mi - a.mi) < 0.3))
      .map((a) => ({ d: a.d, mi: a.mi, time: fmtMin(a.min), pace: a.pace, src: a.src, record: null })),
  ].sort((a, b) => (a.d < b.d ? 1 : a.d > b.d ? -1 : 0)).slice(0, 8);
  return (
    <Card title="Run log" right={<button class="link" onClick={() => openSheet("runlog")}>add</button>}>
      {rows.length ? (
        <table>
          <thead><tr><th>Dist</th><th>Time</th><th>Pace</th><th>Date</th><th /></tr></thead>
          <tbody>
            {rows.map((x, i) => (
              <tr key={x.d + x.mi + i}>
                <td class="mono">{x.mi.toFixed(1)} mi</td><td class="mono">{x.time}</td><td class="mono">{x.pace}</td><td class="mono">{x.d.slice(5)}</td>
                <td>{x.record
                  ? <button class="iconbtn sm" aria-label="Delete run" onClick={() => { store.remove("runs", (db) => db.runs, x.record!); toast("Removed"); }}><Icon name="x" size={14} /></button>
                  : <span class="tag" title={x.src}>{x.src === "Strava" ? "S" : "AH"}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p class="empty">No runs logged yet.</p>}
    </Card>
  );
}

function Shoes() {
  const store = useStore();
  const db = store.db, miles = shoeMiles(db, store.strava);
  return (
    <Card title="Shoes" right={<button class="link" onClick={() => openSheet("shoe", {})}>add pair</button>}>
      {shoesOf(db).filter((s) => !s.retired).map((s) => {
        const mi = miles[s.id] || 0, p = Math.min(1, mi / (s.limit || 450)), isDefault = defaultShoeId(db) === s.id;
        return (
          <div key={s.id} class="shoe">
            <div class="row between"><b>{s.name} {isDefault && <span class="pill">default</span>}</b><span class="mono small">{Math.round(mi)} / {s.limit} mi</span></div>
            <Bar p={p} tone={p >= 0.8 ? "ember" : "cyan"} />
            {p >= 0.8 && <p class="warn small">Getting worn. Start breaking in a new pair.</p>}
            <div class="row gap small">
              {!isDefault && <button class="link" onClick={() => { editShoes(store, (_, d) => setDefaultShoe(d, s.id)); toast(s.name + " is the default for new runs"); }}>make default</button>}
              <button class="link" onClick={() => openSheet("shoe", { id: s.id })}>edit</button>
            </div>
          </div>
        );
      })}
      <p class="muted small">New runs count toward your default pair; past runs keep the pair they were run in. Change a run's shoe from its detail view.</p>
    </Card>
  );
}

function FullPlan({ day }: { day: string }) {
  const store = useStore();
  const db = store.db, strava = store.strava;
  const span = planSpan(db), wk = planWeek(db, day);
  const [open, setOpen] = useState(wk < 1);
  const plan = allPlan(db), planned = new Set(plan.map((q) => q.d));
  const bonus = strava.acts.filter((r) => isRunAct(r) && !planned.has(r.date) && r.date >= span.start && planWeek(db, r.date) <= span.weeks);
  const rows = [...plan.map((q) => ({ d: q.d, q, r: null })), ...bonus.map((r) => ({ d: r.date, q: null, r }))].sort((a, b) => (a.d < b.d ? -1 : 1));
  const weeks = new Map<number, typeof rows>();
  rows.forEach((row) => { const w = planWeek(db, row.d); weeks.set(w, [...(weeks.get(w) || []), row]); });
  const done = plan.filter((q) => planDone(strava, q)).length;
  return (
    <Card title={"Full plan · " + span.weeks + " weeks"} right={<button class="link" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "hide" : "show"}</button>}>
      <p class="small muted"><span class="mono">{done} / {plan.length}</span> done{bonus.length ? " · +" + bonus.length + " bonus" : ""}</p>
      {open && [...weeks].sort((a, b) => a[0] - b[0]).map(([w, list]) => (
        <div key={w} class="planweek" data-current={w === wk || undefined}>
          <p class="eyebrow">{buildWeekText(addDays(span.start, (w - 1) * 7)) || "Week " + w} · {planPhase(db, w)}</p>
          {list.map(({ d, q, r }) => {
            if (r) return (
              <button key={"b" + r.id} data-done onClick={() => openSheet("run", { id: r.id })}>
                <i>+</i><span class="mono">{niceDate(d, short)}</span><span class="what">Bonus · {r.name}</span><span class="mono">{r.mi.toFixed(1)} mi</span>
              </button>
            );
            const hit = planDone(strava, q!);
            return (
              <button key={d} data-done={!!hit || undefined} data-today={d === day || undefined} onClick={() => openSheet("plan", { d })}>
                <i>{hit ? <Icon name="check" size={12} stroke={3} /> : ""}</i><span class="mono">{niceDate(d, short)}</span>
                <span class="what">{planLabel(q!)}{q!.edited && <em>edited</em>}</span>
                <span class="mono muted">{hit ? hit.mi.toFixed(1) + " mi" : ""}</span>
              </button>
            );
          })}
        </div>
      ))}
      <button class="btn ghost full" onClick={() => openSheet("plan", {})}><Icon name="plus" size={16} />Add a run</button>
      <p class="muted small">Tap any run to change it, or tell Rocky ("move Thursday to Friday").</p>
    </Card>
  );
}

export function Run() {
  const store = useStore();
  const day = useAtom(viewing); // follows the day picked on any tab, like Train and Fuel
  const last = store.strava.acts.filter(isRunAct)[0];
  const onboarded = !!store.db.runProfile;
  return (
    <div class="view view-run">
      <div class="col">
        <WeekStrip />
        <RaceStrip day={day} />
        <PlanProgress day={day} />
        <PlanUpdates areas={["run", "week"]} />
        <MarathonCard />
        <ReadinessCard />
        {!onboarded && (
          <Card title="Build your real plan" brackets accent="cyan">
            <p class="muted small">Six quick questions. You get a plan built around your races, exact paces from your actual fitness, workouts you can load on your Ultra, and paces that update after every race.</p>
            <button class="btn full" onClick={() => openSheet("onboarding")}>Build my plan</button>
          </Card>
        )}
        <TodayRun day={day} />
        <WeekPlan key={day} day={day} />
        {store.strava.connected && last && (
          <Card title={"Rocky on your last run · " + last.mi.toFixed(1) + " mi " + niceDate(last.date, { weekday: "short" })}>
            <DebriefText id={last.id} />
          </Card>
        )}
        <Fitness day={day} />
        {store.strava.connected && <Insights />}
        <BodyInsights />
      </div>
      <div class="col">
        {store.connected() && store.strava.connected === false && (
          <Card title="Connect Strava" accent="ember">
            <p class="muted small">Your watch already logs every run to Strava. Connect once and the plan checks itself off, the coach sees your real paces, and nothing gets typed twice.</p>
            <button class="btn full strava" onClick={() => void connectStrava()}>Connect Strava</button>
          </Card>
        )}
        <WeeklyMiles day={day} />
        <RecentRuns day={day} />
        <RunLog />
        <Shoes />
        <FullPlan day={day} />
        <Card title="Get more out of your Ultra 3">
          <details class="howto"><summary>Six tips</summary>{ULTRA_TIPS.map(([t, body]) => <p key={t}><b>{t}</b><br />{body}</p>)}</details>
        </Card>
      </div>
    </div>
  );
}
