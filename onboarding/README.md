# Onboarding (payment → closer form → agreement)

When a buyer makes their **first payment** on a high-ticket program in Whop, it shows up in the payment list behind the team link, and the closer fills in a short form. Nobody is messaged: closers open the list from the link. Submitting it writes the sale to the client's deal in GHL and moves the deal to **Won Pending Contract**, which starts the GHL workflow that sends that program's agreement. Signing the agreement is handled in GHL (Document Signed workflow).

## The workflows

| # | Where | Trigger | What happens |
|---|---|---|---|
| 1 | this app | Whop `payment.succeeded` | Stored once per payment id (Whop delivers at least once). Skipped unless `billing_reason` is a first payment and the product is in `programs[].whopProductIds`. Matches the GHL contact by email and their one open/won deal in the Catalyst Pipeline. Closer = owner of the client's last closer appointment before the payment (same rule Catalyst uses for credit; cancelled/invalid calls, `ghl.notClosers` users and, when set, calendars outside `ghl.closerCalendarIds` are skipped). The deal owner is only a fallback, because the onboarding handoff reassigns it. The payment becomes an open form in the list, prefilled with what matched. If something is unclear (no contact, no deal, two deals, no closer) the reason is stored and the closer picks the client on the form. A second "first payment" on a deal that already has a form is logged as `duplicate`. |
| 2 | this app | closer opens the team link | **First page: the payment list** (first payments from the last 30 days still waiting for a form, newest first, plus recent submissions) and "Add a payment yourself" (closer enters the date; the plan's up-front payment is what was collected; refused if that client already has a payment waiting). The form: payment, client (fixed when the payment matched; otherwise find them by GHL contact link, email or name), deal, closer (owner of the last closer appointment), program, **one Payment option dropdown** (PIF presets, PIF (other amount), Financing - Klarna/Split-It/Clarity, plans as "2 x $3,500", $997 deposit, Custom plan: up front, then "N x $X every week / 2 weeks / month / 2 months" rows), second parent (optional; contact Partner fields). Required: client, deal, closer, program, payment option. GHL Payment Type is set from the option. The preview shows the exact sentence the agreement gets. Submit puts the program tag on the contact (removing other programs' tags), writes Payment Terms, Payment Type and Partner fields, sets Cash Colected only if empty, never changes the deal owner, moves the deal to Won Pending Contract, and adds a note. |
| 3 | GHL | stage → Won Pending Contract | Branch by program tag (`programs[].tag`), Send Documents & Contracts with that program's agreement. |
| 4 | GHL | Document Signed | Deal Won, Onboarding (Josh) → Terms Signed, welcome email, invite both parents (platform TBD), → Both Have Access + Welcome Email. |
| 5 | this app | hourly cron | Retries payments whose handling failed (up to 5 tries). After that they stay in the list marked "needs a look". |

## Files
```
api/whop/webhook.js   Whop webhook (signature check, store, answer, process in background)
api/form/index.js     the form page (GET ?t=<signed token>)
api/form/search.js    find a client by GHL link, email or name
api/form/deals.js     a client's live deals
api/form/submit.js    save the form
api/cron/tick.js      hourly retries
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
5. **Whop** (Developer → Webhooks): URL `https://<domain>/api/whop/webhook`, event `payment.succeeded`, and the `member:email:read` permission so `customer_email` is sent. Copy the secret (`ws_...`) into `WHOP_WEBHOOK_SECRET`.
6. **Env vars**: see `.env.example`. `FORM_SECRET` and `CRON_SECRET`: long random strings.
7. **Config**: fill `programs[].whopProductIds` (the high-ticket products) and `programs[].presets`, e.g. `{ "rows": [{ "count": 2, "amount": 3500, "interval": "month" }] }` (label defaults to "2 x $3,500"; `paymentType` defaults from `payment.paymentTypeByCount`). `payment.financing`, `payment.deposit` and every payment type must be options of the GHL Payment Type field (`paymentTypes`). Paid in full and Custom are always offered.
8. **Team link**: one signed link (`/api/form?t=...`, valid 365 days) for the whole sales team; anyone holding it can open the list and submit. Keep it inside the team. Rotating `FORM_SECRET` revokes it.

## Tests
`npm test` runs everything against fakes (no network). `npm run preview` serves the form locally with fake data.
