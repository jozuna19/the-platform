/* Controls for one logged set, the same wherever sets are listed (an exercise card, the Strength log): tap its
 * weight or reps to change them in place, tap the X to delete just that set. */
import { useEffect, useRef, useState } from "preact/hooks";
import { toast, useStore } from "../data/app";
import type { Store } from "../data/store";
import type { Lift } from "../data/types";
import { deleteSet, DOUBLE_TAP_MS, editSet, MAX_REPS, MAX_WT, readSet, restoreSet, RPES } from "../domain/training";
import { Icon } from "../ui/icons";

let lastDelete = 0;
/* No confirm: Undo is right there. The rows move up when one goes, so the second half of a double tap would land
 * on the next set; it is ignored. */
function removeSet(store: Store, rec: Lift) {
  const now = Date.now();
  if (now - lastDelete >= 0 && now - lastDelete < DOUBLE_TAP_MS) return;
  const gone = deleteSet(store, rec);
  if (!gone) return toast("That set is already gone");
  lastDelete = now;
  toast("Set deleted", { label: "Undo", run: () => toast(restoreSet(store, gone) ? "Set restored" : "That set is already back") });
}

export function DeleteSet({ rec, label }: { rec: Lift; label: string }) {
  const store = useStore();
  return <button type="button" class="iconbtn sm set-x" aria-label={"Delete " + label} onClick={() => removeSet(store, rec)}><Icon name="x" size={14} /></button>;
}

/* The two things a set can be marked with: a warm-up, and its RPE. The same controls when logging and when editing. */
export function MarkFields({ warm, rpe, label, onChange }: { warm: boolean; rpe: number | null; label: string; onChange: (m: { warm?: boolean; rpe?: number | null }) => void }) {
  return (
    <div class="marks">
      <button type="button" class="chip" aria-pressed={warm} aria-label={label + " is a warm-up"} onClick={() => onChange({ warm: !warm })}>Warm-up</button>
      <select aria-label={label + " RPE"} value={rpe === null ? "" : String(rpe)} onChange={(e) => { const v = (e.target as HTMLSelectElement).value; onChange({ rpe: v ? +v : null }); }}>
        <option value="">RPE (optional)</option>
        {RPES.map((n) => <option key={n} value={String(n)}>RPE {n}</option>)}
      </select>
    </div>
  );
}
export const RpeTag = ({ rpe }: { rpe?: number }) => (rpe ? <span class="set-rpe"><small>RPE</small><span class="mono">{rpe}</span></span> : null);

interface Values { wt: string; reps: string; warm: boolean; rpe: number | null }
interface Draft extends Values { from: Values }

/* The weight and reps are real fields styled as text, so one tap focuses them and opens the phone's keypad.
 * Enter, Save or leaving the row saves; Escape or Cancel doesn't. Spread `row` on the element that holds both
 * fields and the buttons. `marks` are the warm-up and RPE controls, to show while the row is being edited; each of those
 * saves as it is tapped. */
export function useSetEdit(rec: Lift, label: string, unit = "reps") {
  const store = useStore();
  const draft = useRef<Draft | null>(null); // a ref: blur can fire before the next draw
  const pressing = useRef(false);
  const [, draw] = useState(0);
  const set = (d: Draft | null) => { draft.current = d; draw((n) => n + 1); };
  const open = (): Draft => { const from = { wt: String(rec.wt), reps: String(rec.reps), warm: !!rec.warm, rpe: rec.rpe ?? null }; return { ...from, from }; };

  /* leaving: the row is losing focus, so an unusable value is dropped instead of kept open */
  const save = (leaving: boolean, quiet = false) => {
    const d = draft.current;
    if (!d) return true;
    const changed = { wt: d.wt !== d.from.wt, reps: d.reps !== d.from.reps };
    const marks = { warm: d.warm !== d.from.warm ? d.warm : undefined, rpe: d.rpe !== d.from.rpe ? d.rpe : undefined };
    if (!changed.wt && !changed.reps && marks.warm === undefined && marks.rpe === undefined) { set(null); return true; } // only looked at
    // a field he left alone takes the set's current value: a sync may have changed it meanwhile
    const next = readSet(changed.wt ? d.wt : String(rec.wt), changed.reps ? d.reps : String(rec.reps));
    if (!next) {
      if (leaving) set(null);
      if (!quiet) toast("Not saved. Weight is 0 to " + MAX_WT + " lb, " + unit + " 1 to " + MAX_REPS);
      return false;
    }
    set(null);
    const ok = editSet(store, rec, next.wt, next.reps, marks);
    if (!quiet) toast(ok ? "Set updated" : "That set is already gone");
    return ok;
  };
  /* A mark is saved the moment it is tapped, along with what he typed so far: iOS doesn't focus a tapped button, so
   * nothing would tell the row later that he left it. The row stays open for more changes. */
  const mark = (m: { warm?: boolean; rpe?: number | null }) => {
    const d = draft.current || open();
    const typed = readSet(d.wt !== d.from.wt ? d.wt : String(rec.wt), d.reps !== d.from.reps ? d.reps : String(rec.reps));
    const next = typed || rec; // a value that can't be a set stays in its field, unsaved
    if (!editSet(store, rec, next.wt, next.reps, m)) { set(null); toast("That set is already gone"); return; }
    const from = { wt: String(next.wt), reps: String(next.reps), warm: m.warm ?? d.warm, rpe: m.rpe === undefined ? d.rpe : m.rpe };
    set({ ...from, ...(typed ? {} : { wt: d.wt, reps: d.reps }), from });
    toast("Set updated");
  };
  const latest = useRef(save);
  latest.current = save;
  useEffect(() => () => void latest.current(true, true), []); // switching tab or day on iOS doesn't blur the field first

  const row = {
    onFocusIn: (e: FocusEvent) => {
      pressing.current = false;
      if (draft.current || !(e.target instanceof HTMLInputElement)) return;
      set(open());
      e.target.select();
    },
    onFocusOut: (e: FocusEvent) => {
      // iOS doesn't focus a tapped button, so a press on Save or Cancel looks like leaving the row
      if (pressing.current || (e.currentTarget as HTMLElement).contains(e.relatedTarget as Node | null)) return;
      save(true);
    },
    onPointerDown: () => { pressing.current = true; },
    onPointerCancel: () => { pressing.current = false; },
    onClick: () => { pressing.current = false; },
    onKeyDown: (e: KeyboardEvent) => {
      if (!draft.current) return;
      if (e.key === "Escape") { e.stopPropagation(); set(null); }
      else if (e.key !== "Enter" || !(e.target instanceof HTMLInputElement)) return;
      else { e.preventDefault(); if (!save(false)) return; }
      (e.target as HTMLElement).blur();
    },
  };
  const field = (key: "wt" | "reps") => (
    <input class="set-input mono" type="number" inputMode={key === "wt" ? "decimal" : "numeric"} min={key === "wt" ? 0 : 1} max={key === "wt" ? MAX_WT : MAX_REPS}
      step={key === "wt" ? "any" : 1} enterKeyHint="done" aria-label={label + " " + (key === "wt" ? "weight" : unit)} title="Tap to edit"
      value={draft.current ? draft.current[key] : String(rec[key])}
      onInput={(e) => set({ ...(draft.current || open()), [key]: (e.target as HTMLInputElement).value })} />
  );
  return {
    editing: !!draft.current,
    row,
    wt: field("wt"),
    reps: field("reps"),
    marks: draft.current && <MarkFields label={label} warm={draft.current.warm} rpe={draft.current.rpe} onChange={mark} />,
    save: <button type="button" class="link" onClick={() => void save(false)}>save</button>,
    cancel: <button type="button" class="link" onClick={() => set(null)}>cancel</button>,
  };
}
