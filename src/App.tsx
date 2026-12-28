import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useState } from "preact/hooks";
import gsap from "gsap";
import {
  adjustRest, flash, goTab, openSheet, pwa, rest, sheet, stopRest, tab, theme, toastMessage, today, toggleTheme, useStore, viewing, wakeLock, type Tab,
} from "./data/app";
import { swWaiting } from "./data/pwa";
import { sessionFor } from "./domain/training";
import { wantWakeLock } from "./ui/wakeLock";
import { niceDate } from "./domain/dates";
import { useAtom } from "./ui/atom";
import { Icon, type IconName } from "./ui/icons";
import { APP_VERSION } from "./version";
import { CoachSheet } from "./views/Coach";
import { AiFoodSheet, AmountSheet, DigestSheet, FoodEditSheet, QuickAddSheet, RecipeSheet, SaveMealSheet, TargetsSheet } from "./views/foodSheets";
import { Fuel } from "./views/Fuel";
import { Onboarding } from "./views/Onboarding";
import { Run } from "./views/Run";
import { RunDetail } from "./views/RunDetail";
import {
  CalendarSheet, FeelSheet, MuscleSheet, PickerSheet, PlanSheet, QuickLogSheet, RunLogSheet, SettingsSheet, ShoeSheet, WeightSheet,
} from "./views/sheets";
import { Today } from "./views/Today";
import { Train } from "./views/Train";

const VIEWS = { today: Today, train: Train, run: Run, fuel: Fuel };
const SHEETS: Record<string, (props: any) => JSX.Element> = {
  settings: SettingsSheet, calendar: CalendarSheet, quicklog: QuickLogSheet, weight: WeightSheet, runlog: RunLogSheet, feel: FeelSheet,
  picker: PickerSheet, muscle: MuscleSheet, plan: PlanSheet, shoe: ShoeSheet, run: RunDetail, onboarding: Onboarding, coach: CoachSheet,
  amount: AmountSheet, quickadd: QuickAddSheet, aifood: AiFoodSheet, savemeal: SaveMealSheet, foodedit: FoodEditSheet, targets: TargetsSheet, recipe: RecipeSheet, digest: DigestSheet,
};

function Header() {
  const store = useStore();
  const mode = useAtom(theme), day = useAtom(today);
  const status = store.storageError ? "Device storage full"
    : { "": "Cloud sync off", sync: "Syncing", ok: "Synced", off: store.syncError === "offline" ? "Offline, will retry" : "Sync failed, will retry", auth: "Sync token rejected" }[store.status];
  return (
    <header class="topbar">
      <div class="brand">
        <span class="mark" data-status={store.storageError ? "off" : store.status} title={store.storageError || (store.syncError ? status + " · " + store.syncError : status)} />
        <div><b>THE PLATFORM</b><small class="mono">{niceDate(day)} · {status}</small></div>
      </div>
      <nav class="row gap">
        <button class="iconbtn" aria-label="Coach" onClick={() => openSheet("coach")}><Icon name="chat" /></button>
        <button class="iconbtn" aria-label={mode === "dark" ? "Switch to light theme" : "Switch to dark theme"} onClick={toggleTheme}><Icon name={mode === "dark" ? "sun" : "moon"} /></button>
        <button class="iconbtn" aria-label="Settings" onClick={() => openSheet("settings")}><Icon name="gear" /></button>
      </nav>
    </header>
  );
}

function Dock() {
  const current = useAtom(tab);
  const item = (id: Tab, icon: IconName, label: string) => (
    <button aria-current={current === id ? "page" : undefined} onClick={() => goTab(id)}><Icon name={icon} size={21} /><span>{label}</span></button>
  );
  return (
    <nav class="dock" aria-label="Main">
      {item("today", "today", "Today")}
      {item("train", "train", "Train")}
      <button class="plus" aria-label="Quick log" onClick={() => openSheet("quicklog")}><Icon name="plus" size={24} stroke={2.2} /></button>
      {item("run", "run", "Run")}
      {item("fuel", "fuel", "Fuel")}
    </nav>
  );
}

function RestTimer() {
  const r = useAtom(rest);
  /* while it floats above the dock the page gets extra bottom room, so nothing ends up stuck under it */
  useEffect(() => {
    const root = document.documentElement;
    if (r) root.dataset.rest = "";
    else delete root.dataset.rest;
  }, [!!r]);
  useEffect(() => () => { delete document.documentElement.dataset.rest; }, []);
  if (!r) return null;
  const clock = Math.floor(r.left / 60) + ":" + String(r.left % 60).padStart(2, "0");
  return (
    <div class="rest" data-done={r.left === 0 || undefined} role="timer" aria-label="Rest timer">
      <span class="rest-fill" style={{ transform: `scaleX(${r.total ? r.left / r.total : 0})` }} />
      <Icon name="timer" />
      <b class="mono">{r.left ? clock : "Go"}</b>
      <button onClick={() => adjustRest(-15)} class="mono" aria-label="15 seconds less">−15</button>
      <button onClick={() => adjustRest(15)} class="mono" aria-label="15 seconds more">+15</button>
      <button onClick={stopRest}>Skip</button>
    </div>
  );
}

/* The screen stays on through rests and an in-progress session (see wantWakeLock). */
function KeepAwake() {
  const store = useStore();
  const r = useAtom(rest), current = useAtom(tab), day = useAtom(viewing), now = useAtom(today);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => { const t = window.setInterval(() => setClock(Date.now()), 60000); return () => window.clearInterval(t); }, []);
  const lastSetAt = store.db.lifts.reduce((a, x) => (x.d === now && (x.ts || 0) > a ? x.ts || 0 : a), 0);
  const on = wantWakeLock({
    resting: !!r && r.left > 0, onTrain: current === "train", viewingToday: day === now,
    finished: sessionFor(store.db, now).finished, lastSetAt, now: Math.max(clock, Date.now()),
  });
  useEffect(() => { void wakeLock.set(on); }, [on]);
  useEffect(() => () => void wakeLock.set(false), []);
  return null;
}

/* The update banner: a newer version.json means this page is stale, and a waiting service worker means the
 * new version is already downloaded. It stays out of the way while a rest is counting down and never
 * reloads by itself; the rest timer survives the reload anyway. */
function UpdateBar() {
  const [stale, setStale] = useState(false);
  const waiting = useAtom(swWaiting), resting = !!useAtom(rest);
  useEffect(() => {
    const check = () => {
      if (document.hidden) return;
      fetch("version.json?t=" + Date.now(), { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => { if (j?.v > APP_VERSION) { setStale(true); void pwa.check(); } })
        .catch(() => {});
    };
    check();
    document.addEventListener("visibilitychange", check);
    const timer = window.setInterval(check, 120000);
    return () => { document.removeEventListener("visibilitychange", check); window.clearInterval(timer); };
  }, []);
  if (!(stale || waiting) || resting) return null;
  return <div class="updatebar" role="status"><span>New version available</span><button class="btn" onClick={() => pwa.apply()}>Update</button></div>;
}

/* cards ease in: the ones on screen on arrival, the rest as they scroll into view */
function useReveal(view: Tab) {
  useLayoutEffect(() => {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const cards = [...document.querySelectorAll<HTMLElement>(".view .reveal")];
    const below = cards.filter((c) => c.getBoundingClientRect().top > window.innerHeight);
    const enter = (targets: Element[]) => gsap.to(targets, { opacity: 1, y: 0, duration: 0.45, stagger: 0.05, ease: "power2.out", clearProps: "opacity,transform" });
    gsap.set(cards, { opacity: 0, y: 14 });
    enter(cards.filter((c) => !below.includes(c)));
    const io = new IntersectionObserver((entries) => {
      const seen = entries.filter((e) => e.isIntersecting).map((e) => e.target);
      seen.forEach((el) => io.unobserve(el));
      if (seen.length) enter(seen);
    }, { rootMargin: "0px 0px -40px" });
    below.forEach((c) => io.observe(c));
    return () => { io.disconnect(); gsap.set(cards, { clearProps: "opacity,transform" }); };
  }, [view]);
}

export function App() {
  const current = useAtom(tab);
  const open = useAtom(sheet), message = useAtom(toastMessage), pr = useAtom(flash);
  const View = VIEWS[current];
  const Open = open ? SHEETS[open.id] : null;
  useReveal(current);
  return (
    <>
      <UpdateBar />
      <Header />
      <main key={current}><View /></main>
      <RestTimer />
      <KeepAwake />
      <Dock />
      {Open && <Open key={open!.id} {...open!.props} />}
      {pr && <div class="prflash brackets" role="status">{pr}</div>}
      <div class="toast" role="status" data-on={message ? true : undefined}>{message?.text}</div>
    </>
  );
}
