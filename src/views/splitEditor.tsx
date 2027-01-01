/* Settings: which lift and which run each weekday holds. Edits the same stored split every screen reads. */
import { useState } from "preact/hooks";
import { offerUndo, today, toast, useStore } from "../data/app";
import type { Change, RunRole } from "../data/types";
import { applyChanges, ROLE_NAMES } from "../domain/changes";
import { ON_SCREEN } from "../domain/coachPlan";
import { DOW_NAMES, kindInfo, liftDays, splitDay, WEEK_ORDER } from "../domain/program";
import { UndoBar } from "./suggestions";

const FULL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
interface Row { lift: string; run: RunRole } // lift "" = no lift

export function SplitEditor() {
  const store = useStore();
  const db = store.db;
  const [edits, setEdits] = useState<Record<number, Row>>({}); // only the days he touched
  const [error, setError] = useState<string | null>(null);
  const stored = (d: number): Row => { const s = splitDay(db, d); return { lift: s.lift && s.lift !== "rest" ? s.lift : "", run: s.role }; };
  const changed = WEEK_ORDER.filter((d) => edits[d] && (edits[d].lift !== stored(d).lift || edits[d].run !== stored(d).run));
  const edit = (d: number, next: Partial<Row>) => { setError(null); setEdits((cur) => ({ ...cur, [d]: { ...(cur[d] || stored(d)), ...next } })); };
  const save = () => {
    const changes: Change[] = changed.map((d) => ({ op: "split", dow: d, lift: edits[d].lift || null, run: edits[d].run }));
    const saved = applyChanges(store, today.get(), changes, "weekly split");
    if (!saved.ok) return setError(saved.error);
    setEdits({});
    offerUndo([saved.undo]);
    toast(saved.pending ? "Changed " + ON_SCREEN : "Weekly split saved");
  };
  return (
    <>
      <p class="muted small">Each day can hold a lift, a run, both, or neither. Coming runs move to match. Past days stay as they were.</p>
      <div class="spliteditor">
        {WEEK_ORDER.map((d) => {
          const row = edits[d] || stored(d);
          return (
            <div key={d} class="splitrow" data-changed={changed.includes(d) || undefined}>
              <b>{DOW_NAMES[d]}</b>
              <select aria-label={FULL[d] + " lift"} value={row.lift} onChange={(e) => edit(d, { lift: (e.target as HTMLSelectElement).value })}>
                <option value="">{row.run === "none" ? "Rest" : "No lift"}</option>
                {liftDays(db).map((k) => <option key={k} value={k}>{kindInfo(db, k).name}</option>)}
              </select>
              <select aria-label={FULL[d] + " run"} value={row.run} onChange={(e) => edit(d, { run: (e.target as HTMLSelectElement).value as RunRole })}>
                {ROLE_NAMES.map(([v, name]) => <option key={v} value={v}>{name}</option>)}
              </select>
            </div>
          );
        })}
      </div>
      {error && <p class="form-error" role="alert">{error}</p>}
      {changed.length > 0 && (
        <div class="row gap">
          <button class="btn ghost" onClick={() => { setEdits({}); setError(null); }}>Cancel</button>
          <button class="btn grow" onClick={save}>Save weekly split</button>
        </div>
      )}
      <UndoBar inline />
    </>
  );
}
