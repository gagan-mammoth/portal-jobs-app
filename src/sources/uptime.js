export async function checkUptime(domain) {
  const url = `https://${domain}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const started = Date.now();
    try {
      const res = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        headers: { 'User-Agent': 'MammothPortal/1.0' },
        signal: AbortSignal.timeout(15000)
      });
      const ms = Date.now() - started;
      if (res.ok) return { up: true, ms, status: res.status };
      if (attempt === 1) return { up: false, ms, status: res.status };
    } catch (err) {
      if (attempt === 1) return { up: false, ms: 0, status: err.name === 'TimeoutError' ? 'timeout' : 'error' };
    }
    await new Promise(r => setTimeout(r, 10000));
  }
}
