/* Lift · Fuel · Move: WebGL rings with an HTML readout. SVG stands in until they load, or without WebGL. */
import { useEffect, useRef, useState } from "preact/hooks";
import { theme } from "../data/app";
import type { Pillar } from "../domain/pillars";
import type { OrbitScene } from "../three/OrbitScene";
import { useAtom } from "./atom";

const SVG_R = [88, 70, 52];

export function OrbitHud({ pillars, onPick }: { pillars: Pillar[]; onPick: (key: Pillar["key"]) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [scene, setScene] = useState<OrbitScene | null>(null);
  const [gl, setGl] = useState<"ok" | "lost">("ok");
  const mode = useAtom(theme);

  useEffect(() => {
    let live = true, mounted: OrbitScene | null = null, offStatus = () => {};
    void import("../three/OrbitScene").then(({ orbitScene }) => {
      if (!live || !host.current) return;
      mounted = orbitScene();
      if (!mounted) return;
      mounted.mount(host.current);
      setScene(mounted);
      setGl(mounted.status);
      offStatus = mounted.onStatus((s) => live && setGl(s));
    }).catch(() => {});
    return () => { live = false; offStatus(); mounted?.unmount(); };
  }, []);
  useEffect(() => scene?.set(pillars.map((p) => p.progress)), [scene, pillars.map((p) => p.progress.toFixed(3)).join()]);
  useEffect(() => scene?.setTheme(mode === "light"), [scene, mode]);

  const counted = pillars.filter((p) => !p.off);
  const score = counted.length ? Math.round((counted.reduce((a, p) => a + p.progress, 0) / counted.length) * 100) : 0;

  return (
    <div class="hud">
      {/* the SVG rings stand in until WebGL loads, and while a lost GPU context is being restored */}
      <div class="hud-rings" ref={host} data-gl={gl}>
        {(!scene || gl === "lost") && (
          <svg viewBox="-100 -100 200 200" class="hud-svg">
            {pillars.map((p, i) => (
              <g key={p.key} data-pillar={p.key}>
                <circle r={SVG_R[i]} class="track" />
                <circle r={SVG_R[i]} class="arc" pathLength="1" stroke-dasharray={`${p.progress} 1`} transform="rotate(-90)" />
              </g>
            ))}
          </svg>
        )}
        <div class="hud-center">
          <b class="mono">{score}<small>%</small></b>
          <span class="eyebrow">day</span>
        </div>
      </div>
      <div class="hud-pillars">
        {pillars.map((p) => (
          <button key={p.key} class="pillar" data-pillar={p.key} data-full={p.progress >= 1 || undefined} data-off={p.off || undefined} onClick={() => onPick(p.key)}
            aria-label={`${p.label}: ${p.value}, ${p.detail}, ${Math.round(p.progress * 100)} percent`}>
            <span class="eyebrow">{p.label}</span>
            <b class="mono">{p.value}</b>
            <small>{p.detail}</small>
          </button>
        ))}
      </div>
    </div>
  );
}
