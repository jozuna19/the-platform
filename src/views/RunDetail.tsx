/* Everything Strava and Apple Health know about one run. */
import { useEffect, useState } from "preact/hooks";
import { openSheet, toast, useStore } from "../data/app";
import { niceDate } from "../domain/dates";
import { appleMatch, fmtPace, fmtSec, shoeOf, shoesOf, wallTime } from "../domain/run";
import { Card, LineChart, Sheet, Skeleton, Stat } from "../ui/kit";
import { DebriefText } from "./debrief";

const cache = new Map<number, any>();
const ZONE_COLORS = ["#38BDF8", "#34D399", "#FBBF24", "#FF5A2C", "#F43F5E"];
const ZONE_NAMES = ["Z1 easy", "Z2 aerobic", "Z3 tempo", "Z4 threshold", "Z5 max"];

export function downsample(arr: number[] | undefined, n: number) {
  if (!arr || arr.length <= n) return arr || [];
  const step = arr.length / n;
  return Array.from({ length: n }, (_, i) => {
    const part = arr.slice(Math.floor(i * step), Math.floor((i + 1) * step));
    return part.length ? part.reduce((a, x) => a + x, 0) / part.length : arr[Math.floor(i * step)];
  });
}

/* Health Auto Export sends a number, {qty, units}, or a list of samples */
function quantity(x: any) {
  const n = parseFloat(x?.qty != null ? x.qty : x);
  return isNaN(n) || Array.isArray(x) ? null : n;
}

function AppleLine({ workout }: { workout: any }) {
  const r = workout.raw || {}, hr = r.heartRate || {};
  const avg = quantity(hr.avg) || quantity(hr.average) || quantity(r.avgHeartRate) || quantity(r.heartRateAverage);
  const max = quantity(hr.max) || quantity(r.maxHeartRate) || quantity(r.heartRateMaximum);
  const steps = quantity(r.stepCount), up = quantity(r.elevationUp);
  const parts = [
    workout.kcal != null && workout.kcal + " kcal active", workout.min && workout.min + " min", workout.mi != null && workout.mi + " mi",
    avg && "HR " + Math.round(avg) + (max ? " / " + Math.round(max) : ""), steps && Math.round(steps) + " steps", up && "climb " + Math.round(up) + " " + (r.elevationUp.units || ""),
  ].filter(Boolean);
  return <p class="focus"><b>Apple Health</b> · <span class="mono">{parts.join(" · ")}</span></p>;
}

function Charts({ streams }: { streams: any }) {
  if (!(streams.distance?.length > 10)) return null;
  const N = 220, xs = downsample(streams.distance.map((m: number) => m / 1609.34), N);
  const block = (title: string, hint: string, ys: number[], color: string, fmt: (v: number) => string | number, invert?: boolean) => (
    <Card title={title} right={<span class="muted small">{hint}</span>}>
      <LineChart xs={xs} ys={ys} color={color} fmt={fmt} invert={invert} unitTicks />
    </Card>
  );
  return (
    <>
      {streams.velocity_smooth && block("Pace", "higher is faster", downsample(streams.velocity_smooth.map((v: number) => (v > 0.3 ? Math.min(1200, Math.max(240, 1609.34 / v)) : 1200)), N), "var(--ember)", fmtPace, true)}
      {streams.heartrate && block("Heart rate", "bpm", downsample(streams.heartrate, N), "#F43F5E", Math.round)}
      {streams.altitude && block("Elevation", "ft", downsample(streams.altitude.map((m: number) => m * 3.281), N), "var(--emerald)", Math.round)}
      {streams.cadence && block("Cadence", "steps/min", downsample(streams.cadence.map((c: number) => c * 2), N), "var(--cyan)", Math.round)}
    </>
  );
}

function Detail({ d }: { d: any }) {
  const store = useStore();
  const apple = appleMatch(store.health, d.date, d.start);
  const tiles: [any, string][] = [
    [d.distanceMi?.toFixed(2), "miles"], [fmtSec(d.movingSec), "moving"], [fmtPace(d.paceSec), "avg pace"],
    [d.avgHr && d.avgHr + (d.maxHr ? " / " + d.maxHr : ""), "avg / max HR"], [d.cadence, "steps/min"], [d.calories && Math.round(d.calories), "kcal (Strava)"],
    [d.elevGainFt != null && d.elevGainFt + " ft", "elev gain"], [d.elapsedSec > d.movingSec + 20 && fmtSec(d.elapsedSec - d.movingSec), "stopped"],
    [d.sufferScore, "relative effort"], [d.avgTempC != null && Math.round((d.avgTempC * 9) / 5 + 32) + "°", "temp"],
    [d.perceivedExertion != null && d.perceivedExertion + "/10", "RPE"], [d.prs, "PRs"],
  ];
  const zones: number[] | undefined = d.hrZones?.minutes;
  const total = zones?.reduce((a, b) => a + b, 0) || 1;
  const fastest = Math.min(...(d.splits || []).filter((s: any) => s.paceSec).map((s: any) => s.paceSec));
  const meta = [d.device, d.gear, d.city, d.elevHighFt != null && "elev " + d.elevLowFt + "–" + d.elevHighFt + " ft",
    d.start && "started " + new Date(wallTime(d.start)).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "UTC" })].filter(Boolean);
  const shoe = shoeOf(store.db, { id: d.id, date: d.date, start: d.start });
  const ask = `Break down my run "${d.name}" on ${d.date} (Strava id ${d.id}): splits, heart rate, what went well, what to fix, and how it fits my plan.`;
  return (
    <>
      <div class="stats three">{tiles.filter(([v]) => v).map(([v, l]) => <Stat key={l} v={v} l={l} />)}</div>
      {d.description && <p class="focus">{d.description}</p>}
      {apple && <AppleLine workout={apple} />}
      <Charts streams={d.streams || {}} />
      {zones && (
        <Card title="Heart rate zones" right={<span class="muted small mono">max {d.hrZones.maxHrUsed}</span>}>
          <div class="zonebar">{zones.map((m, i) => (m > 0 ? <span key={i} style={{ flex: m, background: ZONE_COLORS[i] }} /> : null))}</div>
          <ul class="kv">{zones.map((m, i) => <li key={i}><span><i class="swatch" style={{ background: ZONE_COLORS[i] }} />{ZONE_NAMES[i]}</span><b class="mono">{m.toFixed(1)}m · {Math.round((m / total) * 100)}%</b></li>)}</ul>
        </Card>
      )}
      {d.splits?.length > 0 && (
        <Card title="Mile splits">
          <table>
            <thead><tr><th>Mi</th><th>Pace</th><th>HR</th><th>Elev</th></tr></thead>
            <tbody>{d.splits.map((s: any) => <tr key={s.n}><td class="mono">{s.mi < 0.95 ? s.mi.toFixed(2) : s.n}</td><td class={"mono" + (s.paceSec === fastest ? " best" : "")}>{fmtPace(s.paceSec)}</td><td class="mono">{s.avgHr || "—"}</td><td class="mono">{s.elevFt > 0 ? "+" : ""}{s.elevFt}</td></tr>)}</tbody>
          </table>
        </Card>
      )}
      {d.bestEfforts?.length > 0 && (
        <Card title="Best efforts">
          <div class="chips">{d.bestEfforts.map((e: any) => <span key={e.name} class="chip static">{e.name} <b class="mono">{fmtSec(e.sec)}</b>{e.pr ? <span class="pr">PR{e.pr > 1 ? " #" + e.pr : ""}</span> : null}</span>)}</div>
        </Card>
      )}
      {d.laps?.length > 1 && (
        <Card title="Laps">
          <table>
            <thead><tr><th>Lap</th><th>Dist</th><th>Pace</th><th>HR</th></tr></thead>
            <tbody>{d.laps.map((l: any) => <tr key={l.n}><td class="mono">{l.n}</td><td class="mono">{l.mi.toFixed(2)}</td><td class="mono">{fmtPace(l.paceSec)}</td><td class="mono">{l.avgHr || "—"}</td></tr>)}</tbody>
          </table>
        </Card>
      )}
      {meta.length > 0 && <p class="muted small">{meta.join(" · ")}</p>}
      <Card title="Rocky's breakdown"><DebriefText id={d.id} /></Card>
      <label class="field">
        <span class="eyebrow">Shoes</span>
        <select value={shoe || ""} onChange={(e) => {
          const v = (e.target as HTMLSelectElement).value;
          store.update((db) => { (db.runShoe ||= {})[d.id] = v || "none"; });
          toast("Shoe saved");
        }}>
          <option value="">none</option>
          {shoesOf(store.db).map((s) => <option key={s.id} value={s.id}>{s.name}{s.retired ? " (retired)" : ""}</option>)}
        </select>
      </label>
      <button class="btn full" onClick={() => openSheet("coach", { send: ask })}>Ask Rocky to break this run down</button>
    </>
  );
}

export function RunDetail({ id }: { id: number }) {
  const store = useStore();
  const [data, setData] = useState<any>(cache.get(id) || null);
  const [error, setError] = useState("");
  const summary = store.strava.acts.find((a) => a.id === id);
  useEffect(() => {
    if (cache.has(id)) return;
    if (!store.connected()) return setError("Connect cloud sync first.");
    void store.api("/strava/activity/" + id, undefined, "GET").then((d) => {
      if (!d?.id) return setError("Couldn't load this run from Strava.");
      cache.set(id, d);
      setData(d);
    });
  }, [id]);
  return (
    <Sheet full title={summary?.name || data?.name || "Run"} sub={summary ? niceDate(summary.date, { weekday: "long", month: "short", day: "numeric" }) + " · " + summary.type : undefined}>
      {data ? <Detail d={data} /> : error ? <p class="empty">{error}</p> : <><Skeleton h={72} /><Skeleton h={120} /><Skeleton h={160} /></>}
    </Sheet>
  );
}
