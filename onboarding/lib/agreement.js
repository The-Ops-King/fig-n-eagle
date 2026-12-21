// Starts the GHL workflow that sends the agreement (SEND AGREEMENT, Inbound Webhook trigger).
// Called right after a closer form is submitted, once Payment Terms and Contract Value are on the
// contact. The workflow waits for both fields before it sends, so it never sends a blank agreement.
// A call that fails is tried again by the hourly cron for a day.

export const AGREEMENT_RETRY_HOURS = 24;

// On when the webhook URL (env GHL_AGREEMENT_WEBHOOK_URL) and both contact fields are set.
export const agreementOn = (deps) => Boolean(deps.agreementWebhookUrl
  && deps.cfg.ghl.contactFields?.paymentTerms && deps.cfg.ghl.contactFields?.contractValue);

export async function requestAgreement(deps, paymentId) {
  const { store } = deps;
  if (!agreementOn(deps)) return 'off';
  const row = await store.get(paymentId);
  if (!row || row.status !== 'submitted' || row.agreement_requested_at) return 'skipped';
  const sub = typeof row.submission === 'string' ? JSON.parse(row.submission) : row.submission || {};
  const program = deps.cfg.programs.find((p) => p.key === row.program_key);
  const body = {
    contact_id: row.contact_id, deal_id: row.deal_id, payment_id: row.id, email: row.email,
    program: program?.key || null, program_tag: program?.tag || null,
    contract_value: sub.totalCents != null ? sub.totalCents / 100 : null, payment_terms: sub.terms || null,
  };
  try {
    const res = await (deps.fetch || fetch)(deps.agreementWebhookUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`GHL agreement webhook: HTTP ${res.status}`);
    await store.update(paymentId, { agreement_requested_at: new Date(deps.now ? deps.now() : Date.now()).toISOString(), agreement_error: null });
    return 'sent';
  } catch (e) {
    console.error('agreement webhook failed', paymentId, e);
    await store.update(paymentId, { agreement_error: String(e.message || e).slice(0, 500) });
    return 'error';
  }
}

export async function retryAgreements(deps) {
  if (!agreementOn(deps)) return 0;
  let n = 0;
  for (const row of await deps.store.agreementsToRetry(AGREEMENT_RETRY_HOURS)) {
    if ((await requestAgreement(deps, row.id)) === 'sent') n++;
  }
  return n;
}
