const FIELD_NAME = 'Portal Status';
const ACTIVE = 'active';
const UPNEXT = 'inactive';

function clean(text) {
  return String(text || '').replace(/[|;]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);
}

export async function getAsanaTasks(projectId, token) {
  if (!projectId) throw new Error('Missing asanaProjectId');

  const fields = 'name,completed,completed_at,due_on,custom_fields.name,custom_fields.display_value';
  const tasks = [];
  let url = `https://app.asana.com/api/1.0/projects/${projectId}/tasks?opt_fields=${fields}&limit=100`;

  while (url) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`Asana ${res.status}: ${await res.text()}`);
    const body = await res.json();
    tasks.push(...body.data);
    url = body.next_page ? body.next_page.uri : null;
  }

  const cutoff = Date.now() - 30 * 86400000;
  const statusOf = task => {
    const field = (task.custom_fields || []).find(f => f.name === FIELD_NAME);
    return (field && field.display_value ? field.display_value : '').trim().toLowerCase();
  };

  const inProgress = [];
  const upNext = [];
  const done = [];

  for (const task of tasks) {
    const status = statusOf(task);
    if (!status) continue;
    if (task.completed) {
      if (task.completed_at && new Date(task.completed_at).getTime() >= cutoff) {
        done.push({ name: clean(task.name), date: task.completed_at.slice(0, 10) });
      }
      continue;
    }
    if (status === ACTIVE) inProgress.push({ name: clean(task.name), date: task.due_on || '' });
    else if (status === UPNEXT) upNext.push({ name: clean(task.name), date: task.due_on || '' });
  }

  const byDate = (a, b) => {
    if (!a.date) return 1;
    if (!b.date) return -1;
    return a.date.localeCompare(b.date);
  };

  inProgress.sort(byDate);
  upNext.sort(byDate);
  done.sort((a, b) => b.date.localeCompare(a.date));

  const encode = (group, items) =>
    items.map(it => `${group}|${it.name}|${it.date}`).join(';');

  const parts = [
    encode('now', inProgress),
    encode('next', upNext.slice(0, 3)),
    encode('done', done.slice(0, 5))
  ].filter(Boolean);

  const extra = Math.max(upNext.length - 3, 0);
  if (extra) parts.push(`more|${extra}|`);

  return {
    encoded: parts.join(';'),
    counts: { inProgress: inProgress.length, upNext: upNext.length, done: done.length }
  };
}
