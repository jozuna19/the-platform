import { useState } from "preact/hooks";
import { openSheet, toast, today, useStore, viewing } from "../data/app";
import { niceDate } from "../domain/dates";
import {
  addFoods, burnedOn, copyMealFromYesterday, dayType, foodOn, foodStreak, gapCost, MEALS, mealItems, moveFood, proteinGap, recentFoods, STAPLES, stapleFood,
  targetsFor, totals,
} from "../domain/food";
import { planFor } from "../domain/run";
import type { Food, MealSlot } from "../data/types";
import { useAtom } from "../ui/atom";
import { Icon } from "../ui/icons";
import { Card, Segmented } from "../ui/kit";
import { WeekStrip } from "../ui/WeekStrip";
import { Progress } from "./shared";

export function dayBudget(store: ReturnType<typeof useStore>, k: string) {
  const db = store.db;
  const type = dayType(db, k, planFor(db, k));
  const target = targetsFor(db, type), burned = burnedOn(store.health, k), eaten = totals(foodOn(db, k));
  const calTarget = target.cal + (db.settings.eatBack ? burned : 0);
  return { type, target, burned, eaten, calTarget, left: calTarget - Math.round(eaten.cal) };
}

function Macros({ day }: { day: string }) {
  const store = useStore();
  const { type, target, burned, eaten, calTarget, left } = dayBudget(store, day);
  const net = !!store.db.settings.netCarbs, eatBack = !!store.db.settings.eatBack;
  const workouts = store.health[day]?.workouts || [];
  const toggle = (key: "eatBack" | "netCarbs") => store.update((db) => { db.settings[key] = !db.settings[key]; });
  return (
    <Card brackets title={niceDate(day, { weekday: "long", month: "short", day: "numeric" })} right={<button class="link" onClick={() => openSheet("targets")}>targets</button>}>
      <Segmented label="Day type" value={type} options={[["train", "Training day"], ["rest", "Rest day"]]} onChange={(v) => store.update((db) => { db.dtype[day] = v; })} />
      <div class="fuel-head">
        <div><p class="bignum mono" data-tone={left < 0 ? "over" : undefined}>{Math.abs(left)}</p><span class="eyebrow">kcal {left < 0 ? "over" : "left"}</span></div>
        <div><p class="bignum mono" data-tone="cyan">{Math.max(0, Math.round(target.p - eaten.p))}</p><span class="eyebrow">g protein left</span></div>
      </div>
      <Progress label="Calories" value={eaten.cal} target={calTarget} unit="kcal" tone="ember" />
      <Progress label="Protein" value={eaten.p} target={target.p} unit="g" tone="emerald" />
      <Progress label={net ? "Net carbs" : "Carbs"} value={net ? Math.max(0, eaten.c - eaten.fib) : eaten.c} target={net ? Math.max(0, target.c - target.fib) : target.c} unit="g" tone="cyan" />
      <Progress label="Fat" value={eaten.f} target={target.f} unit="g" tone="cyan" />
      <Progress label="Fiber" value={eaten.fib} target={target.fib} unit="g" tone="emerald" />
      <div class="exercise-line">
        <p><b class="mono">{burned}</b> <span class="muted small">kcal burned · Apple Health{!eatBack && burned ? " · " + burned + " available if you eat back" : ""}</span></p>
        <div class="row gap wrap">
          <label class="check"><input type="checkbox" checked={eatBack} onChange={() => toggle("eatBack")} /> add to budget</label>
          <label class="check"><input type="checkbox" checked={net} onChange={() => toggle("netCarbs")} /> net carbs</label>
        </div>
        {workouts.length > 0 && <ul class="kv">{workouts.map((w, i) => <li key={i}><span>{w.type}{w.min ? " · " + w.min + " min" : ""}</span><b class="mono">{w.kcal} kcal</b></li>)}</ul>}
      </div>
    </Card>
  );
}

/* Close the protein gap: grams left to John's floor and two or three one-tap staples that fit the calories left. */
function ProteinGap({ day }: { day: string }) {
  const store = useStore();
  const { left: calLeft } = dayBudget(store, day);
  const gap = proteinGap(store.db, day, calLeft);
  if (!gap) return null;
  return (
    <Card title="Close the protein gap" class="gap-card" accent="cyan">
      <p class="gap-left"><b class="mono">{gap.left} g</b> protein left <span class="muted small">· floor {gap.floor} g{calLeft <= 0 ? " · calories are already spent" : " · " + calLeft + " kcal left"}</span></p>
      <div class="gap-picks">
        {gap.picks.map((x) => (
          <button key={x.staple.n} class="gap-pick" data-fits={x.fits || undefined} onClick={() => {
            addFoods(store, day, [stapleFood(x.staple)], "gap");
            toast("Logged " + x.staple.n + " · +" + x.protein + "g protein");
          }}>
            <b>{x.staple.n}</b>
            <small class="mono">+{x.protein}g P · {x.cal} kcal{x.fits ? "" : " · " + gapCost(x)}</small>
          </button>
        ))}
      </div>
    </Card>
  );
}

function FoodLog({ day }: { day: string }) {
  const store = useStore();
  const list = foodOn(store.db, day);
  /* inline, per-slot messages (a toast disappears; this stays until the next action) */
  const [notes, setNotes] = useState<{ day: string; by: Partial<Record<MealSlot, string>> }>({ day, by: {} });
  const noteFor = (slot: MealSlot) => (notes.day === day ? notes.by[slot] : undefined);
  const say = (slot: MealSlot, text: string | undefined) => setNotes((n) => ({ day, by: { ...(n.day === day ? n.by : {}), [slot]: text } }));
  const move = (item: Food, meal: MealSlot) => { if (!moveFood(store, day, item, meal)) toast("Couldn't find that item. It may have changed on another device."); };
  const copy = (slot: MealSlot, name: string) => {
    const n = copyMealFromYesterday(store, day, slot);
    say(slot, n ? undefined : "Nothing logged in " + name + " yesterday.");
    if (n) toast("Copied " + n + " item" + (n === 1 ? "" : "s") + " into " + name);
  };
  const saveMeal = (slot: MealSlot, name: string) => {
    if (!mealItems(list, slot).length) return say(slot, "Nothing in " + name + " to save yet.");
    say(slot, undefined);
    openSheet("savemeal", { day, slot });
  };
  return (
    <Card title="Food log" right={<button class="link" onClick={() => openSheet("digest")}>weekly recap</button>}>
      {MEALS.map(([slot, name]) => {
        const items = mealItems(list, slot);
        const sum = totals(items), note = noteFor(slot);
        return (
          <div key={slot} class="meal" data-empty={!items.length || undefined}>
            <div class="meal-head">
              <span class="eyebrow">{name}</span>
              {items.length > 0 && <span class="mono small muted">{Math.round(sum.cal)} kcal · {Math.round(sum.p)}g P</span>}
              <span class="meal-actions">
                <button class="link" onClick={() => copy(slot, name)} aria-label={"Copy yesterday's " + name}>copy yesterday</button>
                <button class="link" onClick={() => saveMeal(slot, name)} aria-label={"Save " + name + " as a meal"}>save</button>
              </span>
            </div>
            {note && <p class="meal-note" role="status">{note}</p>}
            {items.map((x, i) => (
              <div class="foodrow" key={(x.ts || 0) + x.name + i}>
                <button class="grow food-open" aria-label={"Edit " + x.name} onClick={() => openSheet("foodedit", { day, item: x })}>
                  <b>{x.name}</b><small class="mono">{x.amt ? x.amt + " · " : ""}{Math.round(x.carbs || 0)}C {Math.round(x.fat || 0)}F</small>
                </button>
                <span class="mono end">{Math.round(x.cal)}<small>{Math.round(x.protein)}p</small></span>
                <select aria-label={"Meal for " + x.name} value={slot} onChange={(e) => move(x, (e.target as HTMLSelectElement).value as MealSlot)}>
                  {MEALS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                </select>
                <button class="iconbtn sm" aria-label={"Remove " + x.name} onClick={() => store.remove("food." + day, (db) => db.food[day], x)}><Icon name="x" size={14} /></button>
              </div>
            ))}
          </div>
        );
      })}
      {!list.length && <p class="empty">Nothing logged. Tap a staple, or talk it in.</p>}
    </Card>
  );
}

function QuickFoods({ day }: { day: string }) {
  const store = useStore();
  const recent = recentFoods(store.db, day);
  const meals = store.db.meals, recipes = store.db.recipes;
  return (
    <>
      <Card title="Add food">
        <div class="row gap">
          <button class="btn grow2" onClick={() => openSheet("aifood", { day })}><Icon name="mic" size={16} />Talk or type it</button>
          <button class="btn ghost" onClick={() => openSheet("quickadd", { day })}>Quick add</button>
        </div>
        <p class="eyebrow">Staples</p>
        <div class="tiles">{STAPLES.map((s) => (
          <button key={s.n} class="tile" onClick={() => openSheet("amount", { staple: s, day })}>
            <b>{s.n}</b><small class="tile-serving" title={s.serving}>{s.serving}</small><small class="mono">{s.per.cal} kcal · {s.per.p}g P</small>
          </button>
        ))}</div>
        {recent.length > 0 && (
          <>
            <p class="eyebrow">Recent</p>
            <div class="chips">{recent.map((x) => <button key={x.name + x.amt} class="chip" onClick={() => { addFoods(store, day, [{ ...x, meal: undefined }], "recent"); toast("Logged " + x.name); }}>{x.name} <span class="muted mono">{Math.round(x.protein)}p</span></button>)}</div>
          </>
        )}
      </Card>
      {meals.length > 0 && (
        <Card title="Saved meals">
          {meals.map((m, i) => {
            const sum = totals(m.items);
            return (
              <div class="foodrow" key={m.name + i}>
                <span class="grow"><b>{m.name}</b><small class="mono">{m.items.length} items · {Math.round(sum.cal)} kcal · {Math.round(sum.p)}g P</small></span>
                <button class="btn ghost" onClick={() => { addFoods(store, day, m.items.map((x) => ({ ...x, meal: undefined })), "meal"); toast("Logged " + m.name); }}>Log</button>
                <button class="iconbtn sm" aria-label={"Delete " + m.name} onClick={() => { store.remove("meals", (db) => db.meals, m); toast("Meal deleted"); }}><Icon name="x" size={14} /></button>
              </div>
            );
          })}
        </Card>
      )}
      <Card title="Recipe box" right={<button class="link" onClick={() => openSheet("recipe", { day })}>new</button>}>
        {recipes.map((r, i) => (
          <div class="foodrow" key={r.name + i}>
            <span class="grow"><b>{r.name}</b><small class="mono">per serving · {Math.round(r.per.cal)} kcal · {Math.round(r.per.protein)}g P · {Math.round(r.per.carbs)}C {Math.round(r.per.fat)}F</small></span>
            <button class="btn ghost" onClick={() => { addFoods(store, day, [{ name: r.name + " (1 serving)", ...r.per }], "recipe"); toast("Logged " + r.name); }}>Log</button>
            <button class="iconbtn sm" aria-label={"Delete " + r.name} onClick={() => { store.remove("recipes", (db) => db.recipes, r); toast("Recipe deleted"); }}><Icon name="x" size={14} /></button>
          </div>
        ))}
        {!recipes.length && <p class="empty">Save a recipe once, log it in one tap after.</p>}
      </Card>
    </>
  );
}

export function Fuel() {
  const store = useStore();
  const day = useAtom(viewing);
  const streak = foodStreak(store.db, today.get());
  return (
    <div class="view view-fuel">
      <div class="col">
        <WeekStrip />
        <Macros day={day} />
        <ProteinGap day={day} />
        {streak >= 2 && <p class="muted small center"><span class="mono">{streak}</span>-day logging streak</p>}
      </div>
      <div class="col">
        <QuickFoods day={day} />
        <FoodLog day={day} />
      </div>
    </div>
  );
}
