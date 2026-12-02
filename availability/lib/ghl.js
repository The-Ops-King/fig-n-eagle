// Minimal read-only GoHighLevel API v2 client (Private Integration Token, calendars.readonly).
const BASE = 'https://services.leadconnectorhq.com';
const VERSION = '2021-04-15';

export function ghlClient(token, { fetchImpl = fetch } = {}) {
  if (!token) throw new Error('Missing GHL token');

  async function get(path) {
    for (let attempt = 0; ; attempt++) {
      const res = await fetchImpl(BASE + path, {
        headers: { Authorization: `Bearer ${token}`, Version: VERSION, Accept: 'application/json' },
      });
      if ((res.status === 429 || res.status >= 500) && attempt < 5) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const wait = retryAfter > 0 ? Math.min(retryAfter * 1000, 10_000) : 1000 * 2 ** attempt;
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      const text = await res.text();
      let json;
      try { json = text ? JSON.parse(text) : {}; } catch { json = text; }
      if (!res.ok) throw new Error(`GHL ${res.status} on ${path.split('?')[0]}: ${typeof json === 'string' ? json : JSON.stringify(json)}`.slice(0, 300));
      return json;
    }
  }

  return {
    async calendar(id) {
      const { calendar } = await get(`/calendars/${id}`);
      if (!calendar) throw new Error(`Calendar ${id} not found`);
      return calendar;
    },
    // Bookable start times (ms) for one team member on one calendar. GHL applies working hours,
    // existing appointments, blocks, minimum notice and the date range.
    async freeSlots(calendarId, userId, startMs, endMs, timezone) {
      const q = new URLSearchParams({ startDate: String(startMs), endDate: String(endMs), timezone, userId });
      const res = await get(`/calendars/${calendarId}/free-slots?${q}`);
      const out = [];
      for (const [k, v] of Object.entries(res)) {
        if (k === 'traceId' || !Array.isArray(v?.slots)) continue;
        for (const s of v.slots) out.push(Date.parse(s));
      }
      return out;
    },
  };
}
