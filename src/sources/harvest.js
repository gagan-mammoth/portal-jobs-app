import { localDate, monthStart } from '../time.js';

export async function getHarvestHours(projectId, token, accountId, tz) {
  if (!projectId) throw new Error('Missing harvestProjectId');

  const from = monthStart(tz);
  const to = localDate(tz);

  const entries = [];
  let page = 1;
  while (true) {
    const url = `https://api.harvestapp.com/v2/time_entries?project_id=${projectId}&from=${from}&to=${to}&page=${page}&per_page=100`;
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        'Harvest-Account-Id': accountId,
        'User-Agent': 'MammothPortal (gagan@mammothagency.ca)'
      }
    });
    if (!res.ok) throw new Error(`Harvest ${res.status}: ${await res.text()}`);
    const body = await res.json();
    entries.push(...body.time_entries);
    if (!body.next_page) break;
    page = body.next_page;
  }

  const hoursUsed = Math.round(entries.reduce((sum, e) => sum + e.hours, 0) * 10) / 10;

  const byDay = new Map();
  for (const e of entries) {
    byDay.set(e.spent_date, (byDay.get(e.spent_date) || 0) + e.hours);
  }
  const worklog = [...byDay.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 10)
    .map(([date, hours]) => `${date}|${Math.round(hours * 10) / 10}`)
    .join(';');

  return { hoursUsed, worklog, entryCount: entries.length };
}
