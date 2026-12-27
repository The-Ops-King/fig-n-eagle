// US holidays a client can turn on-call off for (config `coverage.holidays`), worked out for any
// year. The holiday itself, not the "observed" weekday when it lands on a weekend.
import { addDays, weekdayOf } from './time.js';

const key = (year, month, day) => `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
const nth = (year, month, weekday, n) => {
  const first = key(year, month, 1);
  return addDays(first, ((weekday - weekdayOf(first) + 7) % 7) + 7 * (n - 1));
};

export const HOLIDAYS = {
  'new-years-day': { name: "New Year's Day", on: (y) => key(y, 1, 1) },
  'memorial-day': { name: 'Memorial Day', on: (y) => addDays(nth(y, 6, 1, 1), -7) }, // last Monday of May
  'independence-day': { name: 'July 4', on: (y) => key(y, 7, 4) },
  'labor-day': { name: 'Labor Day', on: (y) => nth(y, 9, 1, 1) },
  thanksgiving: { name: 'Thanksgiving', on: (y) => nth(y, 11, 4, 4) },
  'christmas-day': { name: 'Christmas Day', on: (y) => key(y, 12, 25) },
};

// Name of the holiday on `day` (YYYY-MM-DD) if it's one of `ids`, else null.
export function holidayOn(day, ids = []) {
  const year = Number(day.slice(0, 4));
  const id = ids.find((i) => HOLIDAYS[i].on(year) === day);
  return id ? HOLIDAYS[id].name : null;
}
