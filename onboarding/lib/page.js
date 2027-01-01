// Server-rendered closer form. Styled after learn.figandeagle.com (Plus Jakarta Sans, navy text,
// teal actions). The page's own script reuses lib/terms.js, so the preview the closer sees is
// exactly the sentence that goes into the agreement.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { money } from './terms.js';

const TERMS_JS = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'terms.js'), 'utf8')
  .replace(/^export /gm, '');

const LOGO = 'https://assets.cdn.filesafe.space/TFjAchoN7yuxbz4BUdqd/media/68325efc1dff7afc4a736898.svg';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// JSON that is safe inside <script type="application/json">.
const safeJson = (v) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;700&display=swap');
:root {
  --bg:#fafafa; --surface:#ffffff; --surface-2:#f1f9ff;
  --text:#152741; --heading:#0e182c; --muted:#4a5a72; --subtle:#6b7a90;
  --hairline:rgba(21,39,65,.12); --hairline-strong:rgba(21,39,65,.26);
  --accent:#1f797b; --accent-hover:#2c7b7a; --accent-soft:rgba(31,121,123,.10); --on-accent:#ffffff;
  --bad:#b04636; --bad-soft:rgba(176,70,54,.08); --warn:#97681c; --warn-soft:rgba(151,104,28,.08);
  --radius:10px; --radius-sm:6px;
  --font:"Plus Jakarta Sans",ui-sans-serif,system-ui,-apple-system,sans-serif;
}
* { box-sizing:border-box; }
body { margin:0; background:var(--bg); color:var(--text); font:15px/1.6 var(--font); }
.wrap { max-width:760px; margin:0 auto; padding:32px 20px 72px; }
header { display:flex; align-items:center; gap:16px; margin-bottom:24px; }
header img { height:44px; width:auto; }
h1 { font-size:28px; line-height:1.15; font-weight:700; color:var(--heading); margin:0; }
.lede { color:var(--muted); margin:4px 0 0; }
.card { background:var(--surface); border:1px solid var(--hairline); border-radius:var(--radius); padding:24px; margin-bottom:16px; }
.card h2 { font-size:17px; font-weight:700; color:var(--heading); margin:0 0 16px; }
.eyebrow { font-size:12px; font-weight:500; letter-spacing:.12em; text-transform:uppercase; color:var(--subtle); margin:0 0 4px; }
.grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:12px 16px; }
.kv .k { font-size:12px; color:var(--subtle); text-transform:uppercase; letter-spacing:.08em; }
.kv .v { font-weight:500; }
a { color:var(--accent); font-weight:500; }
label { display:block; font-size:13px; font-weight:500; color:var(--muted); margin:0 0 6px; }
input, select { width:100%; font:inherit; color:var(--text); background:var(--surface); border:1px solid var(--hairline-strong); border-radius:var(--radius-sm); padding:10px 12px; }
input:focus, select:focus { outline:2px solid var(--accent-soft); border-color:var(--accent); }
input[disabled], select[disabled] { background:var(--bg); color:var(--subtle); }
.field { margin-bottom:16px; }
.num { font-variant-numeric:tabular-nums; }
button { font:inherit; font-weight:700; border-radius:var(--radius); padding:10px 18px; cursor:pointer; border:1px solid transparent; transition:background .18s, border-color .18s; }
.primary { background:var(--accent); color:var(--on-accent); }
.primary:hover { background:var(--accent-hover); }
.primary[disabled] { opacity:.5; cursor:not-allowed; }
.ghost { background:transparent; color:var(--text); border-color:var(--hairline-strong); }
.ghost:hover { border-color:var(--accent); color:var(--accent); }
.link { background:none; border:none; padding:0; color:var(--accent); font-weight:500; text-decoration:underline; }
.picked { border:1px solid var(--accent); background:var(--accent-soft); border-radius:var(--radius-sm); padding:12px 14px; }
.option { display:block; width:100%; text-align:left; font-weight:500; background:var(--surface); border:1px solid var(--hairline); border-radius:var(--radius-sm); padding:10px 14px; margin-bottom:8px; }
.option:hover { border-color:var(--accent); }
.option small { display:block; font-weight:400; color:var(--subtle); }
.preview { background:var(--surface-2); border:1px solid var(--hairline); border-radius:var(--radius-sm); padding:14px 16px; }
.msg { border-radius:var(--radius-sm); padding:10px 14px; margin:12px 0 0; font-size:14px; }
.msg.bad { background:var(--bad-soft); color:var(--bad); }
.msg.warn { background:var(--warn-soft); color:var(--warn); }
.msg ul { margin:0; padding-left:18px; }
.hint { font-size:13px; color:var(--subtle); margin:6px 0 0; }
.actions { display:flex; gap:12px; align-items:center; }
.back { display:inline-block; margin:-8px 0 16px; font-size:14px; }
.pay { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:4px 16px; align-items:center; text-decoration:none; color:var(--text); background:var(--surface); border:1px solid var(--hairline); border-radius:var(--radius-sm); padding:12px 16px; margin-bottom:8px; }
.pay:hover { border-color:var(--accent); }
.pay strong { font-weight:700; }
.pay .amt { font-weight:700; text-align:right; font-variant-numeric:tabular-nums; }
.pay small { color:var(--subtle); font-size:13px; }
.pay.done { opacity:.7; }
.tag { display:inline-block; font-size:12px; font-weight:500; border-radius:999px; padding:1px 8px; margin-left:6px; background:var(--warn-soft); color:var(--warn); }
.summary { font-weight:700; font-size:17px; color:var(--heading); }
.prow { display:grid; grid-template-columns:90px minmax(0,1fr) minmax(0,1.2fr) 36px; gap:8px; align-items:end; margin-bottom:8px; }
.prow .x { padding:10px 0; width:36px; }
.prow .fixed { padding:10px 0; font-weight:500; }
@media (max-width:560px) { .prow { grid-template-columns:70px minmax(0,1fr) 36px; } .prow .iv { grid-column:1 / 3; } }
`;

function shell(title, body, script = '') {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head><body><div class="wrap">
<header><img src="${LOGO}" alt="Fig &amp; Eagle"><div><h1>${esc(title)}</h1></div></header>
${body}
</div>${script}</body></html>`;
}

export function renderMessage(title, text) {
  return shell(title, `<div class="card"><p>${esc(text)}</p></div>`);
}

const fmt = (iso, timeZone) => (iso ? new Intl.DateTimeFormat('en-US', { timeZone, month: 'short', day: 'numeric' }).format(new Date(iso)) : '');

// First page: which payment is this form for?
export function renderHome({ open, deposits = [], done }, { token, timeZone }) {
  const link = (id) => `/api/form?t=${encodeURIComponent(token)}&p=${encodeURIComponent(id)}`;
  const right = (x) => (x.status === 'deposit' ? `deposit paid ${fmt(x.paidAt, timeZone)}` : x.balance ? `balance paid ${fmt(x.paidAt, timeZone)}` : x.manual ? 'no payment on file' : `paid ${fmt(x.paidAt, timeZone)}`);
  const item = (x, isDone) => `<a class="pay${isDone ? ' done' : ''}" href="${esc(link(x.id))}">
  <div><strong>${esc(x.name || x.email || 'Unknown buyer')}</strong>${x.status === 'error' ? '<span class="tag">needs a look</span>' : ''}${x.spouseTodo ? '<span class="tag">second parent not invited</span>' : ''}
  <br><small>${esc([x.program, x.email, isDone ? `submitted ${fmt(x.submittedAt, timeZone)}` : (x.closer ? `closer ${x.closer}` : 'no closer matched')].filter(Boolean).join(' · '))}</small></div>
  <div class="amt">${esc(x.amountCents == null ? '' : money(x.amountCents))}<br><small>${esc(right(x))}</small></div></a>`;
  const body = `
<p class="lede" style="margin:-12px 0 24px">Select one of these recent payments, or add one yourself.</p>
<div class="card"><h2>Recent payments</h2>
${open.length ? open.map((x) => item(x, false)).join('') : '<p class="hint">No payments waiting.</p>'}
<div style="margin-top:16px"><a class="ghost" style="display:inline-block;text-decoration:none;border-radius:10px;padding:10px 18px;border:1px solid var(--hairline-strong)" href="${esc(link('new'))}">Add a payment yourself</a></div></div>
${deposits.length ? `<div class="card"><h2>Deposits waiting for the balance</h2>
<p class="hint" style="margin:-8px 0 16px">No agreement has gone out for these. When the balance is paid, open the client here and submit again, even if the payment isn't showing.</p>${deposits.map((x) => item(x, false)).join('')}</div>` : ''}
${done.length ? `<div class="card"><h2>Recently submitted</h2>${done.map((x) => item(x, true)).join('')}</div>` : ''}`;
  return shell('Closer form', body);
}

export function renderForm(state, { token, paymentId, timeZone }) {
  const body = `
<a class="back" href="/api/form?t=${esc(encodeURIComponent(token))}">&larr; All payments</a>
<p class="lede" style="margin:-4px 0 24px">${state.deposit ? 'The deposit is already recorded. Confirm the balance so the agreement can go out.' : "Confirm the sale. Everything here is written to the client's deal in GHL."}</p>
<div id="app"></div>
<script type="application/json" id="state">${safeJson({ ...state, token, paymentId, timeZone })}</script>`;
  return shell('Closer form', body, `<script>${TERMS_JS}\n${CLIENT_JS}</script>`);
}

// Runs in the browser. Plain DOM, no framework.
const CLIENT_JS = String.raw`
(function () {
  const S = JSON.parse(document.getElementById('state').textContent);
  const app = document.getElementById('app');
  const api = (p, opts) => fetch(p + (p.includes('?') ? '&' : '?') + 't=' + encodeURIComponent(S.token), opts).then(async (r) => {
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error((j.errors || [j.error || 'Request failed']).join(' ')), { errors: j.errors });
    return j;
  });
  const h = (tag, attrs, ...kids) => {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value') el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
    return el;
  };
  const fmtDay = (iso) => iso ? new Intl.DateTimeFormat('en-US', { timeZone: S.timeZone, month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(iso)) : 'Unknown';
  const dollars = (c) => (c == null ? '' : (c / 100).toFixed(c % 100 ? 2 : 0));

  // What happens to the second parent of a submitted form.
  function spouseText(s) {
    const p = s.partner;
    if (!s.on || (!s.covered && !p)) return null;
    if (!p) return 'No second parent was added.';
    const name = p.firstName || p.email || 'The second parent';
    if (s.status === 'invited') return name + ' was sent a login and welcome at ' + p.email + ' on ' + fmtDay(s.invitedAt) + '.';
    if (s.status === 'already') return name + ' already had access, so nothing new was sent.';
    if (s.status === 'expired') return name + ' was not invited: ' + s.reason + '. Ask Tyler or David.';
    if (!s.covered || !s.status) return name + "'s details are saved, but this form doesn't invite them" + (s.programName ? ' to ' + s.programName : '') + '. Ask Tyler or David if they need access.';
    if (!p.email) return name + " won't get a login until you add their email.";
    if (s.status === 'held') return name + " hasn't been invited yet: " + s.reason + '. The app checks again every hour.';
    return 'As soon as the buyer signs, ' + name + ' gets their own login and welcome email at ' + p.email + '.';
  }
  const spouseBox = (s) => { const t = spouseText(s); return t && h('div', { class: s.partner && (s.status === 'held' || s.status === 'expired' || (s.covered && !s.partner.email)) ? 'msg warn' : 'preview', style: 'margin:12px 0' }, t); };

  function spouseCard(s) {
    if (!s.on || (!s.covered && !s.partner)) return null;
    const card = h('div', { class: 'card' });
    const x = s.partner || {};
    const val = { partnerFirstName: x.firstName || '', partnerLastName: x.lastName || '', partnerEmail: x.email || '', partnerPhone: x.phone || '' };
    let editing = false, sending = false, errors = [], view = s;
    const input = (label, key, type) => h('div', { class: 'field' }, h('label', { for: key }, label), h('input', { id: key, type: type || 'text', value: val[key], oninput: (e) => { val[key] = e.target.value; } }));
    async function save() {
      sending = true; errors = []; draw();
      try {
        view = (await api('/api/form/spouse?p=' + encodeURIComponent(S.paymentId), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(val) })).spouse;
        editing = false;
      } catch (e) { errors = e.errors || [e.message]; }
      sending = false; draw();
    }
    function draw() {
      card.replaceChildren(...[h('h2', null, 'Second parent'), spouseBox(view),
        !view.canEdit ? null : !editing
          ? h('button', { type: 'button', class: 'ghost', onclick: () => { editing = true; draw(); } }, view.partner ? 'Change second parent' : 'Add second parent')
          : h('div', null,
            h('div', { class: 'grid' }, input('First name', 'partnerFirstName'), input('Last name', 'partnerLastName'), input('Email', 'partnerEmail', 'email'), input('Phone', 'partnerPhone', 'tel')),
            view.partner ? h('p', { class: 'hint', style: 'margin:0 0 12px' }, 'To remove them, erase everything and save.') : null,
            errors.length ? h('div', { class: 'msg bad', style: 'margin:0 0 12px' }, h('ul', null, errors.map((e) => h('li', null, e)))) : null,
            h('button', { type: 'button', class: 'primary', disabled: sending, onclick: save }, sending ? 'Saving' : 'Save second parent'))].filter(Boolean));
    }
    draw();
    return card;
  }

  if (S.submitted) {
    const s = S.submitted;
    app.append(...[h('div', { class: 'card' }, h('h2', null, 'Already submitted')), spouseCard(s.spouse)].filter(Boolean));
    app.firstChild.append(
      h('p', null, 'This form was submitted on ' + fmtDay(s.at) + '. The agreement goes out from GHL.'),
      h('div', { class: 'preview' }, s.terms || ''),
      h('p', { class: 'hint' }, 'To change anything in the sale, ask Tyler or David: the agreement may already be with the client.'));
    return;
  }

  const D = S.deposit; // the deposit is in, and this form is for the balance
  const P = S.payment; // null when there is no payment on file
  const todayISO = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
  const firstDeal = S.deals.find((d) => d.id === S.dealId);
  const pre0 = (firstDeal && firstDeal.prefill) || {};
  const pre = () => (deal() && deal().prefill) || pre0;
  const v = {
    contact: S.contact, deals: S.deals, dealId: S.dealId, closerId: S.closerId,
    programKey: S.programKey || '', optionKey: '', optionPicked: false, total: '', rows: [],
    paidDate: D ? '' : todayISO(), depositAmount: S.options.payment.deposit ? dollars(S.options.payment.deposit.amountCents) : '',
    results: null, searching: false, errors: [], sending: false, done: null,
  };
  // Second-parent inputs, named as the server expects them (partnerFirstName ...).
  const PARTNER = ['partnerFirstName', 'partnerLastName', 'partnerEmail', 'partnerPhone'];
  const setPartner = (p) => { PARTNER.forEach((k) => { v[k] = (p || {})[k[7].toLowerCase() + k.slice(8)] || ''; }); v.partnerPrefilled = PARTNER.some((k) => v[k]); };
  setPartner(S.partner);
  const PAY = S.options.payment;
  const program = () => S.options.programs.find((x) => x.key === v.programKey);
  const stage = () => formStage(program(), Boolean(D));
  const isBalance = () => stage() === 'balance';
  const options = () => paymentOptions(PAY, stage());
  const option = () => options().find((o) => o.key === v.optionKey);
  const deal = () => v.deals.find((d) => d.id === v.dealId);
  // What was charged for what this form covers: the balance once the deposit is in, else the payment.
  const paidNow = () => (isBalance() ? (D.balance ? D.balance.amountCents : null) : D && D.balance ? D.amountCents + D.balance.amountCents : P ? P.amountCents : null);
  // What the payment options divide up: the whole price, or what is left of it after the deposit.
  const toCover = () => toCents(v.total) - (isBalance() ? D.amountCents : 0);
  // A deal worth no more than the deposit was never given its real price.
  const usable = (total) => (total && !(program() && program().holdDeposits && PAY.deposit && toCents(total) <= PAY.deposit.amountCents) ? String(total) : '');
  v.total = usable(D && D.totalCents ? D.totalCents / 100 : null) || usable(pre0.total);

  // The payment option follows what was charged against the total (paid in full, an even share of
  // 2/3/4 payments, the deposit, else a custom plan), until the closer picks one themselves.
  function guessOption() {
    if (v.optionPicked) return false;
    // No balance payment found: the closer is here because it was paid.
    const key = guessOptionKey(options(), { totalCents: toCover(), paidCents: paidNow(), paymentType: pre().paymentType, settings: PAY }) || (isBalance() && paidNow() == null ? 'full' : null);
    if (!key || key === v.optionKey) return false;
    setOption(key, true);
    return true;
  }
  function setOption(key, quiet) {
    v.optionKey = key;
    const o = option();
    v.rows = o && o.kind === 'custom'
      ? startingRows(o, toCover(), paidNow(), S.options.payment.planInterval).map((r) => ({ count: r.count, amount: r.amountCents ? dollars(r.amountCents) : '', interval: r.interval }))
      : [];
    if (!quiet) render();
  }
  function editAsCustom() {
    const rows = plan().rows;
    v.optionKey = 'custom'; v.optionPicked = true;
    v.rows = customRowsFrom(rows).map((r) => ({ count: r.count, amount: dollars(r.amountCents), interval: r.interval }));
    render();
  }
  guessOption();

  function plan() {
    return buildPlan({ option: option(), input: { total: v.total, rows: v.rows, depositAmount: v.depositAmount }, paidCents: paidNow(), intervals: S.options.intervals,
      paymentTypeByCount: PAY.paymentTypeByCount, stage: stage(), settings: PAY, depositCents: D ? D.amountCents : null, savedTotalCents: D ? D.totalCents : null });
  }
  // No payment found for this step, so the closer enters its date.
  const asksDate = () => (isBalance() ? !D.balance : !P);
  const dateError = () => (isBalance() && asksDate() && v.paidDate ? balanceDateError(v.paidDate, { depositPaidAt: D.paidAt, today: todayISO(), timeZone: S.timeZone }) : null);
  const paidAtForText = () => (asksDate() ? paidAtFromDate(v.paidDate) : D && D.balance ? D.balance.paidAt : P.paidAt);

  let picking = 0;
  async function pickContact(c) {
    const pick = ++picking; // a slower answer for a client picked earlier is dropped
    // A different client means a different family: their saved partner, not the previous one.
    setPartner(null);
    v.contact = c; v.results = null; v.deals = []; v.dealId = null; v.waitingForm = null; render();
    try {
      const { deals, partner, closerId, closer, waitingForm } = await api('/api/form/deals?contactId=' + encodeURIComponent(c.id));
      if (pick !== picking) return;
      v.deals = deals;
      v.waitingForm = P ? null : waitingForm;
      if (closer && !S.options.closers.some((u) => u.id === closer.id)) S.options.closers.push(closer);
      if (closerId) v.closerId = closerId;
      if (!PARTNER.some((k) => v[k])) setPartner(partner); // unless the closer already started typing
      if (deals.length === 1) chooseDeal(deals[0]); else render();
    } catch (e) { if (pick !== picking) return; v.errors = [e.message]; render(); }
  }
  function chooseDeal(d) {
    v.dealId = d.id;
    const p = d.prefill || {};
    if (p.total && !v.total) v.total = usable(p.total);
    guessOption();
    render();
  }
  async function search(q) {
    v.searching = true; render();
    try { v.results = (await api('/api/form/search?q=' + encodeURIComponent(q))).results; }
    catch (e) { v.errors = [e.message]; }
    v.searching = false; render();
  }
  async function submit() {
    v.sending = true; v.errors = []; render();
    try {
      const res = await api('/api/form/submit?p=' + encodeURIComponent(S.paymentId), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        contactId: v.contact && v.contact.id, dealId: v.dealId, closerId: v.closerId, programKey: v.programKey,
        optionKey: v.optionKey, total: v.total, rows: v.rows, paidDate: asksDate() ? v.paidDate : undefined, depositAmount: P ? undefined : v.depositAmount,
        ...Object.fromEntries(PARTNER.map((k) => [k, v[k]])),
      }) });
      v.done = res;
    } catch (e) { v.errors = e.errors || [e.message]; }
    v.sending = false; render();
  }

  // Inputs keep focus across renders: only the parts that depend on them are rebuilt.
  const field = (label, input, hint) => h('div', { class: 'field' }, h('label', null, label), input, hint ? h('p', { class: 'hint' }, hint) : null);
  const select = (value, opts, onchange, attrs) => h('select', Object.assign({ onchange: (e) => onchange(e.target.value) }, attrs || {}),
    opts.map(([val, text]) => { const o = h('option', { value: val }, text); if (val === value) o.selected = true; return o; }));
  const text = (key, attrs) => h('input', Object.assign({ value: v[key], oninput: (e) => { v[key] = e.target.value; refresh(); } }, attrs || {}));

  const kv = (k, val) => h('div', null, h('div', { class: 'k' }, k), h('div', { class: 'v num' }, val));
  function paymentCard() {
    if (isBalance() || (D && D.balance)) {
      return h('div', { class: 'card' },
        h('p', { class: 'eyebrow' }, 'Payment'),
        h('div', { class: 'grid kv' },
          kv('Buyer', P.name || 'Unknown'),
          kv('Email', P.email || 'Unknown'),
          kv('Deposit', money(D.amountCents) + ' on ' + fmtDay(D.paidAt)),
          kv('Balance', D.balance ? D.balance.payments.map((x) => money(x.amountCents) + ' on ' + fmtDay(x.paidAt)).join(', ') : 'Not found yet')),
        D.balance ? null : h('div', { class: 'msg warn', style: 'margin:16px 0' }, "We haven't found the balance payment. Only submit this if the balance was paid. Submitting sends the agreement."),
        D.balance ? null : h('div', { class: 'grid' }, field('Date the balance was paid *', text('paidDate', { type: 'date', max: todayISO() }))));
    }
    if (!P) {
      return h('div', { class: 'card' },
        h('p', { class: 'eyebrow' }, 'Payment'),
        h('p', { style: 'margin:0 0 16px' }, "There's no payment on file. Enter what you collected as the first payment below."),
        h('div', { class: 'grid' }, field('Date collected', text('paidDate', { type: 'date', max: todayISO() }))));
    }
    return h('div', { class: 'card' },
      h('p', { class: 'eyebrow' }, 'Payment'),
      h('div', { class: 'grid kv' },
        kv('Buyer', P.name || 'Unknown'),
        kv('Email', P.email || 'Unknown'),
        kv('Product', P.product || 'Unknown'),
        kv('Paid', (P.amountCents != null ? money(P.amountCents) : 'Unknown') + ' on ' + fmtDay(P.paidAt))));
  }
  function clientCard() {
    const c = v.contact;
    const box = c
      ? h('div', { class: 'picked' }, h('strong', null, c.name), h('div', { class: 'hint' }, [c.email, c.phone].filter(Boolean).join(' · ')),
          h('a', { href: c.url, target: '_blank', rel: 'noopener' }, 'Open in GHL'))
      : h('div', { class: 'msg warn' }, P ? "We couldn't match this payment to a GHL contact. Find the client below." : 'Find the client below.');
    let dealsEl = null;
    if (c) {
      if (!v.deals.length) dealsEl = h('div', { class: 'msg bad' }, "This client doesn't have an open or won deal in the Catalyst Pipeline. Fix the deal in GHL, then search for the client again.");
      else if (v.deals.length > 1) dealsEl = field('Which deal is this sale?', h('div', null, v.deals.map((d) =>
        h('button', { type: 'button', class: 'option' + (d.id === v.dealId ? ' picked' : ''), onclick: () => chooseDeal(d) },
          d.name, h('small', null, [d.status, d.owner ? 'owner ' + d.owner : null, d.value != null ? money(Math.round(d.value * 100)) : null].filter(Boolean).join(' · '))))));
    }
    if (v.waitingForm) {
      dealsEl = h('div', { class: 'msg warn' }, v.waitingForm.deposit ? "This client's deposit is already saved. " : 'This client has a payment waiting already. ',
        h('a', { href: '/api/form?t=' + encodeURIComponent(S.token) + '&p=' + encodeURIComponent(v.waitingForm.id) }, v.waitingForm.deposit ? 'Record the balance there' : 'Fill in that form'));
    }
    // A matched payment's client is fixed; search only when there was no match (or no payment).
    if (S.contact) {
      return h('div', { class: 'card' }, h('h2', null, 'Client'), box, dealsEl ? h('div', { style: 'margin-top:16px' }, dealsEl) : null);
    }
    const q = h('input', { placeholder: 'Paste the GHL contact link, an email, or a name' });
    const go = () => q.value.trim().length >= 2 && search(q.value.trim());
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    const results = v.results == null ? null : (v.results.length
      ? h('div', { style: 'margin-top:12px' }, v.results.map((r) => h('button', { type: 'button', class: 'option', onclick: () => pickContact(r) },
          r.name, h('small', null, [r.email, r.phone].filter(Boolean).join(' · ')))))
      : h('p', { class: 'hint' }, 'No contacts found.'));
    return h('div', { class: 'card' },
      h('h2', null, 'Client'),
      box, dealsEl ? h('div', { style: 'margin-top:16px' }, dealsEl) : null,
      h('div', { style: 'margin-top:20px' },
        h('label', null, c ? 'Pick a different client' : 'Find the client *'),
        h('div', { class: 'actions' }, q, h('button', { type: 'button', class: 'ghost', onclick: go, disabled: v.searching }, v.searching ? 'Searching' : 'Search')),
        results));
  }

  function closerCard() {
    return h('div', { class: 'card' },
      h('h2', null, 'Closer'),
      field('Who closed this sale? *', select(v.closerId || '', [['', 'Pick the closer']].concat(S.options.closers.map((u) => [u.id, u.name])),
        (x) => { v.closerId = x; }),
        'Filled in from the client\'s last closer call. Change it if someone else closed.'));
  }

  let previewEl, previewLabelEl, checksEl, rowsEl, optionEl, planBodyEl, optionHintEl;
  function planCard() {
    rowsEl = h('div');
    previewEl = h('div', { class: 'preview' });
    checksEl = h('div');
    planBodyEl = h('div');
    const total = h('input', { value: v.total, inputmode: 'decimal', class: 'num', placeholder: 'e.g. 7000', oninput: (e) => {
      v.total = e.target.value;
      if (guessOption()) { optionEl.value = v.optionKey; drawPlanBody(); }
      else if (option() && option().kind === 'custom' && !v.optionPicked) { setOption(v.optionKey, true); drawPlanBody(); }
      refresh();
    } });
    optionEl = select(v.optionKey, [['', 'Pick how they are paying']].concat(options().map((x) => [x.key, x.label])),
      (x) => { v.optionPicked = true; setOption(x, true); drawPlanBody(); refresh(); });
    // The program decides which payment options there are, so the choice starts over.
    const pickProgram = (x) => { v.programKey = x; v.optionKey = ''; v.rows = []; v.optionPicked = false; guessOption(); render(); };
    const card = h('div', { class: 'card' },
      h('h2', null, 'Program and payment'),
      h('div', { class: 'grid' },
        field('Program *', select(v.programKey, [['', 'Pick the program']].concat(S.options.programs.map((p) => [p.key, p.name])), pickProgram)),
        field('Total contract value ($) *', total, isBalance() ? 'The whole price, deposit included.' : 'The whole price, not what was paid today.'),
        h('div', { class: 'field' }, h('label', null, isBalance() ? 'How the balance is paid *' : 'Payment option *'), optionEl, optionHintEl = h('p', { class: 'hint' }))),
      planBodyEl,
      h('div', { style: 'margin-top:20px' }, previewLabelEl = h('label', null, ''), previewEl, checksEl));
    drawPlanBody();
    return card;
  }
  // The part under the dropdowns: the split it works out, or the custom rows.
  function drawPlanBody() {
    const o = option();
    let body = null;
    if (o && o.kind === 'split' && o.count > 1) {
      body = h('div', { class: 'field' },
        h('div', { class: 'summary num', id: 'split' }),
        h('button', { type: 'button', class: 'link', style: 'margin-top:6px', onclick: editAsCustom }, 'Change amounts or dates'));
    } else if (o && o.kind === 'deposit') {
      body = h('div', { class: 'field' },
        P ? null : h('div', { class: 'grid' }, field('Deposit collected ($) *', text('depositAmount', { inputmode: 'decimal', class: 'num' }))),
        h('div', { class: 'msg warn', style: 'margin:0' }, 'No agreement goes out now. When the balance is paid, come back to this client and submit again. The agreement goes out then.'));
    } else if (o && o.kind === 'custom') {
      body = h('div', null, rowsEl,
        h('button', { type: 'button', class: 'link', onclick: () => { v.rows.push({ count: 1, amount: '', interval: S.options.payment.planInterval || 'month' }); drawRows(); refresh(); } }, '+ Add payments'));
    }
    planBodyEl.replaceChildren(...(body ? [body] : []));
    if (o && o.kind === 'custom') drawRows();
  }
  function drawRows() {
    const iv = S.options.intervals;
    rowsEl.replaceChildren(...v.rows.map((r, i) => {
      const amount = h('input', { value: r.amount, inputmode: 'decimal', class: 'num', placeholder: 'Amount ($)', oninput: (e) => { r.amount = e.target.value; refresh(); } });
      if (i === 0) {
        return h('div', { class: 'prow' },
          h('div', { class: 'fixed' }, 'Up front'),
          h('div', null, amount), h('div', { class: 'iv' }), h('span'));
      }
      const ivWrap = h('div', { class: 'iv' });
      const drawIv = () => ivWrap.replaceChildren(select(r.interval || iv[0], iv.map((x) => [x, intervalPhrase(r.count, x)]), (x) => { r.interval = x; refresh(); }));
      if (!r.interval) r.interval = iv[0] || '';
      drawIv();
      const count = h('input', { value: r.count, inputmode: 'numeric', class: 'num', 'aria-label': 'Number of payments', oninput: (e) => { r.count = e.target.value; drawIv(); refresh(); } });
      const remove = h('button', { type: 'button', class: 'ghost x', title: 'Remove', onclick: () => { v.rows.splice(i, 1); drawRows(); refresh(); } }, '×');
      return h('div', { class: 'prow' },
        h('div', null, i === 1 ? h('label', null, 'Payments') : null, count),
        h('div', null, i === 1 ? h('label', null, 'Amount each ($)') : null, amount),
        h('div', { class: 'iv' }, i === 1 ? h('label', null, 'When') : null, ivWrap),
        v.rows.length > 2 ? remove : h('span'));
    }));
  }

  let submitBtn, missingEl;
  function refresh() {
    const pl = plan();
    if (optionHintEl) {
      const paid = paidNow() != null ? money(paidNow()) : null;
      optionHintEl.textContent = !paid || v.optionPicked ? '' : v.optionKey ? 'Picked from the ' + paid + ' paid. Change it if that is wrong.' : 'Enter the total and this is picked from the ' + paid + ' paid.';
    }
    const split = document.getElementById('split');
    if (split) split.textContent = pl.ok ? (pl.depositCents ? money(pl.depositCents) + ' deposit + ' : '') + planLabel(pl.rows) + ' = ' + money(pl.totalCents) : '';
    if (previewEl) {
      previewLabelEl.textContent = pl.kind === 'deposit' ? 'What gets saved (no agreement yet)' : 'What the agreement will say';
      previewEl.textContent = pl.ok ? termsText(pl, { paidAt: paidAtForText(), depositPaidAt: isBalance() ? D.paidAt : null, balancePayments: isBalance() && D.balance ? D.balance.payments : undefined, timeZone: S.timeZone }) : pl.kind === 'deposit' ? 'Enter the total contract value to see what gets saved.' : 'Enter the total contract value and pick how they are paying to see the wording.';
      const typed = v.total || v.rows.some((r, i) => i > 0 && r.amount);
      const problems = (typed ? pl.errors : []).concat(dateError() || []);
      checksEl.replaceChildren(
        problems.length ? h('div', { class: 'msg bad' }, h('ul', null, problems.map((e) => h('li', null, e)))) : '',
        pl.ok && pl.warnings.length ? h('div', { class: 'msg warn' }, pl.warnings.join(' ') + ' Check before submitting.') : '',
        pl.ok ? h('p', { class: 'hint' }, 'GHL Payment Type: ' + (pl.paymentType || 'left as is (no matching option)')) : '');
    }
    const missing = [!v.contact && 'client', !v.dealId && 'deal', !v.closerId && 'closer', !v.programKey && 'program', !v.total && 'total contract value',
      !v.optionKey && 'payment option', asksDate() && !v.paidDate && (isBalance() ? 'date the balance was paid' : 'date collected')].filter(Boolean);
    if (partnerHintEl) partnerHintEl.textContent = partnerHint();
    if (submitBtn && !v.sending) submitBtn.textContent = pl.kind === 'deposit' ? 'Save deposit' : 'Submit and send agreement';
    if (submitBtn) submitBtn.disabled = v.sending || !pl.ok || Boolean(dateError()) || missing.length > 0;
    if (missingEl) missingEl.textContent = missing.length ? 'Still needed: ' + missing.join(', ') + '.' : '';
  }

  // What happens to the second parent depends on the program picked.
  let partnerHintEl;
  function partnerHint() {
    const program = S.options.programs.find((x) => x.key === v.programKey);
    if (!S.options.spouseInvites) return "Saved to the contact's Partner fields. The paying parent is the one who signs.";
    if (!program) return 'The paying parent is the one who signs. Pick the program to see what the second parent gets.';
    return program.invitesSpouse
      ? 'We email this person their own login as soon as the buyer signs. No separate spouse form needed. If you add someone, we need their first name and email.'
      : "Their details are saved, but this form doesn't invite them to " + program.name + '. Ask Tyler or David if they need access.';
  }
  function partnerCard() {
    return h('div', { class: 'card' },
      h('h2', null, 'Second parent: husband, wife or other parent (optional)'),
      partnerHintEl = h('p', { class: 'hint', style: 'margin:-8px 0 16px' }, partnerHint()),
      v.partnerPrefilled ? h('div', { class: 'msg warn', style: 'margin:0 0 16px' }, "We filled this in from the client's record. Check it, and erase it if it's wrong.") : null,
      h('div', { class: 'grid' },
        field('First name', text('partnerFirstName')),
        field('Last name', text('partnerLastName')),
        field('Email', text('partnerEmail', { type: 'email' })),
        field('Phone', text('partnerPhone', { type: 'tel' }))));
  }

  function render() {
    if (v.done && v.done.held) {
      app.replaceChildren(h('div', { class: 'card' },
        h('h2', null, 'Deposit saved'),
        h('p', null, 'No agreement was sent. When the balance is paid, open this client under "Deposits waiting for the balance" and submit again. The agreement goes out then.'),
        h('div', { class: 'preview' }, v.done.terms),
        h('p', null, h('a', { href: '/api/form?t=' + encodeURIComponent(S.token) }, 'Back to all payments'))));
      return;
    }
    if (v.done) {
      app.replaceChildren(h('div', { class: 'card' },
        h('h2', null, 'Submitted'),
        h('p', null, h('a', { href: '/api/form?t=' + encodeURIComponent(S.token) }, 'Back to all payments')),
        h('p', null, 'The deal is now Won Pending Contract, and GHL is sending the agreement to ' + ((v.contact && v.contact.email) || 'the client') + '.'),
        spouseBox(v.done.spouse),
        v.done.spouse.canEdit ? h('p', null, h('a', { href: '/api/form?t=' + encodeURIComponent(S.token) + '&p=' + encodeURIComponent(v.done.paymentId) }, v.done.spouse.partner ? 'Change the second parent' : 'Add a second parent')) : null,
        h('div', { class: 'preview' }, v.done.terms),
        v.done.warnings && v.done.warnings.length ? h('div', { class: 'msg warn' }, v.done.warnings.join(' ')) : null));
      return;
    }
    submitBtn = h('button', { type: 'button', class: 'primary', onclick: submit }, v.sending ? 'Submitting' : 'Submit and send agreement');
    app.replaceChildren(
      paymentCard(), clientCard(), closerCard(), planCard(), partnerCard(),
      v.errors.length ? h('div', { class: 'msg bad', style: 'margin-bottom:16px' }, h('ul', null, v.errors.map((e) => h('li', null, e)))) : '',
      h('div', { class: 'actions' }, submitBtn, missingEl = h('span', { class: 'hint', style: 'margin:0' })));
    refresh();
  }
  render();
})();
`;
