# Availability alerts

Checks each watched GHL calendar (hourly, or every 10 minutes when it needs watching) and posts to Slack when its booking availability changes status.

## What it posts

| Status | When | Message |
|---|---|---|
| Running low | Fewer than `minCalls` (6) open calls in the calendar's date range. Once low, it stays low until it reaches `clearCalls` (8) | Suggests opening one more day. If the range is already 6+ days, says it needs more closer hours instead. Posts once per range size: again right away if the range is made longer and it's still low, otherwise a reminder once every `lowReminderHours` (24). |
| Room to tighten | A range at least one day shorter would still have `clearCalls` (8) open calls | Suggests the shortest range (never below `minWindowDays`, 3) that still has 8. |
| Back in range | A calendar leaves one of the two states above **and its date range was changed since that alert** | Recovering on its own (cancellations, or a fresh day entering at midnight) is silent. |
| Long range | The range has been 6 or 7+ days for more than 48 hours | Once per stretch. Dropping below 6 days resets the clock. |
| Can't read | GHL errors on the same calendar 3 checks in a row | Once, plus one line when it clears. |

A status change has to hold for 2 checks in a row (2 hours) before it posts, so a calendar sitting right at the threshold doesn't post every hour. The very first check reports anything that isn't in range. All alerts from one run go in one Slack message. Each alert is a label and the calendar name, then `Time Slots Available` and a `Suggested` action, with an "Open calendar" button.

### How often each calendar is checked
The cron runs every 10 minutes. Each calendar is checked every `checkMinutes` (60), or every `fastCheckMinutes` (10) while it's low or turning low, and for `fastAfterChangeMinutes` (60) after its range is made longer, so a new day that fills up fast is caught within minutes.

### Posting limits (per calendar)
- **Running low** is never held back.
- **Room to tighten** and **Long range** post at most once every `tightenCooldownHours` (24).
- **Room to tighten**, **Long range** and **Back in range** never post within `cooldownHours` (12) of that calendar's last post.
- A held alert isn't dropped. It posts on the first check after the limit passes, if it's still true.
- **Can't read** isn't limited; it already posts once per outage.

### What "open call" means
For each team member on the calendar, the app asks GHL for that person's bookable start times inside the date range (`/calendars/{id}/free-slots?userId=`). GHL already applies working hours, existing appointments, blocked time, minimum notice and the date range. It then counts how many calls of the calendar's length that person could actually take without overlap, and adds everyone up. So 4 closers free at 10 AM count as 4, and a free hour of 15-minute start times counts as 1 call, not 4.

The "date range" is the calendar's `allowBookingFor` (GHL: Availability → Date range). GHL counts it in calendar days in the business timezone: "3 days" is today plus the next two dates, not 72 hours from now. So the window shrinks through the day and a fresh day enters at midnight. This app counts days the same way.

## Files
```
api/cron/check.js     hourly entry point (vercel.json)
lib/capacity.js       slot math (pure)
lib/rules.js          status changes, posting limits, long-range clock, errors (pure)
lib/slack.js          message text and webhook post
lib/run.js            one check of one business
lib/ghl.js            read-only GHL client
lib/db.js             Postgres state, table created on first use (db/schema.sql)
config/businesses.json  calendars, thresholds, links
scripts/preview.js    read-only dry run against live GHL
```

## Setup
1. **Vercel**: new project from this repo, **Root Directory = `availability`**.
2. **Database**: Vercel → Storage → connect the existing Neon store (the one Hot Swap uses) to this project. It sets `DATABASE_URL`. The table `availability_calendars` is created on first run.
3. **GHL token**: Fig & Eagle sub-account → Settings → Private Integrations → new token with `calendars.readonly` only. Set it as `GHL_PIT_FIG_N_EAGLE`.
4. **Slack webhook**: api.slack.com/apps → Create New App → From scratch → Incoming Webhooks → on → Add New Webhook to Workspace → pick the channel. Set the URL as `SLACK_WEBHOOK_URL`.
5. **`CRON_SECRET`**: any long random string.
6. Deploy. Test with `curl -H "Authorization: Bearer $CRON_SECRET" "https://<deployment>/api/cron/check?all=1"` (checks every calendar now and returns each one's status as JSON).

The 10 minute cron needs Vercel Pro (Hobby runs crons once a day).

## Changing things
- **Thresholds**: `rules` in `config/businesses.json`.
- **Another channel**: make a new webhook for it and replace `SLACK_WEBHOOK_URL`. A business can use its own channel by pointing its `webhookEnv` at a different variable.
- **Another business** (e.g. Sovereign Man): add an entry to `businesses` with its location ID, its own `tokenEnv`, and its calendars, then add that token to Vercel.
- **Button link**: `settingsUrl` per business. GHL opens a calendar's editor without changing the URL, so the button goes to the calendars list.

## Dry run
`GHL_PIT_FIG_N_EAGLE=pit-... node scripts/preview.js` prints each calendar's status, open calls per day and suggestion. It posts nothing and saves nothing.

## Tests
`npm test`
