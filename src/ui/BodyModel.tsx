/* The 3D model plus its legend. Three.js loads on first use so the rest of the app paints immediately. */
import { useEffect, useRef, useState } from "preact/hooks";
import { openSheet, theme } from "../data/app";
import { MUSCLE_NAMES, type Muscle } from "../domain/muscles";
import type { BodyScene, Highlight, ViewPreset } from "../three/BodyScene";
import { useAtom } from "./atom";

/* ---------- collapsing the map ---------- */
export const MAP_KEY = "platform.map.";
export const MOBILE_QUERY = "(max-width: 899px)";

/* an explicit choice is remembered; otherwise phones start with the map folded where asked to */
export function mapStartsOpen(stored: string | null, mobile: boolean, foldOnMobile: boolean): boolean {
  if (stored === "open") return true;
  if (stored === "closed") return false;
  return !(mobile && foldOnMobile);
}

export function useMapOpen(view: string, foldOnMobile: boolean): [boolean, () => void] {
  const key = MAP_KEY + view;
  const [open, setOpen] = useState(() => {
    let stored: string | null = null;
    try { stored = localStorage.getItem(key); } catch { /* private mode */ }
    return mapStartsOpen(stored, typeof matchMedia === "function" && matchMedia(MOBILE_QUERY).matches, foldOnMobile);
  });
  const toggle = () => setOpen((was) => {
    try { localStorage.setItem(key, was ? "closed" : "open"); } catch { /* private mode */ }
    return !was;
  });
  return [open, toggle];
}

export function MapToggle({ open, onToggle, controls }: { open: boolean; onToggle: () => void; controls: string }) {
  return (
    <button class="link map-toggle" aria-expanded={open} aria-controls={controls} onClick={onToggle}>
      {open ? "Hide 3D" : "Show 3D"}
    </button>
  );
}

const PRESETS: [ViewPreset, string][] = [["front", "Front"], ["back", "Back"], ["side", "Side"]];

export function BodyModel({ highlight, day, height = 380, collapsed = false, id }: {
  highlight: Highlight; day: string; height?: number; collapsed?: boolean; id?: string;
}) {
  return (
    <div class="body-model" id={id} data-collapsed={collapsed || undefined}>
      {!collapsed && <BodyStage highlight={highlight} day={day} height={height} />}
      <MuscleChips highlight={highlight} day={day} />
      <div class="legend" aria-hidden="true">
        <span><i class="ember" />primary</span>
        <span><i class="cyan" />secondary</span>
        <span><i class="recover" />recovering</span>
        {!collapsed && <span class="muted">drag to rotate</span>}
      </div>
    </div>
  );
}

let stageScene: BodyScene | null = null; // the chips turn the figure when it is on screen

function BodyStage({ highlight, day, height }: { highlight: Highlight; day: string; height: number }) {
  const host = useRef<HTMLDivElement>(null);
  const [scene, setScene] = useState<BodyScene | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "none">("loading");
  const [gl, setGl] = useState<"ok" | "lost">("ok");
  const [view, setView] = useState<ViewPreset | null>("front");
  const mode = useAtom(theme);
  const shownDay = useRef(day);
  shownDay.current = day;

  useEffect(() => {
    let live = true, mounted: BodyScene | null = null, offStatus = () => {};
    void import("../three/BodyScene").then(({ bodyScene }) => {
      if (!live) return;
      mounted = bodyScene();
      if (!mounted || !host.current) return setState("none");
      mounted.mount(host.current, {
        onPick: (m) => { if (m) openSheet("muscle", { muscle: m, day: shownDay.current }); },
        onTurn: () => live && setView(null),
      });
      stageScene = mounted;
      setScene(mounted);
      setGl(mounted.status);
      offStatus = mounted.onStatus((s) => live && setGl(s));
      mounted.ready.then(() => live && setState("ready"), () => live && setState("none"));
    }).catch(() => live && setState("none"));
    return () => {
      live = false;
      offStatus();
      if (stageScene === mounted) stageScene = null;
      mounted?.unmount();
    };
  }, []);

  useEffect(() => scene?.highlight(highlight), [scene, JSON.stringify(highlight)]);
  useEffect(() => scene?.setTheme(mode === "light"), [scene, mode]);

  const pick = (p: ViewPreset) => { setView(p); scene?.view(p); };

  return (
    <>
      <div class="body-stage" style={{ height: height + "px" }} ref={host} data-gl={gl}>
        {state === "loading" && gl === "ok" && <div class="body-loading"><span class="scanline" />Building model</div>}
        {state === "none" && <p class="body-fallback">3D isn't available on this device. The muscle list below still works.</p>}
        {gl === "lost" && state !== "none" && (
          <p class="body-fallback" role="status">3D view paused while the graphics reset. It comes back on its own; the muscle list below still works.</p>
        )}
      </div>
      {state !== "none" && (
        <div class="segmented view-presets" role="group" aria-label="Camera view">
          {PRESETS.map(([p, label]) => (
            <button type="button" key={p} aria-pressed={view === p} disabled={state !== "ready" || gl !== "ok"} onClick={() => pick(p)}>{label}</button>
          ))}
        </div>
      )}
    </>
  );
}

function MuscleChips({ highlight, day }: { highlight: Highlight; day: string }) {
  const chips: [Muscle, string][] = [
    ...highlight.primary.map((m) => [m, "primary"] as [Muscle, string]),
    ...highlight.secondary.map((m) => [m, "secondary"] as [Muscle, string]),
    ...(highlight.recovering || []).filter((m) => !highlight.primary.includes(m) && !highlight.secondary.includes(m)).map((m) => [m, "recovering"] as [Muscle, string]),
  ];
  return (
    <div class="muscle-chips">
      {chips.map(([m, tone]) => (
        <button key={m} class="muscle-chip" data-tone={tone} onClick={() => { stageScene?.show(m); openSheet("muscle", { muscle: m, day }); }}>{MUSCLE_NAMES[m]}</button>
      ))}
      {!chips.length && <span class="muted small">Recovery day. Tap any muscle to see its status.</span>}
    </div>
  );
}
