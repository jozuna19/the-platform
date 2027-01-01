/* "Plan update suggested": what the plan engine or the Coach proposes, with exact before and after. Nothing
 * changes until he taps Accept, and Accept can be undone. A warning has nothing to accept, only Dismiss. */
import { offerUndo, today, toast, takeBack, undoable, useStore } from "../data/app";
import { suggestionsFor, type Suggestion } from "../domain/adapt";
import { answerSuggestion, applyChanges, type Area, type Line } from "../domain/changes";
import { ON_SCREEN } from "../domain/coachPlan";
import { useAtom } from "../ui/atom";
import { Icon } from "../ui/icons";
import { Card } from "../ui/kit";

export function ChangeLines({ lines }: { lines: Line[] }) {
  return (
    <ul class="changes">
      {lines.map((x, i) => (
        <li key={x.label + i}>
          <span class="changes-what">{x.label}</span>
          <span>{x.from && <><s>{x.from}</s> <span aria-label="becomes">→</span> </>}<b>{x.to}</b></span>
        </li>
      ))}
    </ul>
  );
}

function SuggestionCard({ s }: { s: Suggestion }) {
  const store = useStore();
  const now = useAtom(today);
  const accept = () => {
    const saved = applyChanges(store, now, s.changes, s.title, s.id);
    if (!saved.ok) return toast(saved.error);
    offerUndo([saved.undo]);
    toast(saved.pending ? "Changed " + ON_SCREEN : "Plan updated");
  };
  const dismiss = () => {
    store.update((db) => answerSuggestion(db, s.id, "dismissed"));
    toast("Dismissed. Your plan is unchanged.");
  };
  return (
    <Card title={s.warning ? "Plan warning" : "Plan update suggested"} accent="cyan" class="suggestion" right={s.src === "coach" && <span class="pill">Rocky</span>}>
      <p class="card-lead">{s.title}</p>
      {s.reason && <p class="small muted">{s.reason}</p>}
      <ChangeLines lines={s.lines} />
      <div class="row gap">
        <button class="btn ghost grow" onClick={dismiss}>Dismiss</button>
        {!s.warning && <button class="btn grow" onClick={accept}>Accept</button>}
      </div>
    </Card>
  );
}

/* The cards waiting for an answer. `areas` limits them to what a tab is about; `coach` to what Rocky proposed. */
export function PlanUpdates({ areas, coach }: { areas?: Area[]; coach?: boolean }) {
  const store = useStore();
  const now = useAtom(today);
  const list = suggestionsFor(store, now)
    .filter((s) => (!coach || s.src === "coach") && (!areas || s.lines.some((x) => areas.includes(x.area))));
  return <>{list.map((s) => <SuggestionCard key={s.id} s={s} />)}</>;
}

/* shown for a minute after a plan change is saved */
export function UndoBar({ inline }: { inline?: boolean }) {
  const store = useStore(), undo = useAtom(undoable);
  if (!undo) return null;
  return (
    <div class="undobar" data-inline={inline || undefined} role="status">
      <span>{store.saved ? "Saved: " : "Not saved yet: "}{undo.label}</span>
      <button type="button" class="btn ghost" onClick={takeBack}><Icon name="undo" size={14} />Undo</button>
    </div>
  );
}
