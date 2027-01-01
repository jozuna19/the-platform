import { useState } from "preact/hooks";
import {
  closeSheet, connectStrava, disconnectStrava, goTab, openSheet, pullStrava, theme, toast, today, toggleTheme, useStore, viewing,
} from "../data/app";
import { logWeight } from "../domain/coach";
import { addDays, dowOf, niceDate } from "../domain/dates";
import { foodOn } from "../domain/food";
import { MUSCLE_NAMES, musclesFor, muscleStatus, type Muscle } from "../domain/muscles";
import { checkManualRun, editPlan, editShoes, manualPace, moveRun, planFor, planLabel, RUN_TYPE, setDefaultShoe } from "../domain/run";
import { postingOn } from "../domain/stravaPost";
import { trainingDays } from "../domain/streaks";
import { supersetOf, toggleSuperset } from "../domain/supersets";
import { addExercise, bestWeight, isDayDone, isLiftKind, kindInfo, liftingKindFor, LIBRARY, plannedKind, sessionFor } from "../domain/training";
import { syncText } from "../data/store";
import { canPostToStrava, setStravaPosting } from "../data/stravaPoster";
import type { RunType } from "../data/types";
import { useAtom } from "../ui/atom";
import { Icon, type IconName } from "../ui/icons";
import { Segmented, Sheet, Stat } from "../ui/kit";
import { APP_VERSION } from "../version";
import { FeelCheckin, StreakStats } from "./shared";
import { SplitEditor } from "./splitEditor";

const value = (e: Event) => (e.target as HTMLInputElement).value;
const DEFAULT_URL = "https://the-platform-api.jozuna.workers.dev";

export function SettingsSheet() {
  const store = useStore();
  const mode = useAtom(theme);
  const [url, setUrl] = useState(store.cfg.url || DEFAULT_URL);
  const [tok, setTok] = useState(store.cfg.tok || "");
  const [testing, setTesting] = useState<string | null>(null);
  const { connected: strava, athlete } = store.strava;
  const [needsAuth, setNeedsAuth] = useState(false); // he tried to turn posting on without the permission
  const setPosting = (e: Event) => {
    const box = e.target as HTMLInputElement;
    setNeedsAuth(!setStravaPosting(store, box.checked));
    box.checked = postingOn(store.db); // a refused tap has already ticked the box
  };
  // the store's live status, so this never says "in sync" after a failed sync
  const status = testing ?? (store.connected() ? syncText(store.status, store.syncError) : "Not connected yet.");

  const connect = async () => {
    setTesting("Testing…");
    const result = await store.connect(url, tok);
    setTesting(result === "unreachable" && store.connected() ? "Couldn't reach the backend. Check the URL and your connection." : null);
    if (result === "ok") void pullStrava(false);
  };
  const [importError, setImportError] = useState<string | null>(null);
  const exportData = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([store.exportBackup()], { type: "application/json" }));
    a.download = "the-platform-backup-" + today.get() + ".json";
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const importData = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "application/json";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        if (store.importBackup(await file.text())) { setImportError(null); toast("Imported"); return; }
        setImportError("That file isn't a valid The Platform backup, so nothing was imported. Your data is unchanged.");
      } catch {
        setImportError("Couldn't read that file. Nothing was imported and your data is unchanged.");
      }
      toast("Import failed");
    };
    input.click();
  };
  const reset = () => {
    const warning = store.connected()
      ? "Erase the data stored on this device? Your cloud copy is not touched and downloads again on the next sync."
      : "Erase all logged data on this device? This cannot be undone.";
    if (!confirm(warning)) return;
    store.reset();
    toast("Device data erased");
    if (store.connected()) void store.syncNow();
  };

  return (
    <Sheet title="Settings">
      <p class="eyebrow">Cloud sync</p>
      <form onSubmit={(e) => { e.preventDefault(); void connect(); }}>
        <input type="url" aria-label="Backend URL" placeholder="Backend URL" value={url} onInput={(e) => setUrl(value(e))} />
        <input type="password" aria-label="Sync token" placeholder="Sync token" autoComplete="off" value={tok} onInput={(e) => setTok(value(e))} />
        <button class="btn full" type="submit">Connect &amp; sync</button>
      </form>
      <p class={"small " + (store.status === "auth" || store.status === "off" ? "warn" : "muted")} role="status">{status}</p>
      {store.storageError && <p class="warn small" role="alert">{store.storageError}</p>}

      <p class="eyebrow">Strava</p>
      {!store.connected() ? <p class="muted small">Connect cloud sync first.</p> : (
        <>
          <p class="muted small">{strava ? "Connected" + (athlete?.name ? " as " + athlete.name : "") + " · " + store.strava.acts.length + " activities." : strava === false ? "Not connected. The plan won't auto-check until you connect." : "Checking…"}</p>
          {strava ? <button class="btn ghost full" onClick={() => void disconnectStrava()}>Disconnect Strava</button>
            : <button class="btn full strava" onClick={() => void connectStrava()}>Connect Strava</button>}
          <label class="check"><input type="checkbox" checked={postingOn(store.db)} onChange={setPosting} />Post finished workouts to Strava</label>
          <p class="muted small">Posts each lift workout about 10 minutes after you finish it, and planned runs you log by hand, with a short summary. Workouts already on Strava are left alone.</p>
          {needsAuth && !canPostToStrava(store) && (
            <>
              <p class="warn small" role="alert">Strava hasn't given permission to post, so this stays off. Re-authorize, leave the upload box ticked, then turn it on.</p>
              <button class="btn full strava" onClick={() => void connectStrava(true)}>Re-authorize Strava</button>
            </>
          )}
        </>
      )}

      <p class="eyebrow">Weekly split</p>
      <SplitEditor />

      <p class="eyebrow">Appearance</p>
      <Segmented label="Theme" value={mode} options={[["dark", "Obsidian dark"], ["light", "Light"]]} onChange={(v) => { if (v !== mode) toggleTheme(); }} />

      <p class="eyebrow">Your data</p>
      <div class="row gap wrap">
        <button class="btn ghost grow" onClick={exportData}>Export backup</button>
        <button class="btn ghost grow" onClick={importData}>Import</button>
      </div>
      {importError && <p class="warn small" role="alert">{importError}</p>}
      <button class="btn ghost full danger" onClick={reset}>Reset this device</button>
      <p class="muted small center">The Platform · v{APP_VERSION}</p>
    </Sheet>
  );
}

/* the month a calendar shows, and the buttons that change it */
function useMonth(from: string) {
  const [month, setMonth] = useState(from.slice(0, 7));
  const first = month + "-01";
  const days = new Date(+month.slice(0, 4), +month.slice(5), 0).getDate();
  const shift = (n: number) => setMonth(addDays(first, n < 0 ? -1 : days).slice(0, 7));
  return {
    first, days, title: niceDate(first, { month: "long", year: "numeric" }),
    buttons: <><button class="iconbtn" aria-label="Previous month" onClick={() => shift(-1)}><Icon name="left" /></button><button class="iconbtn" aria-label="Next month" onClick={() => shift(1)}><Icon name="right" /></button></>,
  };
}

/* The days he lifted and the days he ran, a month at a time, with the streaks. A tap opens that day. */
export function StreakSheet() {
  const store = useStore();
  const selected = useAtom(viewing), now = useAtom(today);
  const { first, days, title, buttons } = useMonth(now);
  const t = trainingDays(store.db, store.strava, store.health, now);
  return (
    <Sheet title="Streaks" sub="Days in a row">
      <StreakStats days={t} />
      <div class="row between"><h4>{title}</h4><div class="row gap">{buttons}</div></div>
      <div class="cal streakcal">
        {"SMTWTFS".split("").map((d, i) => <span key={i} class="eyebrow">{d}</span>)}
        {Array.from({ length: dowOf(first) }, (_, i) => <i key={"e" + i} />)}
        {Array.from({ length: days }, (_, i) => {
          const k = addDays(first, i), lift = t.lifts.has(k), run = t.runs.has(k);
          return (
            <button key={k} class="mono" aria-current={k === now ? "date" : undefined} aria-pressed={k === selected} data-trained={lift || run || undefined}
              aria-label={niceDate(k) + (lift ? ", lifted" : "") + (run ? ", ran" : "")} onClick={() => { viewing.set(k); closeSheet(); }}>
              {i + 1}<span class="dots">{lift && <b class="lift" />}{run && <b class="run" />}</span>
            </button>
          );
        })}
      </div>
      <p class="legend"><span><i class="liftkey" />Lifted</span><span><i class="cyan" />Ran</span></p>
      <p class="muted small">A lift day has at least one working set. Warm-ups alone don't count. An unfinished today doesn't break a streak.</p>
    </Sheet>
  );
}

/* Which of the workout's other exercises are done back to back with this one. */
export function SupersetSheet({ day, name }: { day: string; name: string }) {
  const store = useStore();
  const group = supersetOf(store.db, day, name);
  return (
    <Sheet title="Superset" sub={name}>
      <p class="muted small">Tap the exercises you do back to back with it. Tap again to take one out.</p>
      <div class="chips">
        {sessionFor(store.db, day).exercises.filter((x) => x.name !== name).map((x) => {
          const on = group.includes(x.name);
          return <button key={x.name} class="chip" aria-pressed={on} onClick={() => toggleSuperset(store, day, name, x.name)}>{on && <Icon name="check" size={13} />}{x.name}</button>;
        })}
      </div>
      <button class="btn full" onClick={closeSheet}>Done</button>
    </Sheet>
  );
}

export function CalendarSheet() {
  const store = useStore();
  const selected = useAtom(viewing), now = useAtom(today);
  const { first, days, title, buttons } = useMonth(selected);
  const pick = (k: string) => { viewing.set(k); closeSheet(); };
  return (
    <Sheet title={title} actions={buttons}>
      <div class="cal">
        {"SMTWTFS".split("").map((d, i) => <span key={i} class="eyebrow">{d}</span>)}
        {Array.from({ length: dowOf(first) }, (_, i) => <i key={"e" + i} />)}
        {Array.from({ length: days }, (_, i) => {
          const k = addDays(first, i);
          const food = foodOn(store.db, k).length > 0, train = isDayDone(store.db, k);
          return (
            <button key={k} class="mono" aria-current={k === now ? "date" : undefined} aria-pressed={k === selected}
              aria-label={niceDate(k) + (food ? ", food logged" : "") + (train ? ", trained" : "")} onClick={() => pick(k)}>
              {i + 1}<span class="dots">{food && <b class="food" />}{train && <b class="train" />}</span>
            </button>
          );
        })}
      </div>
      <button class="btn ghost full" onClick={() => pick(now)}>Jump to today</button>
    </Sheet>
  );
}

export function QuickLogSheet() {
  const day = useAtom(viewing), now = useAtom(today);
  const items: [IconName, string, string, () => void][] = [
    ["fuel", "Food", "Staples and macros", () => { closeSheet(); goTab("fuel"); }],
    ["mic", "Talk it in", "AI food parse", () => openSheet("aifood", { day })],
    ["weight", "Weight", "Daily weigh-in", () => openSheet("weight", { day })],
    ["train", "Lift", "Open the session", () => { closeSheet(); goTab("train"); }],
    ["run", "Run", "Distance and time", () => openSheet("runlog")],
    ["spark", "Feel", "How you're doing", () => openSheet("feel", { day })],
  ];
  return (
    <Sheet title="Quick log" sub={day === now ? "Today" : niceDate(day)}>
      <div class="quick">
        {items.map(([icon, title, sub, run]) => <button key={title} onClick={run}><Icon name={icon} size={22} /><b>{title}</b><small>{sub}</small></button>)}
      </div>
    </Sheet>
  );
}

export function WeightSheet({ day }: { day: string }) {
  const store = useStore();
  const [v, setV] = useState("");
  return (
    <Sheet title="Log weight" sub={niceDate(day)}>
      <form onSubmit={(e) => {
        e.preventDefault();
        const n = parseFloat(v);
        if (isNaN(n)) return;
        logWeight(store, day, n);
        closeSheet();
        toast("Weight logged");
      }}>
        <input class="mono big" autoFocus type="number" step="0.1" min="120" max="400" inputMode="decimal" aria-label="Weight in pounds" placeholder="lb" value={v} onInput={(e) => setV(value(e))} />
        <button class="btn full" type="submit">Save</button>
      </form>
    </Sheet>
  );
}

export function RunLogSheet() {
  const store = useStore();
  const day = useAtom(viewing);
  const [mi, setMi] = useState("");
  const [time, setTime] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <Sheet title="Log a run" sub={niceDate(day)}>
      <form onSubmit={(e) => {
        e.preventDefault();
        const check = checkManualRun(mi, time);
        if (!check.ok) { setError(check.error); return; }
        store.db.runs.push({ mi: check.mi, t: check.t, d: day, ts: store.stamp() });
        store.save();
        closeSheet();
        toast("Run logged");
      }}>
        <div class="row gap">
          <input class="mono" autoFocus type="number" step="0.01" min="0.01" inputMode="decimal" aria-label="Miles" placeholder="miles, e.g. 3.1" value={mi} onInput={(e) => { setMi(value(e)); setError(null); }} />
          <input class="mono" aria-label="Time" placeholder="42 or 42:30 or 1:05:00" value={time} onInput={(e) => { setTime(value(e)); setError(null); }} />
        </div>
        <p class="muted small">A bare number is minutes. Pace <span class="mono">{time ? manualPace(parseFloat(mi), time) : "—"}</span>/mi</p>
        {error && <p class="warn small" role="alert">{error}</p>}
        <button class="btn full" type="submit">Save run</button>
      </form>
    </Sheet>
  );
}

export function FeelSheet({ day }: { day?: string }) {
  return <Sheet title="Check in" sub={day && day !== today.get() ? niceDate(day) : undefined}><FeelCheckin day={day} /></Sheet>;
}

export function PickerSheet({ day }: { day: string }) {
  const store = useStore();
  const [group, setGroup] = useState("lower");
  const [name, setName] = useState("");
  const [scheme, setScheme] = useState("3 × 10");
  const have = new Set(sessionFor(store.db, day).exercises.map((x) => x.name.toLowerCase()));
  const add = (n: string, s?: string) => { addExercise(store, day, n, s); toast("Added " + n); };
  return (
    <Sheet title="Add exercise">
      <Segmented label="Group" value={group} options={[["lower", "Lower"], ["upper", "Upper"], ["arms", "Arms"], ["core", "Core"]]} onChange={setGroup} />
      <div class="chips">
        {LIBRARY[group].map((n) => {
          const on = have.has(n.toLowerCase());
          const best = bestWeight(store.db, n);
          return <button key={n} class="chip" disabled={on} onClick={() => add(n)}>{on ? <Icon name="check" size={13} /> : "+"} {n}{best ? <span class="muted mono"> {best}</span> : null}</button>;
        })}
      </div>
      <p class="eyebrow">Custom</p>
      <form onSubmit={(e) => {
        e.preventDefault();
        const n = name.trim();
        if (!n) return;
        add(n, scheme.trim() || "3 × 10");
        setName("");
      }}>
        <div class="row gap">
          <input class="grow2" aria-label="Exercise name" placeholder="Exercise name" value={name} onInput={(e) => setName(value(e))} />
          <input class="mono" aria-label="Sets and reps" value={scheme} onInput={(e) => setScheme(value(e))} />
          <button class="btn" type="submit">Add</button>
        </div>
      </form>
      <button class="btn full" onClick={closeSheet}>Done</button>
    </Sheet>
  );
}

export function MuscleSheet({ muscle, day }: { muscle: Muscle; day: string }) {
  const store = useStore();
  const s = muscleStatus(store.db, muscle, day);
  const session = new Set(sessionFor(store.db, day).exercises.map((x) => x.name.toLowerCase()));
  const lifting = isLiftKind(store.db, plannedKind(store.db, day));
  const add = (n: string) => {
    const kind = addExercise(store, day, n, undefined, liftingKindFor(n, musclesFor));
    toast("Added " + n + (!lifting && kind ? " · " + kindInfo(store.db, kind).name + " day" : ""));
    closeSheet();
    goTab("train");
  };
  return (
    <Sheet title={MUSCLE_NAMES[muscle]} sub={s.lastDay ? "Last trained " + niceDate(s.lastDay) : "Nothing logged yet"}>
      <div class="stats">
        <Stat v={s.sets} l="sets in 7 days" />
        <Stat v={s.today.reduce((a, x) => a + x.done, 0)} l="sets this day" />
      </div>
      {s.today.length > 0 && (
        <>
          <p class="eyebrow">In this session</p>
          <ul class="kv">{s.today.map((x) => <li key={x.name}><span>{x.name}</span><b class="mono">{x.done}/{x.target}</b></li>)}</ul>
        </>
      )}
      <p class="eyebrow">Exercises that hit it</p>
      <div class="chips">
        {s.library.map((n) => (
          <button key={n} class="chip" disabled={session.has(n.toLowerCase())} onClick={() => add(n)}>
            {session.has(n.toLowerCase()) ? <Icon name="check" size={13} /> : "+"} {n}
          </button>
        ))}
      </div>
      {!lifting && <p class="muted small">Not a lifting day yet. Adding an exercise makes it one, matched to the exercise.</p>}
    </Sheet>
  );
}

export function PlanSheet({ d }: { d?: string }) {
  const store = useStore();
  const [existing] = useState(() => (d ? planFor(store.db, d) : null));
  const [date, setDate] = useState(d || today.get());
  const [type, setType] = useState<RunType>(existing?.type || "easy");
  const [mi, setMi] = useState(existing ? String(existing.mi) : "");
  const [note, setNote] = useState(existing?.note || "");
  return (
    <Sheet title={existing ? "Edit run" : "Add a run"}>
      <form onSubmit={(e) => {
        e.preventDefault();
        const miles = parseFloat(mi);
        if (!date || isNaN(miles)) return toast("Need a date and miles");
        if (!date || isNaN(miles) || miles <= 0) return toast("Need a date and miles");
        if (existing && d) { // keeps the workout's steps while its type and miles stay the same
          if (!moveRun(store, d, date, { type, mi: miles, note: note.trim() })) return toast(niceDate(date) + " is race day. Pick another day.");
        } else {
          const there = planFor(store.db, date);
          if (there?.type === "race") return toast(niceDate(date) + " is race day. Pick another day.");
          if (there && !confirm(niceDate(date) + " already has " + planLabel(there) + ". Replace it?")) return;
          editPlan(store, date, { type, mi: miles, note: note.trim() });
        }
        closeSheet();
        toast(existing ? "Plan updated" : "Run added");
      }}>
        <label class="field"><span class="eyebrow">Date</span><input type="date" value={date} onInput={(e) => setDate(value(e))} /></label>
        <div class="row gap">
          <label class="field grow2"><span class="eyebrow">Type</span>
            <select value={type} onChange={(e) => setType(value(e) as RunType)}>{Object.entries(RUN_TYPE).map(([k, v]) => <option key={k} value={k}>{v.n}</option>)}</select>
          </label>
          <label class="field"><span class="eyebrow">Miles</span><input class="mono" type="number" step="0.5" min="0.5" inputMode="decimal" value={mi} onInput={(e) => setMi(value(e))} /></label>
        </div>
        <input aria-label="Note" placeholder="Note (optional)" value={note} onInput={(e) => setNote(value(e))} />
        <button class="btn full" type="submit">{existing ? "Save" : "Add run"}</button>
      </form>
      {existing && d && <button class="btn ghost full danger" onClick={() => { editPlan(store, d, { removed: true, skipped: true }); closeSheet(); toast("Run removed"); }}>Remove this run</button>}
    </Sheet>
  );
}

export function ShoeSheet({ id }: { id?: string }) {
  const store = useStore();
  const [shoe] = useState(() => (id ? (store.db.shoes || []).find((s) => s.id === id) : undefined));
  const fallback = id && !shoe ? { evo: "Adidas Evo SL", sb3: "ASICS Superblast 3" }[id] : undefined;
  const [name, setName] = useState(shoe?.name || fallback || "");
  const [start, setStart] = useState(String(shoe?.startMi || 0));
  const [limit, setLimit] = useState(String(shoe?.limit || (id === "sb3" ? 500 : 450)));
  return (
    <Sheet title={id ? "Edit shoes" : "Add shoes"}>
      <form onSubmit={(e) => {
        e.preventDefault();
        const n = name.trim();
        if (!n) return toast("Name it");
        editShoes(store, (shoes) => {
          const cur = shoes.find((s) => s.id === id);
          if (cur) Object.assign(cur, { name: n, startMi: +start || 0, limit: +limit || 450 });
          else shoes.push({ id: "s" + Date.now(), name: n, startMi: +start || 0, limit: +limit || 450, added: today.get() });
        });
        closeSheet();
      }}>
        <input aria-label="Shoe name" placeholder="e.g. Adidas Evo SL (black)" value={name} onInput={(e) => setName(value(e))} />
        <div class="row gap">
          <label class="field"><span class="eyebrow">Miles already on them</span><input class="mono" type="number" min="0" value={start} onInput={(e) => setStart(value(e))} /></label>
          <label class="field"><span class="eyebrow">Retire at</span><input class="mono" type="number" min="1" value={limit} onInput={(e) => setLimit(value(e))} /></label>
        </div>
        <button class="btn full" type="submit">Save</button>
      </form>
      {id && (
        <button class="btn ghost full danger" onClick={() => {
          editShoes(store, (shoes, db) => {
            const cur = shoes.find((s) => s.id === id);
            if (cur) cur.retired = true;
            if (db.settings.defaultShoe === id || (!db.settings.defaultShoe && id === "evo")) setDefaultShoe(db, shoes.find((s) => !s.retired)?.id || null);
          });
          closeSheet();
        }}>Retire this pair</button>
      )}
    </Sheet>
  );
}
