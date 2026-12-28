// Minimal GoHighLevel API v2 client (Private Integration Token) for what this app needs.
const BASE = 'https://services.leadconnectorhq.com';
const VERSION = '2021-07-28';
const CAL_VERSION = '2021-04-15'; // the calendars endpoints' own API version

export class GhlError extends Error {
  constructor(status, body, path) {
    super(`GHL ${status} on ${path}: ${typeof body === 'string' ? body : JSON.stringify(body)}`.slice(0, 500));
    this.status = status;
    this.body = body;
  }
}

// Value of a custom field on a GHL record, whichever key GHL used for it.
export function fieldValue(record, fieldId) {
  if (!fieldId) return null;
  const f = (record?.customFields || []).find((x) => x.id === fieldId);
  if (!f) return null;
  const v = f.fieldValueString ?? f.fieldValue ?? f.value ?? f.fieldValueNumber ?? f.fieldValueArray ?? null;
  return v === '' ? null : v;
}

// Contact id from a pasted GHL link: .../contacts/detail/<id> (any white-label domain).
export function contactIdFromUrl(text) {
  const m = String(text || '').match(/\/contacts\/detail\/([A-Za-z0-9]{10,40})/);
  return m ? m[1] : null;
}

export const contactName = (c) => [c?.firstName, c?.lastName].filter(Boolean).join(' ') || c?.contactName || c?.name || c?.email || 'Unknown contact';

export function ghlClient(cfg, { fetchImpl = fetch, token = process.env[cfg.ghl.tokenEnv] } = {}) {
  if (!token) throw new Error(`Missing env ${cfg.ghl.tokenEnv}`);
  const locationId = cfg.ghl.locationId;
  let usersList = null;
  let calendarList = null;

  async function call(path, { method = 'GET', body, version = VERSION } = {}) {
    for (let attempt = 0; ; attempt++) {
      const res = await fetchImpl(BASE + path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Version: version,
          Accept: 'application/json',
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
        continue;
      }
      const text = await res.text();
      let json;
      try { json = text ? JSON.parse(text) : {}; } catch { json = text; }
      if (!res.ok) throw new GhlError(res.status, json, path);
      return json;
    }
  }

  return {
    // Exact email match (GHL's duplicate check), or null.
    async contactByEmail(email) {
      if (!email) return null;
      const q = new URLSearchParams({ locationId, email });
      const { contact } = await call(`/contacts/search/duplicate?${q}`);
      return contact || null;
    },

    // The contact holding this phone (+15551234567), or null.
    async contactByPhone(number) {
      const q = new URLSearchParams({ locationId, number });
      const { contact } = await call(`/contacts/search/duplicate?${q}`);
      return contact || null;
    },

    // Always a new contact. GHL answers 400 (and saves nothing) when the email or phone is on another one.
    async createContact(fields) {
      const body = Object.fromEntries(Object.entries({ ...fields, locationId }).filter(([, v]) => v));
      const { contact } = await call('/contacts/', { method: 'POST', body });
      return contact;
    },

    async contact(contactId) {
      try {
        const { contact } = await call(`/contacts/${contactId}`);
        return contact || null;
      } catch (e) {
        if (e.status === 404 || e.status === 400) return null;
        throw e;
      }
    },

    // Free-text search: name, email or phone.
    async searchContacts(query, limit = 10) {
      const { contacts = [] } = await call('/contacts/search', { method: 'POST', body: { locationId, pageLimit: limit, query } });
      return contacts;
    },

    // The contact's deals in the sales pipeline that are still live (open or won), newest first.
    async salesDeals(contactId) {
      const q = new URLSearchParams({ location_id: locationId, contact_id: contactId, pipeline_id: cfg.ghl.salesPipelineId, status: 'all', limit: '20' });
      const { opportunities = [] } = await call(`/opportunities/search?${q}`);
      return opportunities
        .filter((o) => o.pipelineId === cfg.ghl.salesPipelineId && ['open', 'won'].includes(o.status))
        .sort((a, b) => Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0));
    },

    async opportunity(id) {
      const { opportunity } = await call(`/opportunities/${id}`);
      return opportunity;
    },

    // customFields: { fieldId: value }. With Version 2021-07-28 GHL reads `field_value` (v3 renamed it fieldValue).
    async updateOpportunity(id, { customFields = {}, ...rest }) {
      const list = Object.entries(customFields).map(([fid, value]) => ({ id: fid, field_value: value }));
      return call(`/opportunities/${id}`, { method: 'PUT', body: { ...rest, ...(list.length ? { customFields: list } : {}) } });
    },

    async updateContact(id, { customFields = {} }) {
      const list = Object.entries(customFields).map(([fid, value]) => ({ id: fid, field_value: value }));
      if (!list.length) return null;
      return call(`/contacts/${id}`, { method: 'PUT', body: { customFields: list } });
    },

    // Every appointment on the contact, any calendar (GHL returns { events: [...] }).
    async contactAppointments(contactId) {
      const { events = [] } = await call(`/contacts/${contactId}/appointments`);
      return events;
    },

    async users() {
      if (!usersList) usersList = call(`/users/?${new URLSearchParams({ locationId })}`).then((r) => (r.users || []).filter((u) => !u.deleted));
      return usersList;
    },

    // Every calendar in the location, with its group and team members (cached per request).
    async calendars() {
      if (!calendarList) calendarList = call(`/calendars/?${new URLSearchParams({ locationId })}`, { version: CAL_VERSION }).then((r) => r.calendars || []);
      return calendarList;
    },

    // The program tag the agreement workflow branches on.
    async addTags(contactId, tags) {
      return call(`/contacts/${contactId}/tags`, { method: 'POST', body: { tags } });
    },
    async removeTags(contactId, tags) {
      return call(`/contacts/${contactId}/tags`, { method: 'DELETE', body: { tags } });
    },

    // Payment transactions (GHL checkouts), for one contact or since a day (YYYY-MM-DD), newest first.
    async transactions({ contactId = null, startAt = null } = {}) {
      const out = [];
      for (let offset = 0; offset < 1000; offset += 100) {
        const q = new URLSearchParams({ altId: locationId, altType: 'location', limit: '100', offset: String(offset) });
        if (contactId) q.set('contactId', contactId);
        if (startAt) q.set('startAt', startAt);
        const { data = [], totalCount = 0 } = await call(`/payments/transactions?${q}`);
        out.push(...data);
        if (!data.length || out.length >= totalCount) break;
      }
      return out;
    },

    async addNote(contactId, body) {
      return call(`/contacts/${contactId}/notes`, { method: 'POST', body: { body } });
    },

    contactUrl: (contactId) => `${cfg.ghl.appBaseUrl}/v2/location/${locationId}/contacts/detail/${contactId}`,
  };
}
