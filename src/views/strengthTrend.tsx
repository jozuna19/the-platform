/* The estimated 1RM and best-set graphs for one exercise, in the Strength log. */
import { useEffect, useState } from "preact/hooks";
import { useStore } from "../data/app";
import { niceDate } from "../domain/dates";
import { liftsLogged, strengthTrends, trendModel, type Trend } from "../domain/strength";
import { liftKey } from "../domain/training";

const short = (d: string) => niceDate(d, { month: "short", day: "numeric" });

/* One line, one point per day. Touching or hovering reads out the nearest day (a touched one stays); otherwise it
 * reads the latest. */
export function TrendChart({ trend, tone }: { trend: Trend; tone: "cyan" | "ember" }) {
  const [at, setAt] = useState<number | null>(null);
  const m = trendModel(trend), last = m.dots.length - 1, i = at !== null && at <= last ? at : last, p = m.dots[i];
  const top = m.dots.reduce((a, b) => (b.v > a.v ? b : a));
  const point = (e: PointerEvent) => {
    const box = (e.currentTarget as SVGElement).getBoundingClientRect();
    if (!box.width) return;
    const x = ((e.clientX - box.left) / box.width) * m.W;
    setAt(m.dots.reduce((best, d, n) => (Math.abs(d.x - x) < Math.abs(m.dots[best].x - x) ? n : best), 0));
  };
  return (
    <figure class="trend-chart" data-tone={tone}>
      <figcaption class="row between"><span class="eyebrow">{trend.title}</span><span class="small"><b class="mono">{p.text}</b><span class="muted"> · {short(p.d)}</span></span></figcaption>
      <svg viewBox={`0 0 ${m.W} ${m.H}`} role="img"
        aria-label={`${trend.title}: ${m.dots[last].text} on ${short(m.dots[last].d)}, highest ${top.text} on ${short(top.d)}, ${m.dots.length} day${last ? "s" : ""} logged`}
        onPointerDown={point} onPointerMove={point} onPointerLeave={(e) => { if (e.pointerType === "mouse") setAt(null); }} onPointerCancel={() => setAt(null)}>
        {m.ticks.map((t) => <g key={t.text}><line class="grid" x1={m.pad.l} x2={m.W - m.pad.r} y1={t.y} y2={t.y} /><text x={m.pad.l - 6} y={t.y + 4} text-anchor="end">{t.text}</text></g>)}
        {at !== null && <line class="cross" x1={p.x} x2={p.x} y1={m.pad.t} y2={m.H - m.pad.b} />}
        {last > 0 && <path d={m.dots.map((d, n) => (n ? "L" : "M") + d.x.toFixed(1) + "," + d.y.toFixed(1)).join(" ")} />}
        {m.dots.map((d, n) => (m.dots.length <= 24 || n === i || n === last) && <circle key={d.d} cx={d.x.toFixed(1)} cy={d.y.toFixed(1)} r={n === i ? 5 : 4} data-day={d.d} />)}
        <text x={last ? m.pad.l : m.W / 2} y={m.H - 4} text-anchor={last ? "start" : "middle"}>{short(m.dots[0].d)}</text>
        {last > 0 && <text x={m.W - m.pad.r} y={m.H - 4} text-anchor="end">{short(m.dots[last].d)}</text>}
      </svg>
    </figure>
  );
}

/* `focus`: the exercise selected on Train, shown first when it has history. He can pick any other. */
export function StrengthTrends({ focus }: { focus?: string }) {
  const store = useStore();
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => setPicked(null), [focus]);
  const lifts = liftsLogged(store.db);
  const find = (name?: string | null) => (name ? lifts.find((x) => liftKey(x) === liftKey(name)) : undefined);
  const name = find(picked) ?? find(focus) ?? lifts[0];
  if (!name) return null;
  const { e1rm, best } = strengthTrends(store.db, name);
  return (
    <div class="trends">
      <select aria-label="Exercise to graph" value={name} onChange={(e) => setPicked((e.target as HTMLSelectElement).value)}>
        {lifts.map((x) => <option key={x} value={x}>{x}</option>)}
      </select>
      {e1rm && <TrendChart key={"e" + name} trend={e1rm} tone="cyan" />}
      {best && <TrendChart key={"b" + name} trend={best} tone="ember" />}
      <p class="muted small">{e1rm ? "Estimated 1RM is weight × (1 + reps ÷ 30), from the day's best set for it. " : ""}Warm-ups are left out.</p>
    </div>
  );
}
