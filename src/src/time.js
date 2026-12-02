export const DEFAULT_TZ = 'America/Whitehorse';

const formatters = new Map();

function formatter(tz) {
  if (!formatters.has(tz)) {
    formatters.set(tz, new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }));
  }
  return formatters.get(tz);
}

export function isValidTimeZone(tz) {
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

export function localDate(tz, date = new Date()) {
  const parts = Object.fromEntries(formatter(tz).formatToParts(date).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function addDays(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function monthStart(tz, date = new Date()) {
  return `${localDate(tz, date).slice(0, 7)}-01`;
}

export function lastNDates(endYmd, n) {
  return Array.from({ length: n }, (_, i) => addDays(endYmd, i - n + 1));
}
