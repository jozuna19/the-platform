# Apple Health data: how it gets in and how it merges

## Data flow

```
Health Auto Export / iOS Shortcut / Swift wrapper
        │  POST /health  (Authorization: Bearer APP_TOKEN)
        ▼
Worker ──► HealthStore (Durable Object, one request at a time)
                │ writes its own storage, then mirrors to
                ▼
        KV "health:john"  ──►  GET /health (app), /ai/coach, /insights
```

The Durable Object is the only writer. Readers still use KV, in the same format as before.

## Stored shape (`health:john`)

One object keyed by local date (`YYYY-MM-DD`):

| Field | Read by | Meaning |
| --- | --- | --- |
| `kcalToday` | app, coach | workout calories for the day |
| `workouts[]` | app, coach | `{id,type,kcal,min,mi,start,end,raw,ts}` (Shortcut entries have no `mi/start/end/raw`) |
| `metrics` | app, coach | `{steps,move,exerciseMin,distanceMi}` |
| `recovery` | app, coach | `{hrv,rhr,vo2,resp,walkHr,sleepHrs,sleep}` |
| `body` | app | `{weightLb,at}` (new) |
| `samples`, `rsamples` | merge only | per-timestamp readings |
| `totals`, `sleepSegs`, `kcalManual`, `dupIds` | merge only | new |
| `updated` | merge only | last write, ms |

## Accepted payloads

Both shapes work exactly as they did. The reply is still `{ "ok": true, "imported": n }`
(`n` = new workouts, or 1 for a Shortcut post). Invalid JSON still returns 500.

**Health Auto Export** `{ "data": { "workouts": [...], "metrics": [{ "name", "units", "data": [...] }] } }`

Metrics used: `step_count`, `active_energy`, `apple_exercise_time`, `walking_running_distance`,
`heart_rate_variability`, `resting_heart_rate`, `vo2_max`, `respiratory_rate`,
`walking_heart_rate_average`, `sleep_analysis`, and now `weight_body_mass` / `body_mass`.
Anything else is ignored.

The `automation-aggregation` and `automation-period` request headers are optional. They say
whether a point is a whole-day total or one reading among many.

**Shortcut** `{ "date"?, "kcalToday"?, "workout"?: { "id"?, "type"?, "kcal"?, "min"? } }` (numbers may be strings)

## Behavior: before and now

| Case | Before | Now |
| --- | --- | --- |
| Two posts at once | Both read the same KV value; one post was lost | Queued and applied one at a time |
| Daily total after hourly samples | Added together (double count) | The daily total replaces the samples |
| Late partial sync for a day older than 4 days | Replaced the day total with the partial | Stored total is kept as a floor |
| Sleep sent as individual stages | Last segment became the night | Stages are added up; overlapping sources count once |
| Second, shorter sleep summary for a night | Replaced the first | Ignored (the longest reading wins) |
| Same workout `id` re-sent | Ignored | Updated, so corrections apply |
| One session saved by two apps | Counted twice | Merged when same kind and more than half overlaps |
| `kcalToday` on a Health Auto Export push | Recomputed for every day, erasing Shortcut totals | Recomputed only for days whose workouts changed; a Shortcut total is a floor |
| Shortcut workout without `kcalToday` | `kcalToday` unchanged until the next export | `kcalToday` updated at once |
| Same Shortcut workout sent twice | Stored twice | Stored once (matched by `id`, or by type, kcal and minutes) |
| UTC (`...Z`) timestamps | Filed under the UTC date | Filed under the Atlanta date |
| Missing date | UTC today | Atlanta today |
| kJ, km, m, kg | Stored unconverted | Converted to kcal, miles, pounds |
| Weight | Dropped | Stored in `body`; a weigh-in typed in the app still wins |

## Backward compatibility

- Existing data is not migrated or rewritten. A day changes only when a post touches it,
  apart from the old cleanup of `samples` on days older than 4 days.
- All changes to the stored shape are added fields. Old app versions ignore them.
- App and Worker can be deployed in either order.
- On its first write the Durable Object adopts whatever is in KV. It also adopts a KV value
  written by anything else later (an older Worker, or a manual edit).

## Limits

- Workouts deleted in Apple Health stay here.
- Two identical Shortcut workouts on one day with no `id` collapse into one. Send an `id` to keep both.
- Switching an automation between minute and hour grouping can double count the last 4 days.
  Daily grouping does not have this problem.
- Do not use the "Since Last Sync" date range with daily grouping: it sends partial totals.
- Deleting the KV key does not reset the data, because the Durable Object still holds it.
  To reset, put `{}` in the key: `npx wrangler kv key put health:john '{}' --binding PLATFORM_STATE --remote`.

## Deploy and roll back

Deploy with `npx wrangler deploy` from `worker/`. The first deploy creates the Durable Object
from the `v1` migration in `wrangler.toml`.

Cloudflare does not allow `wrangler rollback` to a version from before a Durable Object migration.
To go back, restore the old `POST /health` handler in `src/index.js`, keep the `HealthStore`
import, export and `wrangler.toml` entries, and deploy.

## Tests

```bash
node --test worker/test/*.test.mjs
```
