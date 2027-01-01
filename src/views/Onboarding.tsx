/* Six questions, then the plan generator. */
import { useState } from "preact/hooks";
import { closeSheet, today, toast, useStore } from "../data/app";
import { niceDate } from "../domain/dates";
import {
  currentLoad, DIST_M, distMi, goalLabel, hms, paceZones, parseRaceTime, predictSec, raceTimeHint, rebuildRunPlan, resultDate, stravaDefaults, upcomingRaces, vdotFrom, ZONE_NAME, zoneTxt,
  type Load,
} from "../domain/run";
import { runRoles, splitDay, splitRunDays, splitRunSchedule } from "../domain/training";
import { Segmented, Sheet, Stepper } from "../ui/kit";

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const TOTAL = 6;
const LOAD_FROM: Record<Load["from"], string> = {
  strava: "Pulled from your last weeks on Strava. Adjust if it looks off.",
  plan: "From the last weeks of your plan. Adjust if it looks off.",
  profile: "From the last time you built your plan. Adjust if it looks off.",
  none: "Set these to what you run now.",
};

export function Onboarding() {
  const store = useStore();
  const day = today.get();
  const [seed] = useState(() => stravaDefaults(store.strava, day));
  const [load] = useState(() => currentLoad(store.db, store.strava, day)); // his mileage now, not when the plan was first built
  const [step, setStep] = useState(0);
  const [f, setF] = useState(() => {
    const p = store.db.runProfile;
    const goal = upcomingRaces(store.db, day).find((r) => r.name === p?.goalRace) || upcomingRaces(store.db, day).find((r) => r.goal) || upcomingRaces(store.db, day)[0];
    return {
      goalRace: goal?.name || "",
      goalMode: (p?.goalSec ? "time" : "best") as "best" | "time",
      goalTime: p?.goalSec ? hms(p.goalSec) : goal && distMi(goal.dist) >= 26 ? "4:30:00" : "2:15:00",
      refMode: (p?.ref?.manual ? "manual" : seed.best ? "strava" : "manual") as "strava" | "manual",
      refDist: p?.ref?.dist || "5K",
      refTime: p?.ref?.manual ? hms(p.ref.sec) : "30:00",
      // run days are the weekly split's, not a choice made here
      ...splitRunSchedule(store.db),
      weeklyMi: load.weeklyMi,
      longMi: load.longMi,
      push: !!p?.push,
    };
  });
  const patch = (next: Partial<typeof f>) => setF((cur) => ({ ...cur, ...next }));
  const races = upcomingRaces(store.db, day);
  const goal = races.find((r) => r.name === f.goalRace);
  const goalMi = goal ? distMi(goal.dist) : 26.2;

  const reference = () => {
    if (f.refMode === "strava" && seed.best) {
      const a = seed.best.a;
      return { m: a.mi * 1609.34, sec: a.min * 60, label: a.mi.toFixed(2) + " mi in " + hms(a.min * 60) + " (" + niceDate(a.date) + ")", date: a.date };
    }
    const sec = parseRaceTime(f.refTime, (DIST_M[f.refDist] || 5000) / 1609.34);
    return sec ? { m: DIST_M[f.refDist], sec, label: f.refDist + " in " + hms(sec), dist: f.refDist, manual: true, date: resultDate(store.db.runProfile, f.refDist, sec, day) } : null;
  };
  const ref = reference();
  const vdot = ref ? vdotFrom(ref.m, ref.sec) : null;
  // "4:30" for a marathon is 4 h 30 min, not 4 min 30 s
  const goalSec = f.goalMode === "time" ? parseRaceTime(f.goalTime, goalMi) : null;

  const next = () => {
    if (step === 0 && !f.goalRace) return toast("Pick a race");
    if (step === 1 && f.goalMode === "time" && !goalSec) return toast("Enter a goal time like " + raceTimeHint(goalMi));
    if (step === 2 && !ref) return toast("Enter a time like " + raceTimeHint((DIST_M[f.refDist] || 5000) / 1609.34));
    if (step === 3 && !f.days.length) return toast("Add a run day to your weekly split in Settings first");
    if (step < TOTAL - 1) return setStep(step + 1);
    // a number he left alone isn't one he set: the build then goes on from the week he is in
    const now = currentLoad(store.db, store.strava, day), given = { weeklyMi: f.weeklyMi !== now.weeklyMi, longMi: f.longMi !== now.longMi };
    store.db.runProfile = {
      goalRace: f.goalRace, goalSec, ref: ref!, ...splitRunSchedule(store.db), roles: runRoles(store.db),
      weeklyMi: f.weeklyMi, longMi: f.longMi, push: f.push, created: day,
    };
    const count = rebuildRunPlan(store, day, given);
    closeSheet();
    toast("Plan built · " + count + " runs");
  };

  const option = (on: boolean, onClick: () => void, title: string, sub: string) => (
    <button key={title} class="option" aria-pressed={on} onClick={onClick}><b>{title}</b><small>{sub}</small></button>
  );
  const zones = paceZones(vdot);
  if (zones && goalSec) zones.G = [goalSec / goalMi - 4, goalSec / goalMi + 4];

  return (
    <Sheet title="Build your plan" sub={"Step " + (step + 1) + " of " + TOTAL}>
      <div class="bar" data-tone="cyan"><span style={{ transform: `scaleX(${(step + 1) / TOTAL})` }} /></div>
      {step === 0 && (
        <>
          <h4>What are you training for?</h4>
          {races.map((r) => option(f.goalRace === r.name, () => {
            patch({ goalRace: r.name, goalTime: distMi(r.dist) >= 26 ? "4:30:00" : distMi(r.dist) >= 13 ? "2:15:00" : f.goalTime });
            setStep(1);
          }, r.name, niceDate(r.d) + " · " + (r.dist || "")))}
        </>
      )}
      {step === 1 && (
        <>
          <h4>What's the goal?</h4>
          {option(f.goalMode === "best", () => patch({ goalMode: "best" }), "My absolute best", "Paces come from your fitness. The plan pushes you.")}
          {option(f.goalMode === "time", () => patch({ goalMode: "time" }), "A target time", "Race-pace workouts are set to this time.")}
          {f.goalMode === "time" && (
            <>
              <input class="mono" inputMode="numeric" aria-label="Goal time" value={f.goalTime} placeholder={raceTimeHint(goalMi)} onInput={(e) => patch({ goalTime: (e.target as HTMLInputElement).value })} />
              <p class={"small " + (goalSec ? "muted" : "warn")} role="status">{goalSec ? "Goal " + hms(goalSec) + " · " + hms(goalSec / goalMi) + "/mi" : "Enter hours and minutes, like " + raceTimeHint(goalMi) + "."}</p>
            </>
          )}
        </>
      )}
      {step === 2 && (
        <>
          <h4>Where's your fitness right now?</h4>
          <p class="muted small">Every pace in the plan comes from this. Each race you run updates it.</p>
          {seed.best && option(f.refMode === "strava", () => patch({ refMode: "strava" }), "Use my best recent Strava run", seed.best.a.mi.toFixed(2) + " mi in " + hms(seed.best.a.min * 60) + " · " + niceDate(seed.best.a.date))}
          {option(f.refMode === "manual", () => patch({ refMode: "manual" }), "Enter a recent race or time trial", "Last 6 weeks, run hard")}
          {f.refMode === "manual" && (
            <div class="row gap">
              <select aria-label="Distance" value={f.refDist} onChange={(e) => patch({ refDist: (e.target as HTMLSelectElement).value })}>
                {Object.keys(DIST_M).map((d) => <option key={d}>{d}</option>)}
              </select>
              <input class="mono" aria-label="Time" placeholder={raceTimeHint((DIST_M[f.refDist] || 5000) / 1609.34)} value={f.refTime} onInput={(e) => patch({ refTime: (e.target as HTMLInputElement).value })} />
            </div>
          )}
          {vdot && <p class="focus small">Predicts 5K <b class="mono">{hms(predictSec(vdot, 5000))}</b> · Half <b class="mono">{hms(predictSec(vdot, 21097.5))}</b> · Marathon <b class="mono">{hms(predictSec(vdot, 42195))}</b></p>}
        </>
      )}
      {step === 3 && (
        <>
          <h4>Your run days</h4>
          <p class="muted small">Runs follow your weekly split, so a run never lands on a day without one. Change the split in Settings.</p>
          <div class="chips">{[1, 2, 3, 4, 5, 6, 0].map((d) => <span key={d} class="chip" aria-pressed={f.days.includes(d)}>{DOW[d]} · {splitDay(store.db, d).text.replace(/ run$/, "")}</span>)}</div>
          <div class="row gap wrap">
            {splitRunDays(store.db).map(({ dow, type }) => (
              <div key={dow} class="field"><span class="eyebrow">{DOW[dow]}</span><b>{type === "long" ? "Long run" : type === "tempo" ? "Workout (tempo)" : "Easy run"}</b></div>
            ))}
          </div>
        </>
      )}
      {step === 4 && (
        <>
          <h4>How much are you running now?</h4>
          <p class="muted small">{LOAD_FROM[load.from]}</p>
          <Stepper label="miles per week" unit="mi / week" value={f.weeklyMi} step={0.5} min={5} onChange={(v) => patch({ weeklyMi: Math.min(40, v) })} />
          <Stepper label="longest recent run" unit="longest mi" value={f.longMi} step={0.5} min={2} onChange={(v) => patch({ longMi: Math.min(26, v) })} />
          <Segmented label="How hard should it build?" value={f.push ? "push" : "steady"} options={[["steady", "Steady · +8% a week"], ["push", "Push · +12% a week"]]} onChange={(v) => patch({ push: v === "push" })} />
        </>
      )}
      {step === 5 && (
        <>
          <h4>Your paces</h4>
          <p class="muted small">From {ref?.label || "—"}. Race results update these automatically.</p>
          <div class="paces">{["E", "L", "T", "I", goalSec ? "G" : "HM"].map((c) => <div key={c}><span class="eyebrow">{ZONE_NAME[c]}</span><b class="mono">{zoneTxt(c, zones)}</b></div>)}</div>
          <p class="focus small">{goalLabel(goalMi)} prediction today <b class="mono">{vdot ? hms(predictSec(vdot, goalMi * 1609.34)) : "—"}</b>{goalSec ? <> · goal <b class="mono">{hms(goalSec)}</b></> : null}</p>
          <p class="muted small">{f.days.length} runs a week: {f.days.slice().sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7)).map((d) => DOW[d] + (d === f.longDay ? " (long)" : d === f.qualityDay ? " (workout)" : "")).join(", ")}.</p>
        </>
      )}
      <div class="row gap">
        {step > 0 && <button class="btn ghost" onClick={() => setStep(step - 1)}>Back</button>}
        <button class="btn grow2" onClick={next}>{step === TOTAL - 1 ? (store.db.runProfile ? "Rebuild my plan" : "Build my plan") : "Next"}</button>
      </div>
    </Sheet>
  );
}
