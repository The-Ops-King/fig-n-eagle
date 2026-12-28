// Minimal GoHighLevel API v2 client (Private Integration Token).
const BASE = 'https://services.leadconnectorhq.com';
const CAL_VERSION = '2021-04-15';
const CONTACT_VERSION = '2021-07-28';

export class GhlError extends Error {
  constructor(status, body, path) {
    super(`GHL ${status} on ${path}: ${typeof body === 'string' ? body : JSON.stringify(body)}`.slice(0, 500));
    this.status = status;
    this.body = body;
  }
}

export function ghlClient(cfg, { fetchImpl = fetch, token = process.env[cfg.ghl.tokenEnv] } = {}) {
  if (!token) throw new Error(`Missing env ${cfg.ghl.tokenEnv}`);
  const locationId = cfg.ghl.locationId;
  const calCache = new Map();
  const userCache = new Map();
  let usersList = null;

  async function call(path, { method = 'GET', body, version = CAL_VERSION } = {}) {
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

  const iso = (ms) => new Date(ms).toISOString();

  return {
    async calendar(calendarId) {
      if (!calCache.has(calendarId)) {
        const { calendar } = await call(`/calendars/${calendarId}`);
        calCache.set(calendarId, calendar);
      }
      return calCache.get(calendarId);
    },

    // Appointments assigned to a user across all calendars. On-call shifts are appointments too,
    // so they're excluded by default: they aren't calls.
    async userEvents(userId, startMs, endMs, { includeOnCall = false } = {}) {
      const q = new URLSearchParams({ locationId, userId, startTime: String(startMs), endTime: String(endMs) });
      const { events = [] } = await call(`/calendars/events?${q}`);
      return events.filter((e) => !e.deleted && !['cancelled', 'invalid'].includes(e.appointmentStatus)
        && (includeOnCall || e.calendarId !== cfg.ghl.onCall?.calendarId));
    },

    // Every event on one calendar in a window (all statuses).
    async calendarEvents(calendarId, startMs, endMs) {
      const q = new URLSearchParams({ locationId, calendarId, startTime: String(startMs), endTime: String(endMs) });
      const { events = [] } = await call(`/calendars/events?${q}`);
      return events.filter((e) => !e.deleted);
    },

    // The user's working-hours schedules (GHL "Availability"). Each has weekly `wday` rules,
    // optional `date` overrides, an IANA timezone and the calendars it applies to.
    async userSchedules(userId) {
      const q = new URLSearchParams({ locationId, userId, limit: '50' });
      const { schedules = [] } = await call(`/calendars/schedules/search?${q}`, { version: 'v3' });
      return schedules.filter((s) => !s.deleted);
    },
    // An on-call shift: an appointment on the dedicated "Hot Swap On-Call" calendar, assigned to
    // the person. Appointments sync to their Google Calendar and make them busy for round robin.
    async createOnCall({ userId, startMs, endMs, title }) {
      const { calendarId, contactId } = cfg.ghl.onCall || {};
      if (!calendarId || !contactId) throw new Error(`Config ${cfg.client}: ghl.onCall.calendarId/contactId required`);
      const res = await call('/calendars/events/appointments', {
        method: 'POST',
        body: {
          calendarId, locationId, contactId, assignedUserId: userId, title,
          startTime: iso(startMs), endTime: iso(endMs),
          appointmentStatus: 'confirmed', ignoreFreeSlotValidation: true, toNotify: false,
        },
      });
      return res.id || res.appointment?.id;
    },

    // Active calendars in a calendar group (e.g. each closer's personal calendar).
    async calendarsInGroup(groupId) {
      const q = new URLSearchParams({ locationId, groupId });
      const { calendars = [] } = await call(`/calendars/?${q}`);
      return calendars.filter((c) => c.groupId === groupId && c.isActive !== false);
    },

    async userByEmail(email) {
      if (!email) return null;
      if (!usersList) usersList = call(`/users/?${new URLSearchParams({ locationId })}`, { version: CONTACT_VERSION }).then((r) => r.users || []);
      return (await usersList).find((u) => (u.email || '').toLowerCase() === email.toLowerCase() && !u.deleted) || null;
    },

    async user(userId) {
      if (!userCache.has(userId)) userCache.set(userId, call(`/users/${userId}`, { version: CONTACT_VERSION }).catch(() => null));
      return userCache.get(userId);
    },

    // Make a calendar's team exactly `userIds`. Keeps existing members' settings.
    async setCalendarTeam(calendarId, userIds) {
      const { calendar } = await call(`/calendars/${calendarId}`);
      const current = calendar.teamMembers || [];
      const want = new Set(userIds);
      const same = current.length === want.size && current.every((m) => want.has(m.userId));
      if (same) return { changed: false };
      const kept = current.filter((m) => want.has(m.userId)).map((m) => ({ userId: m.userId, priority: m.priority ?? 0.5 }));
      const added = [...want].filter((id) => !current.some((m) => m.userId === id)).map((id) => ({ userId: id, priority: 0.5 }));
      await call(`/calendars/${calendarId}`, { method: 'PUT', body: { teamMembers: [...kept, ...added] } });
      calCache.delete(calendarId);
      return { changed: true, added: added.map((m) => m.userId), removed: current.filter((m) => !want.has(m.userId)).map((m) => m.userId) };
    },

    async blockedSlots(userId, startMs, endMs) {
      const q = new URLSearchParams({ locationId, userId, startTime: String(startMs), endTime: String(endMs) });
      const { events = [] } = await call(`/calendars/blocked-slots?${q}`);
      return events.filter((e) => !e.deleted);
    },


    async deleteEvent(eventId) {
      return call(`/calendars/events/${eventId}`, { method: 'DELETE' });
    },

    async getAppointment(eventId) {
      const res = await call(`/calendars/events/appointments/${eventId}`);
      return res.appointment || res.event || res;
    },

    // Hand an appointment to another user. GHL accepts only members of the appointment's
    // calendar team. No notifications. The time stays, but GHL replaces the Zoom meeting, so the
    // prospect's old link stops working.
    async setAppointmentOwner(eventId, userId) {
      return call(`/calendars/events/appointments/${eventId}`, { method: 'PUT', body: { assignedUserId: userId, ignoreFreeSlotValidation: true, toNotify: false } });
    },

    // Hand over an appointment that is already over, moving it to another calendar when the new
    // owner isn't on its current one. Sending the address it already has keeps the original
    // meeting link on the record.
    async transferPastAppointment(eventId, { userId, calendarId, address }) {
      return call(`/calendars/events/appointments/${eventId}`, {
        method: 'PUT',
        body: {
          assignedUserId: userId, ignoreFreeSlotValidation: true, toNotify: false,
          ...(calendarId ? { calendarId } : {}),
          ...(address ? { address, meetingLocationType: 'custom' } : {}),
        },
      });
    },

    async setAppointmentTitle(eventId, title) {
      return call(`/calendars/events/appointments/${eventId}`, { method: 'PUT', body: { title, ignoreFreeSlotValidation: true } });
    },

    // null when the event no longer exists.
    async findEvent(eventId) {
      try { return await this.getAppointment(eventId); } catch (e) {
        if (e.status === 404 || e.status === 400) return null;
        throw e;
      }
    },

    // Open deals for a contact, newest first, optionally limited to some pipelines.
    async openOpportunities(contactId, pipelineIds = []) {
      const q = new URLSearchParams({ location_id: locationId, contact_id: contactId, status: 'open', limit: '20' });
      const { opportunities = [] } = await call(`/opportunities/search?${q}`, { version: CONTACT_VERSION });
      return opportunities
        .filter((o) => !pipelineIds.length || pipelineIds.includes(o.pipelineId))
        .sort((a, b) => Date.parse(b.updatedAt || b.createdAt || 0) - Date.parse(a.updatedAt || a.createdAt || 0));
    },

    // The contact's newest deal in some pipelines, whatever its status (a deal won on the call is
    // no longer open).
    async latestOpportunity(contactId, pipelineIds = []) {
      const q = new URLSearchParams({ location_id: locationId, contact_id: contactId, status: 'all', limit: '20' });
      const { opportunities = [] } = await call(`/opportunities/search?${q}`, { version: CONTACT_VERSION });
      return opportunities
        .filter((o) => !pipelineIds.length || pipelineIds.includes(o.pipelineId))
        .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0))[0] || null;
    },

    async contactOwner(contactId) {
      const { contact } = await call(`/contacts/${contactId}`, { version: CONTACT_VERSION });
      return contact?.assignedTo || null;
    },

    async setOpportunityOwner(opportunityId, userId) {
      return call(`/opportunities/${opportunityId}`, { method: 'PUT', version: CONTACT_VERSION, body: { assignedTo: userId } });
    },

    async setContactOwner(contactId, userId) {
      return call(`/contacts/${contactId}`, { method: 'PUT', version: CONTACT_VERSION, body: { assignedTo: userId } });
    },

    async addTags(contactId, tags) {
      return call(`/contacts/${contactId}/tags`, { method: 'POST', version: CONTACT_VERSION, body: { tags } });
    },

    async removeTags(contactId, tags) {
      return call(`/contacts/${contactId}/tags`, { method: 'DELETE', version: CONTACT_VERSION, body: { tags } });
    },

    async addNote(contactId, body, userId) {
      return call(`/contacts/${contactId}/notes`, { method: 'POST', version: CONTACT_VERSION, body: { body, ...(userId ? { userId } : {}) } });
    },


    async contactName(contactId) {
      const { contact } = await call(`/contacts/${contactId}`, { version: CONTACT_VERSION });
      return [contact?.firstName, contact?.lastName].filter(Boolean).join(' ') || contact?.email || 'Unknown contact';
    },
  };
}
