export async function getFormSubmissions(siteId, token, days = 30) {
  const since = new Date(Date.now() - days * 86400000);
  since.setUTCHours(0, 0, 0, 0);

  const formsRes = await fetch(`https://api.webflow.com/v2/sites/${siteId}/forms`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (!formsRes.ok) throw new Error(`Webflow forms ${formsRes.status}: ${await formsRes.text()}`);
  const forms = (await formsRes.json()).forms || [];

  const dates = [];
  for (const form of forms) {
    let offset = 0;
    while (true) {
      const url = `https://api.webflow.com/v2/forms/${form.id}/submissions?limit=100&offset=${offset}`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(`Webflow submissions ${res.status}: ${await res.text()}`);
      const body = await res.json();
      const batch = body.formSubmissions || [];
      let reachedOlder = false;
      for (const sub of batch) {
        const d = new Date(sub.dateSubmitted);
        if (d < since) { reachedOlder = true; continue; }
        dates.push(d.toISOString().slice(0, 10));
      }
      offset += batch.length;
      if (batch.length < 100 || reachedOlder || offset >= (body.pagination?.total ?? 0)) break;
      await new Promise(r => setTimeout(r, 1000));
    }
    await new Promise(r => setTimeout(r, 1000));
  }

  const counts = new Map();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    counts.set(d, 0);
  }
  for (const d of dates) if (counts.has(d)) counts.set(d, counts.get(d) + 1);

  const monthPrefix = new Date().toISOString().slice(0, 7);
  return {
    series: [...counts.values()].join(','),
    monthTotal: dates.filter(d => d.startsWith(monthPrefix)).length,
    yesterday: counts.get(new Date(Date.now() - 86400000).toISOString().slice(0, 10)) ?? 0
  };
}
