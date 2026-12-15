// Server-rendered closer form. Styled after learn.figandeagle.com (Plus Jakarta Sans, navy text,
// teal actions). The page's own script reuses lib/terms.js, so the preview the closer sees is
// exactly the sentence that goes into the agreement.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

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
.row { display:grid; grid-template-columns:110px 1fr 1fr 36px; gap:8px; align-items:end; margin-bottom:8px; }
.row .x { padding:10px 0; width:36px; }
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
.check { display:flex; gap:8px; align-items:center; font-size:14px; color:var(--text); }
.check input { width:auto; }
.actions { display:flex; gap:12px; align-items:center; }
.hidden { display:none; }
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

export function renderForm(state, { token, timeZone }) {
  const body = `
<p class="lede" style="margin:-12px 0 24px">Confirm the sale so the agreement can go out. Everything here is written to the client's deal in GHL.</p>
<div id="app"></div>
<script type="application/json" id="state">${safeJson({ ...state, token, timeZone })}</script>`;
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

  if (S.submitted) {
    const s = S.submitted;
    app.append(h('div', { class: 'card' },
      h('h2', null, 'Already submitted'),
      h('p', null, 'This form was submitted on ' + fmtDay(s.at) + '. The agreement goes out from GHL.'),
      h('div', { class: 'preview' }, s.terms || ''),
      h('p', { class: 'hint' }, 'To change anything, ask Tyler or David: the agreement may already be with the client.')));
    return;
  }

  const P = S.payment;
  const firstDeal = S.deals.find((d) => d.id === S.dealId);
  const pre = (firstDeal && firstDeal.prefill) || {};
  const v = {
    contact: S.contact, deals: S.deals, dealId: S.dealId, closerId: S.closerId,
    programKey: pre.programKey || S.programKey || '', paymentType: pre.paymentType || '',
    total: pre.total ? String(pre.total) : '', preset: '', rows: [{ count: 1, amount: dollars(P.amountCents), interval: '' }],
    partnerFirstName: S.partner.firstName || '', partnerLastName: S.partner.lastName || '',
    partnerEmail: S.partner.email || '', partnerPhone: S.partner.phone || '', noPartner: false,
    results: null, searching: false, errors: [], sending: false, done: null,
  };
  const program = () => S.options.programs.find((p) => p.key === v.programKey);
  const deal = () => v.deals.find((d) => d.id === v.dealId);

  function plan() {
    const rows = v.rows.map((r) => ({ count: Number(r.count), amount: r.amount, interval: r.interval }));
    return checkPlan({ rows, totalCents: toCents(v.total), paidCents: P.amountCents, intervals: S.options.intervals });
  }

  async function pickContact(c) {
    v.contact = c; v.results = null; v.deals = []; v.dealId = null; render();
    try {
      const { deals, partner, closerId } = await api('/api/form/deals?contactId=' + encodeURIComponent(c.id));
      v.deals = deals;
      if (closerId) v.closerId = closerId;
      // A different client means a different family: show their saved partner, not the previous one.
      v.partnerFirstName = partner.firstName || ''; v.partnerLastName = partner.lastName || '';
      v.partnerEmail = partner.email || ''; v.partnerPhone = partner.phone || '';
      if (deals.length === 1) chooseDeal(deals[0]); else render();
    } catch (e) { v.errors = [e.message]; render(); }
  }
  function chooseDeal(d) {
    v.dealId = d.id;
    const p = d.prefill || {};
    if (p.paymentType) v.paymentType = p.paymentType;
    if (p.programKey) v.programKey = p.programKey;
    if (p.total && !v.total) v.total = String(p.total);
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
      const res = await api('/api/form/submit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        contactId: v.contact && v.contact.id, dealId: v.dealId, closerId: v.closerId, programKey: v.programKey,
        paymentType: v.paymentType, total: v.total, rows: v.rows, noPartner: v.noPartner,
        partnerFirstName: v.partnerFirstName, partnerLastName: v.partnerLastName, partnerEmail: v.partnerEmail, partnerPhone: v.partnerPhone,
      }) });
      v.done = res;
    } catch (e) { v.errors = e.errors || [e.message]; }
    v.sending = false; render();
  }

  // Inputs keep focus across renders: only the parts that depend on them are rebuilt.
  const field = (label, input, hint) => h('div', { class: 'field' }, h('label', null, label), input, hint ? h('p', { class: 'hint' }, hint) : null);
  const select = (value, options, onchange, attrs) => h('select', Object.assign({ onchange: (e) => onchange(e.target.value) }, attrs || {}),
    options.map(([val, text]) => { const o = h('option', { value: val }, text); if (val === value) o.selected = true; return o; }));
  const text = (key, attrs) => h('input', Object.assign({ value: v[key], oninput: (e) => { v[key] = e.target.value; refresh(); } }, attrs || {}));

  const kv = (k, val) => h('div', null, h('div', { class: 'k' }, k), h('div', { class: 'v num' }, val));
  function paymentCard() {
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
      : h('div', { class: 'msg warn' }, "We couldn't match this payment to a GHL contact. Find the client below.");
    let dealsEl = null;
    if (c) {
      if (!v.deals.length) dealsEl = h('div', { class: 'msg bad' }, 'This client has no open or won deal in the Catalyst Pipeline. Create or fix the deal in GHL, then search for the client again.');
      else if (v.deals.length > 1) dealsEl = field('Which deal is this sale?', h('div', null, v.deals.map((d) =>
        h('button', { type: 'button', class: 'option' + (d.id === v.dealId ? ' picked' : ''), onclick: () => chooseDeal(d) },
          d.name, h('small', null, [d.status, d.owner ? 'owner ' + d.owner : null, d.value != null ? money(Math.round(d.value * 100)) : null].filter(Boolean).join(' · '))))));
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
        h('label', null, c ? 'Wrong client?' : 'Find the client'),
        h('div', { class: 'actions' }, q, h('button', { type: 'button', class: 'ghost', onclick: go, disabled: v.searching }, v.searching ? 'Searching' : 'Search')),
        results));
  }

  function closerCard() {
    return h('div', { class: 'card' },
      h('h2', null, 'Closer'),
      field('Who closed this sale?', select(v.closerId || '', [['', 'Pick the closer']].concat(S.options.closers.map((u) => [u.id, u.name])),
        (x) => { v.closerId = x; }),
        'Filled in from the client\'s last closer call. Change it if someone else closed.'));
  }

  let previewEl, checksEl, rowsEl;
  function planCard() {
    const prog = program();
    const presets = prog ? prog.presets : [];
    rowsEl = h('div');
    previewEl = h('div', { class: 'preview' });
    checksEl = h('div');
    const presetSel = select(v.preset, [['', presets.length ? 'Pick a plan' : 'Custom']].concat(presets.map((p, i) => [String(i), p.label])).concat(presets.length ? [['custom', 'Custom']] : []), (x) => {
      v.preset = x;
      const p = presets[Number(x)];
      if (p && x !== '' && x !== 'custom') {
        v.rows = p.rows.map((r) => ({ count: r.count, amount: String(r.amount), interval: r.interval || '' }));
        const sum = p.rows.reduce((s, r) => s + r.count * toCents(r.amount), 0);
        v.total = dollars(sum);
        render();
      }
    });
    const card = h('div', { class: 'card' },
      h('h2', null, 'Program and payment'),
      h('div', { class: 'grid' },
        field('Program', select(v.programKey, [['', 'Pick the program']].concat(S.options.programs.map((p) => [p.key, p.name])), (x) => { v.programKey = x; v.preset = ''; render(); })),
        field('Payment type', select(v.paymentType, [['', 'Pick the payment type']].concat(S.options.paymentTypes.map((t) => [t, t])), (x) => { v.paymentType = x; }))),
      h('div', { class: 'grid' },
        field('Total investment ($)', text('total', { inputmode: 'decimal', class: 'num', placeholder: 'e.g. 7000' })),
        field('Payment plan', presetSel)),
      h('label', null, 'Payments, in order (the first row starts with the payment already made)'),
      rowsEl,
      h('button', { type: 'button', class: 'link', onclick: () => { v.rows.push({ count: 1, amount: '', interval: '' }); v.preset = 'custom'; render(); } }, '+ Add payments'),
      h('div', { style: 'margin-top:20px' }, h('label', null, 'What the agreement will say'), previewEl, checksEl));
    drawRows();
    return card;
  }
  function drawRows() {
    rowsEl.replaceChildren(...v.rows.map((r, i) => {
      const edit = () => { v.preset = 'custom'; };
      const count = h('input', { value: r.count, inputmode: 'numeric', class: 'num', oninput: (e) => { r.count = e.target.value; edit(); drawIntervals(); refresh(); } });
      const amount = h('input', { value: r.amount, inputmode: 'decimal', class: 'num', placeholder: 'Amount ($)', oninput: (e) => { r.amount = e.target.value; edit(); refresh(); } });
      const intervalWrap = h('div');
      const drawIntervals = () => intervalWrap.replaceChildren(Number(r.count) > 1 && S.options.intervals.length
        ? select(r.interval || S.options.intervals[0], S.options.intervals.map((x) => [x, 'every ' + x]), (x) => { r.interval = x; edit(); refresh(); })
        : h('div', { class: 'hint', style: 'padding:10px 0' }, Number(r.count) > 1 ? '' : 'one-time'));
      if (Number(r.count) > 1 && !r.interval) r.interval = S.options.intervals[0] || '';
      drawIntervals();
      const remove = v.rows.length > 1 ? h('button', { type: 'button', class: 'ghost x', title: 'Remove row', onclick: () => { v.rows.splice(i, 1); edit(); render(); } }, '×') : h('span');
      return h('div', { class: 'row' },
        h('div', null, i === 0 ? h('label', null, 'Payments') : null, count),
        h('div', null, i === 0 ? h('label', null, 'Amount each ($)') : null, amount),
        h('div', null, i === 0 ? h('label', null, 'How often') : null, intervalWrap),
        remove);
    }));
  }

  let submitBtn;
  function refresh() {
    if (!previewEl) return;
    const pl = plan();
    previewEl.textContent = pl.ok ? termsText({ rows: pl.rows, totalCents: pl.totalCents, firstPaidAt: P.paidAt, timeZone: S.timeZone }) : 'Fill in the total and payments to see the wording.';
    checksEl.replaceChildren(
      pl.errors.length && (v.total || v.rows.some((r) => r.amount)) ? h('div', { class: 'msg bad' }, h('ul', null, pl.errors.map((e) => h('li', null, e)))) : '',
      pl.warnings.length ? h('div', { class: 'msg warn' }, pl.warnings.join(' ') + ' Check the first payment before submitting.') : '');
    if (submitBtn) submitBtn.disabled = v.sending || !pl.ok;
  }

  function partnerCard() {
    const box = h('input', { type: 'checkbox', onchange: (e) => { v.noPartner = e.target.checked; render(); } });
    box.checked = v.noPartner;
    return h('div', { class: 'card' },
      h('h2', null, 'Second parent'),
      h('p', { class: 'hint', style: 'margin:-8px 0 16px' }, "Both parents get their own access. The paying parent is the one who signs. Saved to the contact's Partner fields."),
      v.noPartner ? null : h('div', { class: 'grid' },
        field('First name', text('partnerFirstName')),
        field('Last name', text('partnerLastName')),
        field('Email', text('partnerEmail', { type: 'email' })),
        field('Phone (optional)', text('partnerPhone', { type: 'tel' }))),
      h('label', { class: 'check' }, box, 'No second parent'));
  }

  function render() {
    if (v.done) {
      app.replaceChildren(h('div', { class: 'card' },
        h('h2', null, 'Submitted'),
        h('p', null, 'The deal is now Won Pending Contract, and GHL is sending the agreement to ' + ((v.contact && v.contact.email) || 'the client') + '.'),
        h('div', { class: 'preview' }, v.done.terms),
        v.done.warnings && v.done.warnings.length ? h('div', { class: 'msg warn' }, v.done.warnings.join(' ')) : null));
      return;
    }
    submitBtn = h('button', { type: 'button', class: 'primary', onclick: submit }, v.sending ? 'Submitting' : 'Submit and send agreement');
    app.replaceChildren(
      paymentCard(), clientCard(), closerCard(), planCard(), partnerCard(),
      v.errors.length ? h('div', { class: 'msg bad', style: 'margin-bottom:16px' }, h('ul', null, v.errors.map((e) => h('li', null, e)))) : '',
      h('div', { class: 'actions' }, submitBtn));
    refresh();
  }
  render();
})();
`;
