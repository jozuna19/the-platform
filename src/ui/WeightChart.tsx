import { GOAL_RANGE, weightChartModel } from "../domain/body";
import type { Weight } from "../data/types";

/* Weight trend: weigh-ins as dots on a calendar-date X axis, the 7-day rolling average as a line, and the
 * 195–200 goal band. Pure: give it weigh-ins, it draws them. */
export function WeightChart({ points, toGo }: { points: Weight[]; toGo?: number | null }) {
  const W = 320, H = 96;
  const m = weightChartModel(points, W, H);
  if (!m) return null;
  const { band } = m;
  return (
    <div class="wchart">
      <svg class="chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ height: H + "px" }} role="img"
        aria-label={`Weight trend over ${m.spanDays} days with the ${GOAL_RANGE} lb goal band`}>
        <rect class="goal-band" x={0} width={W} y={band.top} height={Math.max(2, band.bottom - band.top)} rx={3} />
        <line class="goal" x1={0} x2={W} y1={band.top} y2={band.top} />
        <line class="goal" x1={0} x2={W} y1={band.bottom} y2={band.bottom} />
        {band.split && band.breakY !== undefined && <line class="axis-break" x1={0} x2={W} y1={band.breakY} y2={band.breakY} />}
        {m.dots.map((p) => <circle key={p.d} cx={p.x.toFixed(1)} cy={p.y.toFixed(1)} r="2" class="dot" data-day={p.d} />)}
        <path d={m.trend.map((p, i) => (i ? "L" : "M") + p.x.toFixed(1) + "," + p.y.toFixed(1)).join(" ")} class="trend" />
      </svg>
      <p class="legend wlegend">
        <span><i class="cyan" />7-day avg</span>
        <span><i class="dotkey" />weigh-ins</span>
        <span><i class="bandkey" />goal {GOAL_RANGE} lb{band.split && toGo ? " · " + toGo.toFixed(1) + " lb to go" : ""}</span>
      </p>
    </div>
  );
}
