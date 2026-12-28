import { openSheet, toast, today, useStore, viewing } from "../data/app";
import { addDays, niceDate } from "../domain/dates";
import { addFoods, burnedOn, dayType, foodOn, foodStreak, MEALS, mealOf, recentFoods, STAPLES, targetsFor, totals } from "../domain/food";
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

function FoodLog({ day }: { day: string }) {
  const store = useStore();
  const list = foodOn(store.db, day);
  const move = (item: Food, meal: MealSlot) => store.update((db) => {
    const i = (db.food[day] || []).indexOf(item);
    if (i >= 0) db.food[day][i] = { ...item, meal };
  });
  const copyYesterday = () => {
    const src = foodOn(store.db, addDays(day, -1));
    if (!src.length) return toast("Nothing logged the day before");
    addFoods(store, day, src.map((x) => ({ ...x, meal: undefined })), "copy");
    toast("Copied " + src.length + " items from yesterday");
  };
  return (
    <Card title="Food log" right={<button class="link" onClick={() => openSheet("digest")}>weekly recap</button>}>
      {MEALS.map(([slot, name]) => {
        const items = list.filter((x) => mealOf(x) === slot);
        if (!items.length) return null;
        const sum = totals(items);
        return (
          <div key={slot} class="meal">
            <p class="row between"><span class="eyebrow">{name}</span><span class="mono small muted">{Math.round(sum.cal)} kcal · {Math.round(sum.p)}g P</span></p>
            {items.map((x, i) => (
              <div class="foodrow" key={(x.ts || 0) + x.name + i}>
                <span class="grow"><b>{x.name}</b><small class="mono">{x.amt ? x.amt + " · " : ""}{Math.round(x.carbs || 0)}C {Math.round(x.fat || 0)}F</small></span>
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
      <div class="row gap wrap">
        <button class="btn ghost" onClick={copyYesterday}>Copy yesterday</button>
        <button class="btn ghost" onClick={() => (list.length ? openSheet("savemeal", { day }) : toast("Log some food first"))}>Save as meal</button>
      </div>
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
        <div class="tiles">{STAPLES.map((s) => <button key={s.n} class="tile" onClick={() => openSheet("amount", { staple: s, day })}><b>{s.n}</b><small>{s.note}</small></button>)}</div>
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
        {streak >= 2 && <p class="muted small center"><span class="mono">{streak}</span>-day logging streak</p>}
      </div>
      <div class="col">
        <QuickFoods day={day} />
        <FoodLog day={day} />
      </div>
    </div>
  );
}
