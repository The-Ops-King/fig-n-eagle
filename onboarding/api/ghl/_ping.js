// The contact id in a GHL workflow webhook (GHL's standard payload has contact_id), or null.
export async function pingedContact(request) {
  let body = {};
  try { body = (await request.json()) || {}; } catch { /* GHL can send an empty body; the id may be in the query */ }
  const id = body.contact_id || body.contactId || body.contact?.id || new URL(request.url).searchParams.get('contact_id');
  return /^[A-Za-z0-9]{10,40}$/.test(id || '') ? id : null;
}
