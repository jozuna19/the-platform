import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { closeSheet, today, toast, useStore } from "../data/app";
import { mdlite, weekStats } from "../domain/coach";
import {
  addFoods, applyFoodEdit, cleanTargets, createLatest, DEFAULT_TARGETS, editFood, MEALS, mealItems, mealOf, saveMealFromSlot, scaleMacros, servingsValue,
  stapleFood, targetValue, type FoodEditInput, type Staple,
} from "../domain/food";
import type { Food, Macros, MealSlot, Targets } from "../data/types";
import { Icon } from "../ui/icons";
import { Segmented, Sheet, Skeleton, Stat } from "../ui/kit";
import { dictate, Recognition, type Dictation } from "../ui/speech";

const value = (e: Event) => (e.target as HTMLInputElement).value;
const macroLine = (m: Macros) => `${Math.round(m.cal)} kcal · ${Math.round(m.protein)}g protein · ${Math.round(m.carbs)}C · ${Math.round(m.fat)}F · ${Math.round(m.fiber)} fib`;
const toMacros = (x: any): Macros => ({ cal: +x.cal || 0, protein: +x.protein || 0, carbs: +x.carbs || 0, fat: +x.fat || 0, fiber: +x.fiber || 0 });

/* One staple: defaults to one serving, scaled by a servings multiplier so the macros stay proportional. */
export function AmountSheet({ staple: s, day }: { staple: Staple; day: string }) {
  const store = useStore();
  const [amount, setAmount] = useState("1");
  const n = servingsValue(amount);
  const macros = scaleMacros(s.per, n ?? 0);
  const bump = (d: number) => setAmount(String(Math.max(0.5, Math.round(((n ?? 1) + d) * 2) / 2)));
  return (
    <Sheet title={s.n} sub={"1 serving = " + s.serving}>
      <form onSubmit={(e) => {
        e.preventDefault();
        if (!n) return;
        addFoods(store, day, [stapleFood(s, n)], "staple");
        closeSheet();
        toast("Logged " + Math.round(macros.protein) + "g protein");
      }}>
        <div class="stepper servings-stepper">
          <button type="button" aria-label="Fewer servings" onClick={() => bump(-0.5)}><Icon name="minus" size={16} /></button>
          <label>
            <input type="number" step="0.25" min="0" inputMode="decimal" aria-label="Servings" value={amount} onInput={(e) => setAmount(value(e))} />
            <span>servings</span>
          </label>
          <button type="button" aria-label="More servings" onClick={() => bump(0.5)}><Icon name="plus" size={16} /></button>
        </div>
        <p class="focus mono">{n ? macroLine(macros) : "Servings must be more than 0"}</p>
        <button class="btn full" type="submit" disabled={!n}>Add to log</button>
      </form>
    </Sheet>
  );
}

export function QuickAddSheet({ day }: { day: string }) {
  const store = useStore();
  const [f, setF] = useState({ name: "", cal: "", protein: "", carbs: "", fat: "", fiber: "" });
  const field = (key: keyof typeof f, label: string, numeric = true) => (
    <label class="field">
      <span class="eyebrow">{label}</span>
      <input type={(numeric ? "number" : "text") as "text"} step="any" min="0" inputMode={numeric ? "decimal" : "text"} value={f[key]} onInput={(e) => setF({ ...f, [key]: value(e) })} />
    </label>
  );
  return (
    <Sheet title="Quick add" sub="Calories and macros, no lookup">
      <form onSubmit={(e) => {
        e.preventDefault();
        if (!parseFloat(f.cal)) return toast("Enter calories");
        addFoods(store, day, [{ name: f.name.trim() || "Quick add", ...toMacros(f) }], "quick");
        closeSheet();
        toast("Logged");
      }}>
        {field("name", "Name (optional)", false)}
        <div class="row gap">{field("cal", "Calories")}{field("protein", "Protein g")}</div>
        <div class="row gap">{field("carbs", "Carbs g")}{field("fat", "Fat g")}{field("fiber", "Fiber g")}</div>
        <button class="btn full" type="submit">Add to log</button>
      </form>
    </Sheet>
  );
}

export function AiFoodSheet({ day }: { day: string }) {
  const store = useStore();
  const [text, setText] = useState("");
  const [listening, setListening] = useState(false);
  const [state, setState] = useState<{ status: "idle" | "loading" | "empty" | "error" } | { status: "items"; items: any[] }>({ status: "idle" });
  const mic = useRef<Dictation | null>(null);
  const latest = useMemo(createLatest, []), asked = useRef("");
  useEffect(() => () => { mic.current?.abort(); latest.cancel(); }, []);
  /* typed or spoken: other words than the ones looked up make that result, or the lookup still running, stale */
  const describe = (next: string) => {
    setText(next);
    if (next.trim() === asked.current) return;
    asked.current = "";
    latest.cancel();
    setState({ status: "idle" });
  };

  const speak = () => {
    if (listening) return mic.current?.stop();
    const base = text ? text + " " : "";
    mic.current = dictate({ onText: (t) => describe(base + t), onEnd: () => setListening(false), onBlocked: () => toast("Mic blocked. Allow microphone access in Settings.") });
    setListening(!!mic.current);
  };
  const parse = async () => {
    if (!store.connected()) return toast("Connect cloud sync first");
    if (!text.trim()) return;
    mic.current?.abort(); // what is on screen is what gets looked up, so nothing more is heard
    const token = latest.start();
    asked.current = text.trim();
    setState({ status: "loading" });
    const j = await store.api<{ items?: any[] }>("/ai/parse", { text: asked.current });
    if (!latest.isCurrent(token)) return; // he changed the words meanwhile
    setState(!j ? { status: "error" } : j.items?.length ? { status: "items", items: j.items } : { status: "empty" });
  };

  return (
    <Sheet title="Talk or type what you ate">
      <div class="dictate">
        <textarea rows={3} aria-label="What you ate" placeholder="e.g. 8 oz chicken, a cup of rice, half a cup of black beans" value={text} onInput={(e) => describe(value(e))} />
        {Recognition && <button type="button" class="iconbtn" aria-label={listening ? "Stop listening" : "Speak"} aria-pressed={listening} onClick={speak}><Icon name="mic" /></button>}
      </div>
      <p class="muted small">{listening ? "Listening. Tap the mic again to stop." : Recognition ? "Tap the mic and speak." : "Tip: use the mic on your keyboard to say it out loud."}</p>
      <button class="btn full" disabled={state.status === "loading"} onClick={() => void parse()}>{state.status === "loading" ? "Thinking…" : "Parse it"}</button>
      {state.status === "empty" && <p class="muted small">Couldn't find a food in that. Try again.</p>}
      {state.status === "error" && <p class="warn small">Network error. Check your connection.</p>}
      {state.status === "items" && (
        <>
          {state.items.map((it, i) => (
            <div class="foodrow" key={i}>
              <span class="grow"><b>{it.name}</b><small class="mono">{((it.qty || "") + " " + (it.unit || "")).trim()} · {Math.round(it.carbs || 0)}C {Math.round(it.fat || 0)}F {Math.round(it.fiber || 0)} fib</small></span>
              <span class="mono end">{Math.round(it.cal)}<small>{Math.round(it.protein)}p</small></span>
            </div>
          ))}
          <button class="btn full" onClick={() => {
            const items: Food[] = state.items.map((it) => ({ name: it.name, amt: ((it.qty || "") + " " + (it.unit || "")).trim(), ...toMacros(it) }));
            addFoods(store, day, items, "ai");
            closeSheet();
            toast("Logged " + items.length + " item" + (items.length > 1 ? "s" : ""));
          }}>Add all {state.items.length} to log</button>
        </>
      )}
    </Sheet>
  );
}

/* Saves one meal slot's items (never the whole day) as a reusable meal. */
export function SaveMealSheet({ day, slot }: { day: string; slot: MealSlot }) {
  const store = useStore();
  const label = MEALS.find(([v]) => v === slot)?.[1] || "Meal";
  const [name, setName] = useState(label);
  const [error, setError] = useState<string | null>(null);
  const items = mealItems(store.db.food[day] || [], slot);
  return (
    <Sheet title={"Save " + label + " as a meal"} sub={items.length + " item" + (items.length === 1 ? "" : "s") + ": " + items.map((x) => x.name).join(", ").slice(0, 80)}>
      <form onSubmit={(e) => {
        e.preventDefault();
        if (!items.length) return setError("Nothing in " + label + " to save.");
        if (!name.trim()) return setError("Name the meal.");
        const meal = saveMealFromSlot(store, day, slot, name);
        if (!meal) return setError("Nothing in " + label + " to save.");
        closeSheet();
        toast("Saved " + meal.name);
      }}>
        <input autoFocus aria-label="Meal name" placeholder="Name this meal (Breakfast, Post-workout)" maxLength={40} value={name} onInput={(e) => { setName(value(e)); setError(null); }} />
        {error && <p class="form-error" role="alert">{error}</p>}
        <button class="btn full" type="submit">Save</button>
      </form>
    </Sheet>
  );
}

/* Edits one logged food in place: name, meal, and either a servings multiplier or the macros directly. */
export function FoodEditSheet({ day, item }: { day: string; item: Food }) {
  const store = useStore();
  const num = (v: number | undefined) => String(Math.round((v || 0) * 10) / 10);
  const [f, setF] = useState<FoodEditInput>({
    name: item.name, meal: mealOf(item), mode: "servings", servings: "1",
    cal: num(item.cal), protein: num(item.protein), carbs: num(item.carbs), fat: num(item.fat), fiber: num(item.fiber),
  });
  const [error, setError] = useState<string | null>(null);
  const set = (next: Partial<FoodEditInput>) => { setF({ ...f, ...next }); setError(null); };
  const preview = applyFoodEdit(item, f);
  const field = (key: "cal" | "protein" | "carbs" | "fat" | "fiber", label: string) => (
    <label class="field">
      <span class="eyebrow">{label}</span>
      <input class="mono" type="number" step="any" min="0" inputMode="decimal" value={f[key]} onInput={(e) => set({ [key]: value(e) })} />
    </label>
  );
  return (
    <Sheet title="Edit food" sub={item.amt || undefined}>
      <form onSubmit={(e) => {
        e.preventDefault();
        const r = applyFoodEdit(item, f);
        if (!r.ok) return setError(r.error);
        if (!editFood(store, day, item, r.food)) return setError("Couldn't find that item. It may have changed on another device.");
        closeSheet();
        toast("Updated " + r.food.name);
      }}>
        <label class="field">
          <span class="eyebrow">Name</span>
          <input value={f.name} maxLength={80} onInput={(e) => set({ name: value(e) })} />
        </label>
        <label class="field">
          <span class="eyebrow">Meal</span>
          <select value={f.meal} onChange={(e) => set({ meal: value(e) as MealSlot })}>
            {MEALS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
          </select>
        </label>
        <Segmented label="Edit by" value={f.mode} options={[["servings", "Servings"], ["macros", "Macros"]]} onChange={(mode) => set({ mode })} />
        {f.mode === "servings" ? (
          <label class="field">
            <span class="eyebrow">Servings of this entry</span>
            <input class="mono" type="number" step="0.25" min="0" inputMode="decimal" value={f.servings} onInput={(e) => set({ servings: value(e) })} />
          </label>
        ) : (
          <>
            <div class="row gap">{field("cal", "Calories")}{field("protein", "Protein g")}</div>
            <div class="row gap">{field("carbs", "Carbs g")}{field("fat", "Fat g")}{field("fiber", "Fiber g")}</div>
          </>
        )}
        <p class="focus mono">{preview.ok ? macroLine(toMacros(preview.food)) : "—"}</p>
        {error && <p class="form-error" role="alert">{error}</p>}
        <button class="btn full" type="submit">Save changes</button>
      </form>
    </Sheet>
  );
}

const TARGET_KEYS: [keyof Targets, string][] = [["cal", "kcal"], ["p", "protein"], ["c", "carbs"], ["f", "fat"], ["fib", "fiber"]];

export function TargetsSheet() {
  const store = useStore();
  const [f, setF] = useState(() => ({
    train: { ...(store.db.settings.targets?.train || DEFAULT_TARGETS.train) },
    rest: { ...(store.db.settings.targets?.rest || DEFAULT_TARGETS.rest) },
  }));
  return (
    <Sheet title="Daily targets" sub={store.db.settings.targets ? "Custom targets are on" : "Defaults: 2,400 kcal · 200 g protein"}>
      {(["train", "rest"] as const).map((day) => (
        <div key={day}>
          <p class="eyebrow">{day === "train" ? "Training day" : "Rest day"}</p>
          <div class="targets">
            {TARGET_KEYS.map(([k, label]) => (
              <label key={k}><input class="mono" type="number" min="0" step="1" inputMode="numeric" value={f[day][k]} onInput={(e) => setF({ ...f, [day]: { ...f[day], [k]: targetValue(value(e)) } })} /><span>{label}</span></label>
            ))}
          </div>
        </div>
      ))}
      <p class="muted small">Recalibrate at week 3: losing more than 3 lb a week, add 200 kcal; less than 1 lb, cut 200. Protein is non-negotiable.</p>
      <div class="row gap">
        <button class="btn ghost" onClick={() => { store.update((db) => { db.settings.targets = null; }); closeSheet(); toast("Reset to defaults"); }}>Reset</button>
        <button class="btn grow2" onClick={() => {
          const next = { train: cleanTargets(f.train), rest: cleanTargets(f.rest) }; // never negative
          if (!next.train.cal || !next.rest.cal) return toast("Calorie targets must be more than 0");
          store.update((db) => { db.settings.targets = next; });
          closeSheet();
          toast("Targets saved");
        }}>Save</button>
      </div>
    </Sheet>
  );
}

export function RecipeSheet() {
  const store = useStore();
  const [f, setF] = useState({ name: "", servings: "1", text: "" });
  const [result, setResult] = useState<Macros | string | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useMemo(createLatest, []);
  useEffect(() => latest.cancel, []);
  /* editing the ingredients or servings makes the last result stale: it must be recalculated */
  const edit = (next: Partial<typeof f>) => {
    setF({ ...f, ...next });
    if ("text" in next || "servings" in next) { latest.cancel(); setResult(null); setBusy(false); }
  };
  const calculate = async () => {
    if (!f.text.trim()) return setResult("Add some ingredients first.");
    if (!store.connected()) return setResult("Connect cloud sync first.");
    const token = latest.start(), asked = { ...f };
    setBusy(true);
    setResult("Calculating…");
    const j = await store.api<{ items?: any[] }>("/ai/parse", { text: asked.text.trim() });
    if (!latest.isCurrent(token)) return; // a newer calculation, or an edit, superseded this one
    setBusy(false);
    if (!j?.items?.length) return setResult(j ? "Couldn't read the ingredients. Try rephrasing." : store.lastApiError === "timeout" ? "The lookup timed out. Try again." : "Lookup failed. Try again.");
    const n = Math.max(1, parseInt(asked.servings, 10) || 1);
    const sum = j.items.map(toMacros).reduce((a, x) => ({ cal: a.cal + x.cal, protein: a.protein + x.protein, carbs: a.carbs + x.carbs, fat: a.fat + x.fat, fiber: a.fiber + x.fiber }));
    setResult({ cal: sum.cal / n, protein: sum.protein / n, carbs: sum.carbs / n, fat: sum.fat / n, fiber: sum.fiber / n });
  };
  return (
    <Sheet title="New recipe">
      <div class="row gap">
        <input class="grow2" aria-label="Recipe name" placeholder="Recipe name" value={f.name} onInput={(e) => edit({ name: value(e) })} />
        <label class="field servings"><span class="eyebrow">Servings</span><input type="number" min="1" value={f.servings} onInput={(e) => edit({ servings: value(e) })} /></label>
      </div>
      <textarea rows={5} aria-label="Ingredients" placeholder="Ingredients with amounts, e.g. 2 lb 93/7 beef, 1 can black beans, 1 cup rice" value={f.text} onInput={(e) => edit({ text: value(e) })} />
      <button class="btn ghost full" disabled={busy} onClick={() => void calculate()}>{busy ? "Calculating…" : "Calculate macros"}</button>
      {result && <p class="focus mono">{typeof result === "string" ? result : "Per serving: " + macroLine(result)}</p>}
      {result && typeof result !== "string" && (
        <button class="btn full" onClick={() => {
          const name = f.name.trim().slice(0, 50);
          if (!name) return toast("Name the recipe");
          store.db.recipes.push({ name, per: result, ts: store.stamp() });
          store.save();
          closeSheet();
          toast("Recipe saved");
        }}>Save recipe</button>
      )}
    </Sheet>
  );
}

export function DigestSheet() {
  const store = useStore();
  const [stats] = useState(() => weekStats(store, today.get()));
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    if (!store.connected()) return setText("Connect cloud sync first to generate the recap.");
    void store.api<{ text?: string }>("/ai/digest", stats).then((j) => setText(j?.text ? mdlite(j.text) : "Couldn't reach the coach. Try again."));
  }, []);
  return (
    <Sheet title="Weekly recap">
      <div class="stats">
        <Stat v={stats.avgCal} l="avg kcal" />
        <Stat v={stats.avgProtein} l="avg protein" />
        <Stat v={stats.daysLogged + "/7"} l="days logged" />
        <Stat v={stats.weightChangeLb != null ? (stats.weightChangeLb > 0 ? "+" : "") + stats.weightChangeLb : "—"} l="lb change" />
      </div>
      {text === null ? <><Skeleton h={14} w="80%" /><Skeleton h={60} /></> : <p class="prewrap">{text}</p>}
    </Sheet>
  );
}
