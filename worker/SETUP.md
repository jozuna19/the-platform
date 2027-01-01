# The Platform — backend setup (one-time)

Run these from `~/Claude/the-platform/worker`. Rocky will drive most of it; the
two things only you can do are logging into Cloudflare and pasting your API key.

## 1. Log in to Cloudflare  (YOU — opens a browser)
```bash
cd ~/Claude/the-platform/worker
npx wrangler login
```
Create a free account if you don't have one, then approve access.

## 2. Create the KV store  (Rocky can run after you're logged in)
```bash
npx wrangler kv namespace create PLATFORM_STATE
```
Copy the printed `id` into `wrangler.toml` (replaces `REPLACE_AFTER_KV_CREATE`).

## 3. Set the secrets  (YOU paste values at the prompt — never in a file)
```bash
npx wrangler secret put ANTHROPIC_API_KEY   # paste your Anthropic key
npx wrangler secret put APP_TOKEN           # paste a long random string (Rocky will generate one)
```
The APP_TOKEN is just a password the app sends so only you can use the backend.

## 4. Deploy
```bash
npx wrangler deploy
```
Gives you a URL like `https://the-platform-api.<subdomain>.workers.dev`.
That URL + the APP_TOKEN get wired into the app.

**Releasing app build 62 or later: deploy the Worker first, then the app.** Build 62 sends a new
`X-App-Version` header with every save. An older Worker doesn't allow that header, so the browser
blocks the save and sync fails until the Worker is deployed. Data stays on the phone meanwhile.
After both are out, a phone or tab still on an older build can't save once the weekly split or a
lift day has been edited (it gets a 426). It catches up by itself after the app updates.

**Build 63 (posting to Strava): also the Worker first.** The deploy adds the `PostLedger` Durable Object
(migration `v3` in `wrangler.toml`); no new secret is needed. Without that binding the Worker posts nothing.
Posting is off until John turns it on under Settings, Strava. Tokens saved before this build count as
read-only, so the first try asks him to tap **Re-authorize Strava** and leave the upload permission ticked.
The switch stays off until that permission is there; then he turns it on. Everything else works as before.

## 5. Smoke test
```bash
TOK="<your APP_TOKEN>"
API="https://the-platform-api.<subdomain>.workers.dev"
curl -s "$API/healthz"
curl -s -X PUT "$API/state" -H "Authorization: Bearer $TOK" -H 'Content-Type: application/json' -d '{"hello":"world"}'
curl -s "$API/state" -H "Authorization: Bearer $TOK"
curl -s -X POST "$API/ai/parse" -H "Authorization: Bearer $TOK" -H 'Content-Type: application/json' -d '{"text":"8 oz chicken breast and a cup of white rice"}'
```
The last call should return structured food items with calories + protein.

## 6. Apple Health with Health Auto Export  (YOU, on the iPhone)

REST API automations need the app's Premium purchase. How the data merges is in
[HEALTH.md](HEALTH.md).

Make two automations, one with data type **Health Metrics** and one with **Workouts**.
Both use:

| Setting | Value |
| --- | --- |
| Automation type | REST API |
| URL | `https://the-platform-api.<subdomain>.workers.dev/health` |
| HTTP header | `Authorization` = `Bearer <your APP_TOKEN>` |
| Export format | JSON, Version 2 |
| Date range | Default (yesterday and today) |
| Batch requests | Off |
| Sync frequency | every 1 hour |

- **Health Metrics:** turn **Summarize Data** on, group by **Day**. Select step count, active
  energy, apple exercise time, walking + running distance, heart rate variability, resting
  heart rate, sleep analysis, VO2 max, respiratory rate, and weight & body mass.
- **Workouts:** include workout metrics, leave route data off.

Then run **Manual Upload** on each for the last 30 days. Exports only run while the phone is
unlocked, and iOS may delay them.

If you were syncing from another app (such as the Swift wrapper), turn that off so two
senders don't feed the same days.

## Security notes
- Your Anthropic key lives ONLY as a Worker secret. It is never in the repo,
  never in the app's code, never sent to your phone. The phone calls the Worker;
  the Worker calls Anthropic.
- The app stores only the APP_TOKEN + the API URL on your device.
