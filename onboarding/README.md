# Onboarding (payment → closer form → agreement)

When a buyer makes their **first payment** on a high-ticket program in Whop, the closer gets a Slack DM with a link to a short form. Submitting it writes the sale to the client's deal in GHL and moves the deal to **Won Pending Contract**, which starts the GHL workflow that sends that program's agreement. Signing the agreement is handled in GHL (Document Signed workflow).

## The five workflows

| # | Where | Trigger | What happens |
|---|---|---|---|
| 1 | this app | Whop `payment.succeeded` | Stored once per payment id (Whop delivers at least once). Skipped unless `billing_reason` is a first payment and the product is in `programs[].whopProductIds`. Matches the GHL contact by email and their one open/won deal in the Catalyst Pipeline. Closer = owner of the client's last closer appointment before the payment (same rule Catalyst uses for credit; cancelled/invalid calls, `ghl.notClosers` users and, when set, calendars outside `ghl.closerCalendarIds` are skipped). The deal owner is only a fallback, because the onboarding handoff reassigns it. DMs the closer the form link. If anything is unclear (no contact, no deal, two deals, no closer, closer not in Slack) the link goes to `slack.exceptionsChannelId` (or David by DM) with the reason. A second "first payment" on a deal that already has a form is logged as `duplicate`, with no second DM. |
| 2 | this app | closer opens the link | Payment details, the matched client (or "find the client" by pasting a GHL contact link, an email, or a name), the deal, the closer, program, payment type, total, the plan (preset or custom rows "N payments of $X every …"), second parent. The preview shows the exact sentence the agreement will contain. The total must equal the rows. Every field the app can find is prefilled: client, deal, closer, program (Whop product, else the deal's Program), payment type and total (from the deal), second parent (contact Partner fields, else checkout metadata). Submit writes the deal fields, writes the second parent to the contact's Partner fields, sets Cash Colected only if empty, never changes the deal owner, sets the deal value, moves the deal to Won Pending Contract, and adds a note to the contact. |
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
8. **Config**: fill `programs[].whopProductIds` (the high-ticket products) and `programs[].presets`, e.g. `{ "label": "2 payments of $3,500", "rows": [{ "count": 2, "amount": 3500, "interval": "month" }] }`. Custom is always available.

## Tests
`npm test` runs everything against fakes (no network). `npm run preview` serves the form locally with fake data.
