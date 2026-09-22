const API = 'https://app.asana.com/api/1.0';

async function asana(path, token, options = {}) {
  const res = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  if (!res.ok) throw new Error(`Asana ${res.status}: ${await res.text()}`);
  return res.json();
}

export async function raiseAlerts(problems, projectId, token) {
  if (!problems.length) return { created: 0, commented: 0 };
  if (!projectId || !token) throw new Error('Missing ASANA_ALERT_PROJECT or ASANA_TOKEN');

  const open = new Map();
  let url = `/projects/${projectId}/tasks?opt_fields=name,completed&limit=100`;
  while (url) {
    const body = await asana(url, token);
    for (const task of body.data) {
      if (!task.completed) open.set(task.name, task.gid);
    }
    url = body.next_page ? body.next_page.uri.replace(API, '') : null;
  }

  const stamp = new Date().toISOString().replace('T', ' ').slice(0, 16);
  let created = 0;
  let commented = 0;

  for (const p of problems) {
    const name = `Portal: ${p.client} — ${p.source} failing`;
    const gid = open.get(name);
    if (gid) {
      await asana(`/tasks/${gid}/stories`, token, {
        method: 'POST',
        body: JSON.stringify({ data: { text: `Still failing at ${stamp} UTC\n${p.message}` } })
      });
      commented++;
    } else {
      const res = await asana('/tasks', token, {
        method: 'POST',
        body: JSON.stringify({
          data: {
            name,
            notes: `First seen ${stamp} UTC\n\n${p.message}\n\nClose this task once the source is updating again.`,
            projects: [projectId]
          }
        })
      });
      open.set(name, res.data.gid);
      created++;
    }
    await new Promise(r => setTimeout(r, 300));
  }

  return { created, commented };
}
