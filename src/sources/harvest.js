export async function getHarvestHours(projectId, token, accountId) {
  if (!projectId) throw new Error('Missing harvestProjectId');

  const now = new Date();
  const from = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  const to = now.toISOString().slice(0, 10);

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
    const key = e.spent_date;
    byDay.set(key, (byDay.get(key) || 0) + e.hours);
  }
  const worklog = [...byDay.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .slice(0, 10)
    .map(([date, hours]) => `${date}|${Math.round(hours * 10) / 10}`)
    .join(';');

  return { hoursUsed, worklog, entryCount: entries.length };
}
