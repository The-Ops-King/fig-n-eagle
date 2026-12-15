// Local preview of the closer form with fake GHL/Slack data. Nothing leaves this machine.
//   node scripts/preview.js   then open the URL it prints.
import { createServer } from 'node:http';
import { normalizePayment } from '../lib/whop.js';
import { processPayment, formState, searchClients, dealsForClient, submitForm, FormError } from '../lib/service.js';
import { renderForm } from '../lib/page.js';
import { makeToken } from '../lib/token.js';
import { testConfig, fakeGhl, fakeSlack, memoryStore, paymentEvent } from '../test/fakes.js';

const PORT = Number(process.env.PORT || 4321);
const cfg = testConfig({ programs: [
  { key: 'live', name: 'Mentor Family LIVE', whopProductIds: ['prod_live'], presets: [
    { label: 'Paid in full: $7,000', rows: [{ count: 1, amount: 7000 }] },
    { label: '2 payments of $3,500', rows: [{ count: 2, amount: 3500, interval: 'month' }] },
    { label: '3 payments of $2,750', rows: [{ count: 3, amount: 2750, interval: 'month' }] },
  ] },
  { key: 'capability', name: 'Capability Series', whopProductIds: ['prod_cap'], presets: [] },
], paymentTypes: ['PIF', 'Klarna', 'Split-It', 'Clarity', '2- Pay', '3-Pay', '4-Pay $997', '$997 Deposit'], intervals: ['month', '2 weeks', 'week'] });
const ghl = fakeGhl();
ghl.s.contacts.push({ id: 'c2', firstName: 'Mark', lastName: 'Ruiz', email: 'mark@ruiz.com', phone: '+1 555 0100' });
ghl.s.deals.push({ id: 'd2', name: 'Mark Ruiz', contactId: 'c2', pipelineId: 'sales', status: 'open', assignedTo: 'kasia', customFields: [] });
const deps = { cfg, ghl, slack: fakeSlack(), store: memoryStore(), baseUrl: `http://localhost:${PORT}`, secret: 'preview' };
const ev = paymentEvent(process.env.UNMATCHED ? { customer_email: 'nobody@nowhere.com' } : {});
await deps.store.insertPayment(normalizePayment(ev), JSON.stringify(ev));
await processPayment(deps, 'pay_1');
const token = makeToken('pay_1', { secret: 'preview' });

const send = (res, status, body, type = 'application/json') => { res.writeHead(status, { 'Content-Type': type }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (url.pathname === '/api/form') return send(res, 200, renderForm(await formState(deps, 'pay_1'), { token, timeZone: cfg.timezone }), 'text/html');
    if (url.pathname === '/api/form/search') return send(res, 200, { results: await searchClients(deps, url.searchParams.get('q')) });
    if (url.pathname === '/api/form/deals') return send(res, 200, { deals: await dealsForClient(deps, url.searchParams.get('contactId')) });
    if (url.pathname === '/api/form/submit') {
      let raw = ''; for await (const c of req) raw += c;
      try { return send(res, 200, await submitForm(deps, 'pay_1', JSON.parse(raw))); } catch (e) {
        if (e instanceof FormError) return send(res, e.status, { errors: e.errors });
        throw e;
      }
    }
    send(res, 404, 'not found', 'text/plain');
  } catch (e) { console.error(e); send(res, 500, { errors: [e.message] }); }
}).listen(PORT, () => console.log(`Preview: http://localhost:${PORT}/api/form?t=${token}`));
