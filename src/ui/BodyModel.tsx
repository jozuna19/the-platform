/* The 3D model plus its legend. Three.js loads on first use so the rest of the app paints immediately. */
import { useEffect, useRef, useState } from "preact/hooks";
import { openSheet, theme } from "../data/app";
import { MUSCLE_NAMES, type Muscle } from "../domain/muscles";
import type { BodyScene, Highlight } from "../three/BodyScene";
import { useAtom } from "./atom";

export function BodyModel({ highlight, day, height = 380 }: { highlight: Highlight; day: string; height?: number }) {
  const host = useRef<HTMLDivElement>(null);
  const [scene, setScene] = useState<BodyScene | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "none">("loading");
  const mode = useAtom(theme);
  const shownDay = useRef(day);
  shownDay.current = day;

  const select = (m: Muscle | null) => { if (m) openSheet("muscle", { muscle: m, day: shownDay.current }); };

  useEffect(() => {
    let live = true, mounted: BodyScene | null = null;
    void import("../three/BodyScene").then(({ bodyScene }) => {
      if (!live) return;
      mounted = bodyScene();
      if (!mounted) return setState("none");
      mounted.mount(host.current!, select);
      setScene(mounted);
      mounted.ready.then(() => live && setState("ready"), () => live && setState("none"));
    }).catch(() => live && setState("none"));
    return () => { live = false; mounted?.unmount(); };
  }, []);

  useEffect(() => scene?.highlight(highlight), [scene, JSON.stringify(highlight)]);
  useEffect(() => scene?.setTheme(mode === "light"), [scene, mode]);

  const chips: [Muscle, string][] = [
    ...highlight.primary.map((m) => [m, "primary"] as [Muscle, string]),
    ...highlight.secondary.map((m) => [m, "secondary"] as [Muscle, string]),
    ...(highlight.recovering || []).filter((m) => !highlight.primary.includes(m) && !highlight.secondary.includes(m)).map((m) => [m, "recovering"] as [Muscle, string]),
  ];

  return (
    <div class="body-model" data-state={state}>
      <div class="body-stage" style={{ height: height + "px" }} ref={host}>
        {state === "loading" && <div class="body-loading"><span class="scanline" />Building model</div>}
        {state === "none" && <p class="empty">3D isn't available on this device. The muscle list below still works.</p>}
      </div>
      <div class="muscle-chips">
        {chips.map(([m, tone]) => (
          <button key={m} class="muscle-chip" data-tone={tone} onClick={() => { scene?.show(m); select(m); }}>{MUSCLE_NAMES[m]}</button>
        ))}
        {!chips.length && <span class="muted small">Recovery day. Tap any muscle to see its status.</span>}
      </div>
      <div class="legend" aria-hidden="true"><span><i class="ember" />primary</span><span><i class="cyan" />secondary / recovering</span><span class="muted">drag to rotate</span></div>
    </div>
  );
}
