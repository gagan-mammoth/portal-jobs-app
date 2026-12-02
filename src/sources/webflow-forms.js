import { localDate, addDays, monthStart, lastNDates } from '../time.js';

const PAGE = 100;
const MAX_PAGES = 20;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getPage(siteId, token, offset) {
  const res = await fetch(
    `https://api.webflow.com/v2/sites/${siteId}/form_submissions?limit=${PAGE}&offset=${offset}`,
    { headers: { Authorization: `Bearer ${token}` } }
  );
  if (!res.ok) throw new Error(`Webflow submissions ${res.status}: ${await res.text()}`);
  const body = await res.json();
  return { items: body.formSubmissions || [], total: body.pagination?.total ?? 0 };
}

export async function getFormSubmissions(siteId, token, tz, days = 30) {
  const today = localDate(tz);
  const windowStart = addDays(today, -(days - 1));
  const sinceMs = new Date(`${addDays(windowStart, -1)}T00:00:00Z`).getTime();
  const time = (s) => new Date(s.dateSubmitted).getTime();

  const seen = new Map();
  const keep = (items) => {
    for (const s of items) seen.set(s.id || `${s.dateSubmitted}|${seen.size}`, s);
  };

  const first = await getPage(siteId, token, 0);
  keep(first.items);
  const total = first.total;

  if (total > first.items.length && first.items.length) {
    const newestFirst = time(first.items[0]) >= time(first.items[first.items.length - 1]);
    let pages = 1;
    if (newestFirst) {
      let offset = first.items.length;
      let oldest = time(first.items[first.items.length - 1]);
      while (offset < total && oldest >= sinceMs && pages < MAX_PAGES) {
        await sleep(1000);
        const { items } = await getPage(siteId, token, offset);
        if (!items.length) break;
        keep(items);
        oldest = Math.min(...items.map(time));
        offset += items.length;
        pages++;
      }
    } else {
      let offset = Math.max(total - PAGE, 0);
      while (offset > 0 && pages < MAX_PAGES) {
        await sleep(1000);
        const { items } = await getPage(siteId, token, offset);
        if (!items.length) break;
        keep(items);
        pages++;
        if (Math.min(...items.map(time)) < sinceMs) break;
        offset = Math.max(offset - PAGE, 0);
      }
    }
    if (pages >= MAX_PAGES) console.warn(`  Webflow forms: stopped after ${MAX_PAGES} pages for site ${siteId}`);
  }

  const dates = [...seen.values()]
    .filter((s) => s.dateSubmitted)
    .map((s) => localDate(tz, new Date(s.dateSubmitted)));

  const counts = new Map(lastNDates(today, days).map((d) => [d, 0]));
  for (const d of dates) if (counts.has(d)) counts.set(d, counts.get(d) + 1);

  const start = monthStart(tz);
  return {
    series: [...counts.values()].join(','),
    monthTotal: dates.filter((d) => d >= start && d <= today).length,
    yesterday: counts.get(addDays(today, -1)) ?? 0
  };
}
