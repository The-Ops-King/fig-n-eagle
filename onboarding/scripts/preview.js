// Local preview of the closer form with fake GHL data. Nothing leaves this machine.
//   node scripts/preview.js   then open the URL it prints.
import { createServer } from 'node:http';
import { formState, homeState, newFormState, searchClients, clientDetails, submitForm, saveSpouse, teamToken, FormError } from '../lib/service.js';
import { renderForm, renderHome } from '../lib/page.js';
import { demoDeps } from './demo-data.js';

const PORT = Number(process.env.PORT || 4321);
const deps = await demoDeps();
const cfg = deps.cfg;
const token = teamToken(deps);

const send = (res, status, body, type = 'application/json') => { res.writeHead(status, { 'Content-Type': type }); res.end(type === 'application/json' ? JSON.stringify(body) : body); };
createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    const p = url.searchParams.get('p');
    if (url.pathname === '/api/form' && !p) return send(res, 200, renderHome(await homeState(deps), { token, timeZone: cfg.timezone }), 'text/html');
    if (url.pathname === '/api/form') return send(res, 200, renderForm(p === 'new' ? await newFormState(deps) : await formState(deps, p), { token, paymentId: p, timeZone: cfg.timezone }), 'text/html');
    if (url.pathname === '/api/form/search') return send(res, 200, { results: await searchClients(deps, url.searchParams.get('q')) });
    if (url.pathname === '/api/form/deals') return send(res, 200, await clientDetails(deps, url.searchParams.get('contactId')));
    if (url.pathname === '/api/form/submit' || url.pathname === '/api/form/spouse') {
      const save = url.pathname.endsWith('spouse') ? saveSpouse : submitForm;
      let raw = ''; for await (const c of req) raw += c;
      try { return send(res, 200, await save(deps, p, JSON.parse(raw))); } catch (e) {
        if (e instanceof FormError) return send(res, e.status, { errors: e.errors });
        throw e;
      }
    }
    send(res, 404, 'not found', 'text/plain');
  } catch (e) { console.error(e); send(res, 500, { errors: [e.message] }); }
}).listen(PORT, () => console.log(`Preview: http://localhost:${PORT}/api/form?t=${token}`));
