# Onboarding (payment → closer form → agreement)

When a buyer makes their **first payment** on a high-ticket program in Whop, it shows up in the payment list behind the team link, and the closer fills in a short form. Nobody is messaged: closers open the list from the link. Submitting it writes the sale to the client's deal in GHL and moves the deal to **Won Pending Contract**, which starts the GHL workflow that sends that program's agreement. Signing the agreement is handled in GHL (Document Signed workflow).

## The workflows

| # | Where | Trigger | What happens |
|---|---|---|---|
| 1 | this app | Whop `payment.succeeded` | Stored once per payment id (Whop delivers at least once). Skipped unless `billing_reason` is a first payment and the product is a program: a product id in `programs[].whopProductIds`, else the first program whose `programs[].match` words appear in the Whop product name (line item title or label; case and spacing ignored). Unmatched payments are stored as `ignored` with the product name in the reason. A program with `requiresCloser` (Capability, also sold at checkout) only gets a form when the client had a closer call before paying. Matches the GHL contact by email and their one open/won deal in the Catalyst Pipeline. Closer = owner of the client's last closer appointment before the payment (same rule Catalyst uses for credit; only calls on closer calendars count; cancelled/invalid calls and `ghl.notClosers` users are skipped). The deal owner is only a fallback, because the onboarding handoff reassigns it. The payment becomes an open form in the list, prefilled with what matched. If something is unclear (no contact, no deal, two deals, no closer) the reason is stored and the closer picks the client on the form. A second "first payment" on a deal that already has a form is logged as `duplicate`. |
| 2 | this app | closer opens the team link | **First page: the payment list** (first payments from the last 30 days still waiting for a form, newest first, plus recent submissions) and "Add a payment yourself" (closer enters the date; the plan's up-front payment is what was collected; refused if that client already has a payment waiting). The form: payment, client (fixed when the payment matched; otherwise find them by GHL contact link, email or name), deal, closer (owner of the last closer appointment; the dropdown lists the closers from GHL, see below), program, **Total contract value** (prefilled from the deal value) and **one Payment option dropdown**: Paid in full, Financing - Klarna/Split-It/Clarity, 2 / 3 / 4 payments (the total split evenly every month; leftover cents go on the last payment, and the first payment is what Whop charged when that is within 1% of an even share), $997 deposit, Custom plan (up front, then "N x $X every week / 2 weeks / month / 2 months" rows, which must add up to the total). The option is picked from what was charged against the total (whole total = paid in full, or the financing provider already on the deal; an even share = that many payments; $997 = deposit; anything else = custom) until the closer changes it. Second parent (optional; contact Partner fields). Required: client, deal, closer, program, total, payment option. GHL Payment Type is set from the option. The preview shows the exact sentence the agreement gets. Submit puts the program tag on the contact (removing other programs' tags), writes Payment Terms, Payment Type and Partner fields, sets Cash Colected only if empty, never changes the deal owner, moves the deal to Won Pending Contract, and adds a note. |
| 3 | GHL | stage → Won Pending Contract | Branch by program tag (`programs[].tag`), Send Documents & Contracts with that program's agreement. |
| 4 | GHL | Document Signed | Deal Won, Onboarding (Josh) → Terms Signed, welcome email, invite both parents (platform TBD), → Both Have Access + Welcome Email. |
| 5 | this app | hourly cron | Retries payments whose handling failed (up to 5 tries). After that they stay in the list marked "needs a look". |
| 6 | this app | Whop dispute / refund events | Slack alert in `alerts.slackChannel`, one thread per Whop payment. A new message when the first `dispute_alert.created`, `dispute.created` / `.updated` or `resolution_center_case.created` / `.updated` (a refund request) arrives for that payment: amount, buyer, program and what they paid (from this app's stored payment), reason, status, due date, Whop ids. Everything after that on the same payment replies in the thread: the dispute that follows an alert, status changes (with the old status), the case outcome, `refund.created` / `.updated`. A refund with no thread (the team refunding on its own) doesn't post. Stored once per delivery id; a failed post is retried by the hourly cron (up to 5 tries). No one is tagged. |
| 7 | this app | 5 PM (client time) each day | Slack post in `missingForms.slackChannel` listing every new client who paid on or after `missingForms.from` and has no closer form yet (one line per client, oldest first: program, amount, paid day, closer, days waiting), tagging `missingForms.mention`. Renewals and later payments never get a form, so they never show. A client stays on the list daily until the form is submitted. Nothing posts when nothing is missing. Off until `from` (the launch day) is set. Sent by the hourly cron at or after `missingForms.hour`, once per day; a failed post is tried again the next hour. |

## Files
```
api/whop/webhook.js   Whop webhook (signature check, store, answer, process in background)
api/form/index.js     the form page (GET ?t=<signed token>)
api/form/search.js    find a client by GHL link, email or name
api/form/deals.js     a client's live deals
api/form/submit.js    save the form
api/cron/tick.js      hourly retries (payments and alerts) and the daily missing-forms post
api/alerts/test.js    posts a sample alert thread (team link token + &send=1)
lib/alerts.js         dispute / refund-request Slack alerts
lib/missing.js        end-of-day list of missing closer forms
lib/slack.js          posts to Slack (chat.postMessage)
lib/service.js        all the logic (testable with fakes)
lib/terms.js          payment plan checks and the agreement sentence (also runs in the browser)
lib/page.js           the form's HTML, CSS and script (Fig & Eagle style)
config/<client>.json  everything client-specific
db/schema.sql         created automatically on first use
scripts/preview.js    local form preview with fake data: `npm run preview`
```

## Setup

1. **Vercel**: new project from this repo, **Root Directory = `onboarding`**. Add **Neon Postgres** (sets `DATABASE_URL`).
2. **GHL token** (Settings → Private Integrations), env `GHL_PIT_FIG_N_EAGLE`: `contacts.readonly`, `contacts.write` (also covers tags), `calendars/events.readonly`, `opportunities.readonly`, `opportunities.write`, `users.readonly`. Dedicated to this app.
3. **GHL deal (opportunity) custom field**: **Payment Terms** (large text, merged into the agreement). Put its id in `config/fig-n-eagle.json` → `ghl.fields.paymentTerms`. Already wired: Payment Type, Cash Colected (deal), Partner First Name / Last Name / Email / Phone (contact, `ghl.contactFields`). The program is a contact tag, `programs[].tag` (`program-live`, `program-capability`).
4. **GHL workflows** (3 and 4 above). The agreement templates merge deal fields, which GHL only fills when the workflow starts from an opportunity trigger (stage changed). Test with "Create as Draft" first.
5. **Whop** (Developer → Webhooks): URL `https://<domain>/api/whop/webhook`, events `payment.succeeded`, `dispute_alert.created`, `dispute.created`, `dispute.updated`, `resolution_center_case.created`, `resolution_center_case.updated`, `refund.created`, `refund.updated`, and the `member:email:read` permission so emails are sent. Other events are answered and ignored. Copy the secret (`ws_...`) into `WHOP_WEBHOOK_SECRET`.
6. **Env vars**: see `.env.example`. `FORM_SECRET` and `CRON_SECRET`: long random strings.
7. **Config**: `programs[].match` are words in the Whop product name (`whopProductIds` only to pin a product that the name doesn't identify). `payment.planCounts` are the "N payments" options and `payment.planInterval` how often they are charged. `payment.financing`, `payment.deposit` and every payment type must be options of the GHL Payment Type field (`paymentTypes`); `paymentTypeByCount` maps a number of payments to one. Paid in full and Custom are always offered.
   **Closers** come from GHL, read on every page load: the team members of the calendars in `ghl.closerCalendars.groupIds` or whose name contains one of `ghl.closerCalendars.names`. Add someone to a closer calendar in GHL and they appear; `ghl.notClosers` never do. If no calendar matches, every user but `notClosers` is listed.
8. **Slack alerts**: create the app from `slack-manifest.yaml` (or by hand: in the workspace with the bot scope `chat:write`), install it, its Bot User OAuth Token (`xoxb-...`) in `SLACK_BOT_TOKEN`, and the bot invited to the channel in `alerts.slackChannel` (a private channel needs the invite). Remove `alerts` from the config to turn alerts off. The missing-forms post needs the same bot in `missingForms.slackChannel` (invite it there too).
9. **Team link**: one signed link (`/api/form?t=...`, valid 365 days) for the whole sales team; anyone holding it can open the list and submit. Keep it inside the team. Rotating `FORM_SECRET` revokes it.

## Tests
`npm test` runs everything against fakes (no network). `npm run preview` serves the form locally with fake data.
