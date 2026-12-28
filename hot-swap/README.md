# Hot Swap

Makes sure someone is always lined up to take a closer's call when the closer can't make it, and routes the handoff in Slack.

## What it does

| When | What happens |
|---|---|
| **9 PM ET** | DMs the manager only if some of tomorrow's hours are still uncovered. Each open hour is reported **once**: the 7 AM run only mentions hours that weren't in the 9 PM message. |
| **6 PM ET, night before** | Posts tomorrow's plan with **plain names (no tags)**. Re-plans the whole week ahead (from tomorrow) from GHL availability and **puts each on-call hour on that person's calendar** as an appointment on the "Hot Swap On-Call" GHL calendar. It syncs to their Google Calendar and makes them busy, so round robin can't book them (including overnight), and posts "Tomorrow's hot-swap plan". If every hour of tomorrow is covered, the post just says **"Tomorrow is fully covered"**; otherwise it lists each hour and who has it. If any hour can't be filled, posts one **"still needs cover" board** tagging the pool **once**, with an "I'll cover" button per open hour; it's edited silently as hours fill and deleted when nothing is open. |
| **7 AM ET, morning of** | Re-checks today. Keeps everyone already assigned, fills any gaps with people who became free overnight, posts "Today's hot-swap roster" **tagging the on-call people (their one notification of the day)**, updates the board, and DMs the manager only if something is still open. |
| **"Can't make my hour"** | Removes their on-call appointment, marks the hour **NOT COVERED** on the roster, and posts an **"I'll cover"** button in the thread tagging whoever is free (or the manager if nobody is). Whoever clicks gets the hour. |
| **"Cover an hour"** | Anyone in the pool can take an hour that still needs people (up to its headcount). If their calendar shows busy (working hours, linked Google/Catalyst calendar), they get a private **"Cover it anyway"** button. A real GHL prospect call in that hour always blocks it. The hour already under way can be taken any time unless they have a call during the rest of it; its on-call appointment starts now. |
| **Hot swap request** (`/hotswap`, the global shortcut, or the roster button) | Closer picks one of their next calls. The bot tags whoever is on call that hour. **First to click "I've got it" wins**: the contact is tagged `hot-swapped` (pre-call workflows filter it out, since GHL treats the reassignment as a new booking), the appointment moves to them (so it's on their GHL and Google calendar), GHL cancels the old Zoom meeting and makes a new one with the claimer as host, and the claim message shows the new link and says whether the closer has to send it (10 minutes or less before the call) or GHL's 5-minute reminder will, the deal owner and contact owner move to them (they get the credit) and a note is added to the contact. GHL only lets calendar team members own an appointment, so if the claimer isn't on that calendar's team the appointment stays with the original closer until the call is over, and the claim message says so. **After the call** (2 hours past its start, hourly cron) the app checks every claimed swap and makes the claimer the appointment's owner, moving it to the first calendar in `ghl.transferCalendarIds` whose team includes them when needed. Payment credit and post-call notes come from those shared calendars, so a closer's own calendar isn't used. It keeps the meeting link on the record, puts the deal and contact back on the claimer if they reverted to the original closer (never if post-sale staff have them), leaves cancelled calls alone, and waits when the call was rescheduled. If it fails 3 times, or someone changed the owner by hand after the claim, it posts once in the swap's thread asking the manager and leaves it alone. The check runs once per swap; swaps claimed before it existed are never touched. The tag comes off 2 hours after the call's start, or at the next run if the after-call check just moved the appointment, unless the contact has another swapped call still ahead. No claim after 3 min (1 min if the call starts within 3 min or has already started): it escalates to the whole pool plus the manager. Hours with nobody on call go to everyone immediately. |

Every request is logged in `swap_requests` (requested, claimed, by whom, how fast, reassignment errors), which gives you the SLA data.

### How "free" is decided
For each person, the bot reads their **GHL working hours** (the user's Availability schedule; the one attached to the on-call calendar if they have several) and removes everything that makes them busy: appointments on any calendar (on-call shifts excluded) and blocked time, including Google/Outlook busy time GHL syncs in. An hour counts if they're free from the top of the hour for `coverage.minFreeMinutes` (default 45). Someone with no working hours set counts as working all day. GHL's bookable slots are not used: they carry booking-page rules (slot grid, buffers, daily caps) that don't apply to hot-swap. Planning looks `coverage.planDays` days ahead (default 7) on every run, so closers get their on-call hours before calls fill their calendars; each run re-checks the whole window and moves an hour if its closer became busy. Picking, in priority order: cover every hour someone can take (one person per hour by default; an hour is only left open when everyone free for it is already at `coverage.maxHoursPerDayLimit` hours that day, Fig & Eagle: 2; hours people volunteer for or are assigned by the manager count toward it but aren't blocked by it); nobody over `coverage.maxHoursPerDay` hours in a day (Fig & Eagle: 1) unless a second hour is needed to cover the day; share the window's hours in proportion to each closer's GHL working hours, so a part-timer gets fewer (round robin); give the spare hour to whoever had fewer on-call hours the week before; keep bookings already made; favor fewer calls that day. Within a day, hours come in blocks of up to `coverage.maxConsecutiveHours` (3) rather than flipping every hour. A rebuild keeps hours people took or were given and hours under way, and moves future auto picks only when that makes the week fairer or the person is no longer free. On-call appointments are created without notifications, so moving one doesn't ping anyone.

## Files
```
api/slack/interactions.js  buttons, modals, global shortcut
api/slack/commands.js      /hotswap
api/cron/tick.js           hourly; runs 'plan' at schedule.planHour and 'confirm' at schedule.confirmHour (local time)
lib/                       ghl, slack, db, roster planner, time zones, orchestration
config/<client>.json       everything client-specific (pool, hours, headcount, channel)
db/schema.sql              run once
scripts/preview.js         read-only dry run against live GHL
slack-manifest.yaml        Slack app definition
```

## Setup (one time)
1. **Vercel project**: import this repo, set **Root Directory = `hot-swap`**.
2. **Database**: Vercel → Storage → add **Neon Postgres** to the project (sets `DATABASE_URL`). Tables are created automatically on first use.
3. **GHL token**: in the sub-account, Settings → Private Integrations → new token with `calendars.readonly`, `calendars.write`, `calendars/events.readonly`, `calendars/events.write`, `contacts.readonly`, `contacts.write`, `opportunities.readonly`, `opportunities.write`, `users.readonly`. Use a dedicated token for this app.
4. **Slack app**: api.slack.com/apps → Create New App → From manifest → paste `slack-manifest.yaml` with your Vercel domain in place of `YOUR-DEPLOYMENT`. Install to the workspace. Invite the bot to the hot-transfer channel (`/invite @Hot Swap`).
5. **Env vars** (Vercel → Settings → Environment Variables), see `.env.example`:
   `SLACK_BOT_TOKEN`, `SLACK_SIGNING_SECRET`, `CRON_SECRET`, `GHL_PIT_FIG_N_EAGLE`, `HOT_SWAP_CLIENT=fig-n-eagle`.
6. **Config**: `config/fig-n-eagle.json` has `slack.channelId` (currently #sales-sd-hotswap, the same channel the test config uses) and Slack IDs for David and Rosaline already set. For anyone else whose GHL email isn't their Slack email, set `slackUserId`.
7. Deploy. The database tables are created automatically on first use. To run the roster now instead of waiting for the schedule, the manager types `/hotswap roster` (today) or `/hotswap plan` (tomorrow) in Slack.

## The "Hot Swap On-Call" GHL calendar
On-call shifts are appointments on a dedicated GHL calendar (`ghl.onCall.calendarId`), booked against an internal contact (`ghl.onCall.contactId`, "Hot Swap On-Call"), with notifications off. Open that calendar in GHL to see everyone's shifts. It isn't in any calendar group, so workflows filtered to specific calendars or groups don't fire. The app adds and removes team members on it automatically to match the pool.

## Who's in the pool
- **Closers, by list:** with `pool.closerCalendarGroupId: null`, only the people in `pool.include` are in the pool (each with `ghlUserId`, `availabilityCalendarId`, `slackUserId`). Fig & Eagle runs this way while closers are phased in.
- **Closers, by Slack (Fig & Eagle live):** with `pool.closerCalendarGroupId: null` the pool is exactly who the manager adds with `/hotswap add` and removes with `/hotswap remove`. On add, the app looks in `pool.calendarGroupId` for a calendar whose only team member is that person and reads their free hours from it; with none (or more than one), they count as free whenever they have no call.
- **Closers, automatically:** every active calendar in the GHL calendar group `pool.closerCalendarGroupId` (Fig & Eagle: *Family Clarity Calls*) is one closer, and their availability comes from their GHL working hours (see above). Onboarding a closer = creating their calendar in that group, which you already do. Deactivating or removing it takes them out.
- **From Slack (manager only):** `/hotswap add @name` adds anyone (e.g. a setter), matched to GHL by their Slack email; if their Slack email isn't their GHL login, use `/hotswap add @name their-ghl@email.com` ("as" optional) (also moves someone already in the pool to that Slack account); `/hotswap remove @name` takes someone out and hands their remaining hours (the whole planned week) to whoever is free right away, without moving anyone else's hours. One summary goes to the channel with the date, hour and new person for each; any hour nobody can take goes on that day's "still needs cover" board. People added without a personal calendar count as available for all coverage hours except where they have appointments. `/hotswap pool` lists everyone.
- The app keeps the Hot Swap On-Call calendar's team in sync with the pool on every roster run.
- Slack is matched to GHL by email. If someone's emails differ, map them in `pool.slackUserIds` (`{ "ghlUserId": "SlackUserId" }`).

## Slash commands
Manager commands work for `slack.manager` and anyone in `slack.admins`. Only the manager gets the uncovered-hour DMs and escalation tags.

| Command | Who | What |
|---|---|---|
| `/hotswap` | anyone | request a hot swap for one of your upcoming calls |
| `/hotswap pool` | anyone | list the pool |
| `/hotswap help` | anyone | explain commands and buttons |
| `/hotswap today` / `/hotswap tomorrow` | manager | build or refresh the roster now (edits the existing message) |
| `/hotswap add @name` / `/hotswap remove @name` | manager or admin | change the pool |
| `/hotswap insights [days]` | manager | last 7 (or N) days: % of hours fully covered and which hours run short; swaps requested/claimed/never claimed, median time to claim; who hands off, takes, picks up and releases the most |
| `/hotswap reset` → `/hotswap reset confirm` | manager, **test setup only** | wipes test on-call appointments, all appointments on the test calendars (±14 days), the app's tracked Slack messages and pending alerts, and logged activity. Keeps dates rules and pool changes. Refuses to run on a live client. |
| `/hotswap assign @name 3pm [tomorrow]` | manager | puts someone on call for an hour (refused only if they have a call then); they get a DM. On a hot-swap request, the **Manager: assign to…** picker gives the call to someone, same as if they'd claimed it. |
| `/hotswap dates` | manager | coverage exceptions: turn a date off or set custom hours (the holidays in `coverage.holidays` are already off), or set a weekly rule for a weekday (weekends). Date rules beat weekly rules, which beat the config. Changes apply immediately to every day already planned (the week ahead): on-call appointments outside the new hours are cancelled. New hours are filled right away for days already posted, otherwise at the next run. |

## Day-to-day config (`config/<client>.json`)
- `pool.include` / `pool.exclude`: permanent additions/removals in code (Slack commands are usually easier).
- `coverage.firstHour` / `lastHour`: local hours (8 → 20 means 8 AM through the 8 PM hour, i.e. 8 AM ET to 5 PM PT).
- `coverage.days`: 0 = Sunday … 6 = Saturday.
- `coverage.holidays`: holidays with no on-call, every year: `new-years-day`, `memorial-day`, `independence-day`, `labor-day`, `thanksgiving`, `christmas-day` (the day itself, not the observed weekday). Remove one from the list to cover it every year, or give one date custom hours in `/hotswap dates` to cover it once.
- `coverage.daysOff`: other dates (`YYYY-MM-DD`) with no on-call at all. A `/hotswap dates` rule with custom hours for the same date beats it.
- `coverage.maxHoursPerDay` / `maxHoursPerDayLimit`: hours per person per day to aim for / never plan past.
- `coverage.headcount`: people per hour (`byHour` overrides `default`).
- `coverage.minFreeMinutes`: how long someone must be free from the top of an hour to cover it (default 45, one call).
- `schedule.planHour` / `confirmHour`: local hours for the night-before plan and the morning confirm.
- `claim.escalateAfterMinutes`: when an unclaimed request goes to everyone. That alert also names who is free at the call time (working hours, no other call or block, on-call shifts not counted as busy; same test as the roster), or tags the manager if nobody is.

## Adding another client
Copy `config/fig-n-eagle.json` to `config/<client>.json`, fill it in, and deploy a second Vercel project from the same repo with `HOT_SWAP_CLIENT=<client>` and that client's GHL token. The code is shared; the config, token, channel and data are separate.

## Not verified yet (test before relying on it)
1. **GHL block slot by user** (`POST /calendars/events/block-slots` with `assignedUserId`, no `calendarId`) actually stops round robin on calendars A/B from booking that person in that hour.
2. **Reassignment** (`PUT /calendars/events/appointments/{id}` with `assignedUserId`, `ignoreFreeSlotValidation`) changes the owner. Check what happens to the Zoom link and the confirmation messages the prospect gets.
3. **Cron plan**: the hourly cron needs Vercel Pro or Team (Hobby allows only daily crons). It checks local time itself, so daylight saving is handled.
4. The Slack and GHL flows (request, claim, release, volunteer) are only covered by unit tests for the planner, time zones and signature checks. Run them end to end on a test appointment before going live.

## Phase 2
- Zoom Server-to-Server app: on claim, add the receiver as alternative host on the original meeting so the prospect keeps their link.
- Ghost detection from the Zoom integration: if the assigned closer hasn't joined 3 min after start, auto-create a hot swap.
