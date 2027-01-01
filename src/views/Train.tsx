import { useRef, useState } from "preact/hooks";
import { goTab, openSheet, showFlash, toast, today, useStore, viewing } from "../data/app";
import { mondayOf, niceDate } from "../domain/dates";
import { MUSCLE_NAMES, musclesFor, recovering } from "../domain/muscles";
import { planFor, planLabel } from "../domain/run";
import {
  bestWeight, deleteLift, DOUBLE_TAP_MS, editSet, kindInfo, kindOrder, lastSessionOf, lastSets, liftKey, loggedOn, loggedSets, logSet,
  parseScheme, plannedKind, prefill, removeExercise, repeatLast, sessionFor, setKind, setsSummary, suggestions, toggleCardio, toggleFinished,
  addExercise, fmtSets, priorityVolume, progressionCue, undoSet,
} from "../domain/training";
import { isBarbellLift, plateLoad } from "../domain/plates";
import type { Exercise, Lift } from "../data/types";
import { useAtom } from "../ui/atom";
import { BodyModel, MapToggle, useMapOpen } from "../ui/BodyModel";
import { Icon } from "../ui/icons";
import { Bar, Card, Stepper } from "../ui/kit";
import { WeekStrip } from "../ui/WeekStrip";
import { PlanUpdates } from "./suggestions";
import { dayHighlight } from "./Today";

export function KindGrid({ day, current, onPick }: { day: string; current: string | null; onPick?: () => void }) {
  const store = useStore();
  return (
    <div class="kinds">
      {kindOrder(store.db).map((k) => {
        const info = kindInfo(store.db, k);
        return (
          <button key={k} class="kind" aria-pressed={current === k} onClick={() => {
            if (k !== current) {
              const logged = loggedOn(store.db, day);
              if (logged && !confirm("Switch to " + info.name + "? The " + logged + " set" + (logged === 1 ? "" : "s") + " you logged stay; the exercises you haven't started are replaced.")) return;
            }
            setKind(store, day, k);
            toast(info.name + " day");
            onPick?.();
          }}>
            <b>{info.name}</b>
            <small>{info.tag}</small>
          </button>
        );
      })}
    </div>
  );
}

/* the same logged set, even after a sync redrew the list */
const sameSet = (a: Lift, b: Lift) => (a.id && b.id ? a.id === b.id : a.d === b.d && a.lift === b.lift && a.ts === b.ts && a.wt === b.wt && a.reps === b.reps);

function ExerciseCard({ ex, day, selected, onSelect }: { ex: Exercise; day: string; selected: boolean; onSelect: () => void }) {
  const store = useStore();
  const [draft, setDraft] = useState<{ wt?: number; reps?: number }>({});
  const [locked, setLocked] = useState(0);
  const [editing, setEditing] = useState<{ rec: Lift; wt: string; reps: string } | null>(null);
  const lastTap = useRef(0);
  const db = store.db;
  const scheme = parseScheme(ex.scheme);
  const records = loggedSets(db, day, ex);
  const complete = ex.done >= ex.target && ex.target > 0;
  const next = prefill(db, ex, day, ex.done);
  const wt = draft.wt ?? next.wt, reps = draft.reps ?? next.reps;
  const last = lastSets(db, ex.name, day);
  const best = bestWeight(db, ex.name);
  const unit = scheme.timed ? "sec" : "reps";
  const load = (w: number) => (w ? w + " lb" : "BW");
  const cue = progressionCue(db, ex, day);

  const log = () => {
    const now = Date.now();
    if (now - lastTap.current < DOUBLE_TAP_MS) return; // a double tap logs one set
    lastTap.current = now;
    const { pr, ignored } = logSet(store, day, ex.name, wt, reps, now);
    if (ignored) return;
    setDraft({});
    setLocked(Date.now());
    try { navigator.vibrate?.(30); } catch { /* unsupported */ }
    if (pr) showFlash("PR · " + ex.name + " " + wt + " lb");
  };

  return (
    <article class="exercise brackets" data-selected={selected || undefined} data-complete={complete || undefined} data-locked={locked ? true : undefined} key={ex.name}>
      <header onClick={onSelect}>
        <button class="exercise-title" aria-pressed={selected} onClick={onSelect}>
          <b>{ex.name}</b>
          <small class="mono">{ex.scheme}{last ? " · last " + niceDate(last.d, { month: "short", day: "numeric" }) : next.source === "estimate" ? " · est. start" : ""}{best ? " · best " + best : ""}</small>
        </button>
        <span class="mono count">{Math.min(ex.done, ex.target)}/{ex.target}</span>
        <button class="iconbtn sm" aria-label={"Remove " + ex.name} onClick={(e) => {
          e.stopPropagation();
          const n = records.length;
          if (!confirm(n ? "Remove " + ex.name + " and its " + n + " logged set" + (n === 1 ? "" : "s") + "?" : "Remove " + ex.name + " from this workout?")) return;
          removeExercise(store, day, ex.name);
          toast(ex.name + " removed");
        }}><Icon name="x" size={15} /></button>
      </header>

      {cue && (cue.kind === "none"
        ? <p class="cue muted small" data-kind="none">{cue.text}</p>
        : <p class="cue" data-kind={cue.kind}><b>{cue.text}</b>{cue.detail && <small class="mono">{cue.detail}</small>}</p>)}

      <ol class="sets">
        {Array.from({ length: Math.max(ex.target, ex.done) }, (_, i) => {
          const done = i < ex.done, rec = records[i], plan = prefill(db, ex, day, i);
          if (done && rec && editing && sameSet(editing.rec, rec)) {
            const save = () => {
              const w = parseFloat(editing.wt), r = parseInt(editing.reps, 10);
              if (!editSet(store, rec, w, r)) return toast("Enter a weight of 0 or more and at least 1 rep");
              setEditing(null);
              toast("Set " + (i + 1) + " updated");
            };
            return (
              <li key={i} class="set" data-state="edit">
                <span class="set-n mono">{i + 1}</span>
                <input class="mono" type="number" inputMode="decimal" min="0" step="2.5" aria-label={"Set " + (i + 1) + " weight"} value={editing.wt} onInput={(e) => setEditing({ ...editing, wt: (e.target as HTMLInputElement).value })} />
                <input class="mono" type="number" inputMode="numeric" min="1" aria-label={"Set " + (i + 1) + " " + unit} value={editing.reps} onInput={(e) => setEditing({ ...editing, reps: (e.target as HTMLInputElement).value })} />
                <button class="link" onClick={save}>save</button>
                <button class="link" onClick={() => setEditing(null)}>cancel</button>
              </li>
            );
          }
          return (
            <li key={i} class="set" data-state={done ? "done" : i === ex.done ? "next" : "todo"}
              onClick={done && rec ? () => setEditing({ rec, wt: String(rec.wt), reps: String(rec.reps) }) : undefined}
              title={done && rec ? "Tap to edit" : undefined} role={done && rec ? "button" : undefined}>
              <span class="set-n mono">{i + 1}</span>
              <span class="mono">{done ? (rec ? load(rec.wt) + " × " + rec.reps : "—") : i === ex.done ? load(wt) + " × " + reps : load(plan.wt) + " × " + plan.reps}</span>
              {done && <Icon name="check" size={13} stroke={3} />}
            </li>
          );
        })}
      </ol>

      {!complete && (
        <div class="logger">
          <Stepper label="weight" unit="lb" value={wt} step={wt && wt < 50 ? 2.5 : 5} onChange={(v) => setDraft((d) => ({ ...d, wt: v }))} />
          <Stepper label={unit} value={reps} step={scheme.timed ? 5 : 1} onChange={(v) => setDraft((d) => ({ ...d, reps: v }))} />
          {isBarbellLift(ex.name, ex.scheme) && <PlateLine wt={wt} />}
          <button class="btn log-set" onClick={log}><Icon name="check" size={18} stroke={2.6} />LOG SET</button>
        </div>
      )}

      <footer>
        {ex.done > 0 && <button class="link" onClick={() => { undoSet(store, day, ex.name); toast("Set removed"); }}><Icon name="undo" size={13} /> undo set</button>}
        {complete && <button class="link" onClick={() => addExtraSet()}><Icon name="plus" size={13} /> add set</button>}
        {selected && <span class="muted small">{musclesFor(ex.name).primary.map((m) => MUSCLE_NAMES[m]).join(" · ")}</span>}
      </footer>
    </article>
  );

  function addExtraSet() {
    const now = Date.now();
    if (now - lastTap.current < DOUBLE_TAP_MS) return;
    lastTap.current = now;
    logSet(store, day, ex.name, wt || records[records.length - 1]?.wt || 0, reps, now);
  }
}

/* the plates for the weight in the logger, per side of a 45 lb bar; redrawn as the weight changes */
export function PlateLine({ wt }: { wt: number }) {
  const load = plateLoad(wt);
  return (
    <p class="plates mono" aria-live="polite" data-ok={load.ok || undefined}>
      {load.ok ? <><b>{load.text}</b>{!load.empty && " · 45 lb bar"}</> : load.text}
    </p>
  );
}

/* Weekly working sets for John's priority muscles (Mon–Sun of the viewed day) against their ranges. */
export function PriorityVolume({ day }: { day: string }) {
  const store = useStore();
  const rows = priorityVolume(store.db, day);
  return (
    <Card title={"Priority volume · week of " + niceDate(mondayOf(day), { month: "short", day: "numeric" })} class="priority">
      <ul class="pvol">
        {rows.map((r) => {
          const met = r.sets >= r.lo, over = r.sets > r.hi;
          return (
            <li key={r.key} data-met={met || undefined}>
              <div class="row between">
                <span class="pvol-name">{r.name}</span>
                <span class="mono small"><b>{fmtSets(r.sets)}</b><span class="muted"> / {r.lo}–{r.hi} sets · {fmtSets(r.planned)} planned</span>{over && <span class="pvol-over"> · above range</span>}</span>
              </div>
              <Bar p={r.progress} tone={met ? "emerald" : "cyan"} />
            </li>
          );
        })}
      </ul>
      <p class="muted small">Sets / weekly target. A direct set counts 1, a set where the muscle assists counts 0.5.</p>
    </Card>
  );
}

function Suggestions({ day }: { day: string }) {
  const store = useStore();
  const [open, setOpen] = useState(false);
  const [ai, setAi] = useState<{ name: string; scheme?: string; why?: string }[] | "loading" | "none" | null>(null);
  const kind = plannedKind(store.db, day);
  if (!open) return <button class="btn ghost" onClick={() => setOpen(true)}><Icon name="spark" size={16} />Suggest more</button>;
  const info = kindInfo(store.db, kind || "full");
  const ask = async () => {
    setAi("loading");
    const j = await store.api("/ai/suggest", { dayType: info.type || "upper", dayName: info.name, focus: info.focus, done: sessionFor(store.db, day).exercises.map((x) => x.name) });
    setAi(j?.suggestions?.length ? j.suggestions : "none");
  };
  return (
    <div class="suggest">
      <span class="eyebrow">{info.name} ideas</span>
      <div class="chips">{suggestions(store.db, day).map((n) => <button key={n} class="chip" onClick={() => addExercise(store, day, n)}>+ {n}</button>)}</div>
      {store.connected() && <button class="btn ghost full" onClick={ask}>Ask coach for a smart pick</button>}
      {ai === "loading" && <p class="muted small">Thinking…</p>}
      {ai === "none" && <p class="muted small">No pick right now. Try the ideas above.</p>}
      {Array.isArray(ai) && ai.map((x) => (
        <p key={x.name}><button class="chip" onClick={() => addExercise(store, day, x.name, x.scheme || "3 × 10")}>+ {x.name} <span class="muted">{x.scheme}</span></button> <span class="muted small">{x.why}</span></p>
      ))}
    </div>
  );
}

function History({ day }: { day: string }) {
  const store = useStore();
  const [f, setF] = useState({ lift: "", wt: "", reps: "" });
  const lifts = store.db.lifts;
  const rows = lifts.slice().reverse().slice(0, 8);
  const set = (key: keyof typeof f) => (e: Event) => setF({ ...f, [key]: (e.target as HTMLInputElement).value });
  return (
    <Card title="Strength log">
      <form class="row gap" onSubmit={(e) => {
        e.preventDefault();
        const lift = f.lift.trim(), wt = parseFloat(f.wt), reps = parseInt(f.reps, 10);
        if (!lift || isNaN(wt) || isNaN(reps)) return;
        const best = bestWeight(store.db, lift);
        store.db.lifts.push({ lift, wt, reps, d: day, ts: store.stamp() });
        store.save();
        setF({ lift: "", wt: "", reps: "" });
        if (best !== null && wt > best) showFlash("PR · " + lift + " " + wt + " lb");
      }}>
        <input class="grow2" placeholder="Lift" aria-label="Lift name" value={f.lift} onInput={set("lift")} />
        <input type="number" step="2.5" inputMode="decimal" placeholder="lb" aria-label="Weight" value={f.wt} onInput={set("wt")} />
        <input type="number" inputMode="numeric" placeholder="reps" aria-label="Reps" value={f.reps} onInput={set("reps")} />
        <button class="btn" type="submit" aria-label="Save lift"><Icon name="plus" size={16} /></button>
      </form>
      {rows.length ? (
        <table>
          <thead><tr><th>Lift</th><th>Wt</th><th>Reps</th><th>Date</th><th /></tr></thead>
          <tbody>
            {rows.map((x, i) => {
              const pr = lifts.length > 1 && x.wt > 0 && lifts.every((y) => liftKey(y.lift) !== liftKey(x.lift) || x.wt >= y.wt);
              return (
                <tr key={(x.ts || x.d) + x.lift + i}>
                  <td>{x.lift}{pr && <span class="pr">PR</span>}</td>
                  <td class="mono">{x.wt}</td><td class="mono">{x.reps}</td><td class="mono">{x.d.slice(5)}</td>
                  <td><button class="iconbtn sm" aria-label={"Delete " + x.lift} onClick={() => { deleteLift(store, x); toast("Removed"); }}><Icon name="x" size={14} /></button></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : <p class="empty">Nothing logged yet. Meet bests: 485 squat · 309 bench · 562 deadlift.</p>}
    </Card>
  );
}

export function Train() {
  const store = useStore();
  const day = useAtom(viewing), now = useAtom(today);
  const [picked, setPicked] = useState<string | null>(null);
  const [changing, setChanging] = useState(false);
  const db = store.db;
  const kind = plannedKind(db, day), info = kind ? kindInfo(db, kind) : null;
  const session = sessionFor(db, day), sets = setsSummary(db, day);
  const plan = planFor(db, day);
  const last = kind ? lastSessionOf(db, kind, day) : null;
  const selected = session.exercises.find((x) => x.name === picked) || session.exercises.find((x) => x.done < x.target) || session.exercises[0];
  const highlight = selected ? { ...musclesFor(selected.name), recovering: recovering(db, day) } : dayHighlight(store, day);
  /* folded on phones by default so the workout header and first exercise are on screen; stays foldable mid-workout */
  const [mapOpen, toggleMap] = useMapOpen("train", true);

  return (
    <div class="view view-train">
      <div class="col">
        <WeekStrip />
        <Card class="train-head" brackets title={(day === now ? "Today · " : "") + niceDate(day, { weekday: "long", month: "short", day: "numeric" })}
          right={info && <button class="link" onClick={() => setChanging(!changing)}>change day</button>}>
          <h1 class="kind-name">{info ? info.name : plan ? "Run day" : "Open day"}</h1>
          <p class="muted small">{info ? info.focus : plan ? planLabel(plan) + " is on the run plan. Lifting anyway? Pick a day type." : "Pick what you're training."}</p>
          {sets.total > 0 && !info?.rest && !info?.cardio && (
            <><Bar p={sets.done / sets.total} tone={sets.done >= sets.total ? "emerald" : "ember"} />
              <p class="row between small muted"><span>{session.finished ? "Workout finished" : sets.done >= sets.total ? "All sets done" : "Sets logged"}</span><span class="mono">{session.exercises.length} ex · {sets.done}/{sets.total}</span></p></>
          )}
          {plan && <button class="chip" onClick={() => goTab("run")}>{planLabel(plan)} · open Run</button>}
          {(changing || (!info)) && <KindGrid day={day} current={kind} onPick={() => setChanging(false)} />}
        </Card>
        <PlanUpdates areas={["lift", "week"]} />

        <Card title={selected ? "Targets · " + selected.name : "Muscle map"} brackets class="model-card"
          right={<MapToggle open={mapOpen} onToggle={toggleMap} controls="train-map" />}>
          <BodyModel highlight={highlight} day={day} height={340} collapsed={!mapOpen} id="train-map" />
        </Card>
      </div>

      <div class="col">
        {info?.cardio && (
          <Card title={info.name}>
            <p class="muted small">{info.note} {info.focus}</p>
            <button class={"btn full " + (db.log[day]?.done ? "done" : "")} onClick={() => toggleCardio(store, day)}>{db.log[day]?.done ? "Completed" : "Mark complete"}</button>
          </Card>
        )}
        {info?.rest && <Card title="Rest day"><p class="muted">{info.focus}</p></Card>}

        {info && !info.rest && !info.cardio && (
          <>
            {session.draft && (
              <p class="muted small draft-note">
                Prefilled from your last session or the program. Nothing is saved until you log a set.
                {last && <> <button class="link" onClick={() => { const n = repeatLast(store, day); toast(n ? "Added " + n + " from last time" : "Nothing to copy"); }}>Repeat {niceDate(last.d, { month: "short", day: "numeric" })} instead</button></>}
              </p>
            )}
            {session.exercises.map((ex) => (
              <ExerciseCard key={day + ex.name} ex={ex} day={day} selected={selected?.name === ex.name} onSelect={() => setPicked(ex.name)} />
            ))}
            {!session.exercises.length && <Card title="Empty session"><p class="muted small">No exercises yet.</p>{last && <button class="btn ghost full" onClick={() => repeatLast(store, day)}>Repeat last {info.name} · {niceDate(last.d)}</button>}</Card>}
            <div class="row gap wrap">
              <button class="btn ghost" onClick={() => openSheet("picker", { day })}><Icon name="plus" size={16} />Add exercise</button>
              <Suggestions day={day} />
            </div>
            {session.exercises.length > 0 && (
              <button class={"btn full " + (session.finished ? "done" : "")} onClick={() => { toggleFinished(store, day); toast(session.finished ? "Reopened" : "Workout logged"); }}>
                {session.finished ? "Workout finished · reopen" : "Finish workout"}
              </button>
            )}
          </>
        )}
        <PriorityVolume day={day} />
        <History day={day} />
      </div>
    </div>
  );
}
