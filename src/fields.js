import 'dotenv/config';

const res = await fetch(`https://api.webflow.com/v2/collections/${process.env.WEBFLOW_CLIENTS_COLLECTION}`, {
  headers: { Authorization: `Bearer ${process.env.WEBFLOW_PORTAL_TOKEN}` }
});
if (!res.ok) throw new Error(`Webflow ${res.status}: ${await res.text()}`);
const data = await res.json();
for (const f of data.fields) console.log(f.slug.padEnd(24), f.type);
