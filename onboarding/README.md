# Onboarding (payment → closer form → agreement)

When a buyer makes their **first payment** on a high-ticket program in Whop, the closer gets a Slack DM with a link to a short form. Submitting it writes the sale to the client's deal in GHL and moves the deal to **Won Pending Contract**, which starts the GHL workflow that sends that program's agreement. Signing the agreement is handled in GHL (Document Signed workflow).

## The five workflows

| # | Where | Trigger | What happens |
|---|---|---|---|
| 1 | this app | Whop `payment.succeeded` | Stored once per payment id (Whop delivers at least once). Skipped unless `billing_reason` is a first payment and the product is in `programs[].whopProductIds`. Matches the GHL contact by email and their one open/won deal in the Catalyst Pipeline. Closer = owner of the client's last closer appointment before the payment (same rule Catalyst uses for credit; cancelled/invalid calls, `ghl.notClosers` users and, when set, calendars outside `ghl.closerCalendarIds` are skipped). The deal owner is only a fallback, because the onboarding handoff reassigns it. DMs the closer the form link. If anything is unclear (no contact, no deal, two deals, no closer, closer not in Slack) the link goes to `slack.exceptionsChannelId` (or David by DM) with the reason. A second "first payment" on a deal that already has a form is logged as `duplicate`, with no second DM. |
| 2 | this app | closer opens the link | **First page: the payment list** (first payments from the last 30 days still waiting for a form, newest first, plus recent submissions) and "Payment not listed? Fill in the form without it" (closer enters the date; the plan's up-front payment is what was collected; refused if that client already has a payment waiting). The DM link opens the list with that payment's form. The form: payment, client (fixed when the payment matched; otherwise find them by GHL contact link, email or name), deal, closer (owner of the last closer appointment), program, **one Payment option dropdown** (PIF presets, PIF (other amount), Financing - Klarna/Split-It/Clarity, plans as "2 x $3,500", $997 deposit, Custom plan: up front, then "N x $X every week / 2 weeks / month / 2 months" rows), second parent (optional; contact Partner fields). Required: client, deal, closer, program, payment option. GHL Payment Type is set from the option. The preview shows the exact sentence the agreement gets. Submit writes the deal fields and Partner fields, sets Cash Colected only if empty, never changes the deal owner, moves the deal to Won Pending Contract, and adds a note. |
| 3 | GHL | stage → Won Pending Contract | Branch by **Program** field, Send Documents & Contracts with that program's agreement. |
| 4 | GHL | Document Signed | Deal Won, Onboarding (Josh) → Terms Signed, welcome email, invite both parents (platform TBD), → Both Have Access + Welcome Email. |
| 5 | this app | hourly cron | Retries payments that failed (up to 5 tries, then DMs David). One reminder to the closer after `nudge.afterWorkingHours` business hours. One DM to David if still open at the end of the next business day. Nothing after that. |

## Files
```
api/whop/webhook.js   Whop webhook (signature check, store, answer, process in background)
api/form/index.js     the form page (GET ?t=<signed token>)
api/form/search.js    find a client by GHL link, email or name
api/form/deals.js     a client's live deals
api/form/submit.js    save the form
api/cron/tick.js      hourly retries and reminders
lib/service.js        all the logic (testable with fakes)
lib/terms.js          payment plan checks and the agreement sentence (also runs in the browser)
lib/page.js           the form's HTML, CSS and script (Fig & Eagle style)
config/<client>.json  everything client-specific
db/schema.sql         created automatically on first use
scripts/preview.js    local form preview with fake data: `npm run preview`
```

## Setup

1. **Vercel**: new project from this repo, **Root Directory = `onboarding`**. Add **Neon Postgres** (sets `DATABASE_URL`).
2. **GHL token** (Settings → Private Integrations): `contacts.readonly`, `contacts.write`, `calendars/events.readonly`, `opportunities.readonly`, `opportunities.write`, `users.readonly`. Dedicated to this app.
3. **GHL deal (opportunity) custom fields**: create these and put their ids in `config/fig-n-eagle.json` → `ghl.fields`. `program` and `paymentTerms` are required; the rest are skipped while their id is `null`.
   | key | name | type |
   |---|---|---|
   | program | Program | Text |
   | paymentTerms | Payment Terms | Large text (merged into the agreement) |
   | paymentPlan | Payment Plan (JSON) | Large text |
   | totalInvestment | Total Investment | Monetary |
   | formLink | Closer Form Link | Text |
   Existing fields already wired: Payment Type, Cash Colected (deal), Partner First Name / Last Name / Email / Phone (contact, `ghl.contactFields`).
4. **GHL workflows** (3 and 4 above). The agreement templates merge deal fields, which GHL only fills when the workflow starts from an opportunity trigger (stage changed). Test with "Create as Draft" first.
5. **Whop** (Developer → Webhooks): URL `https://<domain>/api/whop/webhook`, event `payment.succeeded`, and the `member:email:read` permission so `customer_email` is sent. Copy the secret (`ws_...`) into `WHOP_WEBHOOK_SECRET`.
6. **Slack app**: bot scopes `chat:write`, `im:write`, `users:read`, `users:read.email`. No interactivity needed. Invite the bot to the exceptions channel and set `slack.exceptionsChannelId`. Anyone whose Slack email isn't their GHL email goes in `slack.slackUserIds` (`{ "ghlUserId": "SlackUserId" }`).
7. **Env vars**: see `.env.example`. `FORM_SECRET` and `CRON_SECRET`: long random strings. `APP_BASE_URL`: the production domain (form links use it).
8. **Config**: fill `programs[].whopProductIds` (the high-ticket products) and `programs[].presets`, e.g. `{ "rows": [{ "count": 2, "amount": 3500, "interval": "month" }] }` (label defaults to "2 x $3,500"; `paymentType` defaults from `payment.paymentTypeByCount`). `payment.financing`, `payment.deposit` and every payment type must be options of the GHL Payment Type field (`paymentTypes`). Paid in full and Custom are always offered.
9. **Team link**: every form link is the same signed team link (`/api/form?t=...`, valid 365 days); anyone holding it can open the list and submit. Share it only in Slack. Rotating `FORM_SECRET` revokes it.

## Tests
`npm test` runs everything against fakes (no network). `npm run preview` serves the form locally with fake data.
