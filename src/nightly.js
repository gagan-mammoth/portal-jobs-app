import 'dotenv/config';
import { google } from 'googleapis';
import { getGa4 } from './sources/ga4.js';
import { checkUptime } from './sources/uptime.js';
import { checkSsl } from './sources/ssl.js';
import { getFormSubmissions } from './sources/webflow-forms.js';
import { getHarvestHours } from './sources/harvest.js';
import { getAsanaTasks } from './sources/asana.js';
import { raiseAlerts } from './alerts.js';

const RETRY_DELAY_MS = 3000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function alertAndExit(source, message) {
  console.error(`${source} — ${message}`);
  try {
    await raiseAlerts([{ client: 'All clients', source, message }], process.env.ASANA_ALERT_PROJECT, process.env.ASANA_TOKEN);
  } catch (err) {
    console.error(`Could not raise Asana alert — ${err.message}`);
  }
  process.exit(1);
}

async function loadClients() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error('Missing SUPABASE_URL or SUPABASE_SECRET_KEY');
  let lastError;
  for (let i = 0; i < 2; i++) {
    try {
      const res = await fetch(`${url}/rest/v1/clients?active=eq.true&select=*&order=id`, {
        headers: { apikey: key, Accept: 'application/json' }
      });
      if (!res.ok) throw new Error(`Supabase clients ${res.status}: ${await res.text()}`);
      return (await res.json()).map((r) => ({
        id: r.id,
        name: r.name,
        domain: r.domain ?? '',
        ga4PropertyId: r.ga4_property_id ?? '',
        cmsItemId: r.cms_item_id ?? '',
        sheetId: r.sheet_id ?? '',
        webflowSiteId: r.webflow_site_id ?? '',
        tokenEnv: r.token_env ?? '',
        harvestProjectId: r.harvest_project_id ?? '',
        retainerHours: r.retainer_hours ?? '',
        asanaProjectId: r.asana_project_id ?? ''
      }));
    } catch (err) {
      lastError = err;
      if (i === 0) await sleep(RETRY_DELAY_MS);
    }
  }
  throw lastError;
}

let clients = [];
try {
  clients = await loadClients();
} catch (err) {
  await alertAndExit('Supabase', err.message);
}
if (!clients.length) await alertAndExit('Supabase', 'No active clients in the clients table');

const auth = new google.auth.GoogleAuth({
  keyFile: process.env.GOOGLE_APPLICATION_CREDENTIALS,
  scopes: [
    'https://www.googleapis.com/auth/analytics.readonly',
    'https://www.googleapis.com/auth/spreadsheets'
  ]
});
const analytics = google.analyticsdata({ version: 'v1beta', auth });
const sheets = google.sheets({ version: 'v4', auth });

async function attempt(source, fn, problems) {
  try {
    return await fn();
  } catch (first) {
    await sleep(RETRY_DELAY_MS);
    try {
      return await fn();
    } catch (err) {
      problems.push({ source, message: err.message });
      return null;
    }
  }
}

async function writeDailyRow(sheetId, row) {
  const { data } = await sheets.spreadsheets.values.get({ spreadsheetId: sheetId, range: 'daily!A:A' });
  const dates = (data.values || []).map((r) => r[0]);
  const existing = dates.indexOf(row[0]);
  if (existing > -1) {
    await sheets.spreadsheets.values.update({
      spreadsheetId: sheetId,
      range: `daily!A${existing + 1}`,
      valueInputOption: 'RAW',
      requestBody: { values: [row] }
    });
    return 'updated';
  }
  await sheets.spreadsheets.values.append({
    spreadsheetId: sheetId,
    range: 'daily!A:L',
    valueInputOption: 'RAW',
    requestBody: { values: [row] }
  });
  return 'appended';
}

async function updateItem(itemId, fieldData) {
  const res = await fetch(
    `https://api.webflow.com/v2/collections/${process.env.WEBFLOW_CLIENTS_COLLECTION}/items/${itemId}/live`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${process.env.WEBFLOW_PORTAL_TOKEN}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ fieldData })
    }
  );
  if (!res.ok) throw new Error(`Webflow ${res.status}: ${await res.text()}`);
}

function setupGaps(client) {
  const gaps = [];
  if (!client.cmsItemId) gaps.push('cms_item_id is empty, so the portal page cannot be updated');
  if (!client.sheetId) gaps.push('sheet_id is empty');
  if (!client.domain) gaps.push('domain is empty');
  if (!client.ga4PropertyId) gaps.push('ga4_property_id is empty');
  if (!client.asanaProjectId) gaps.push('asana_project_id is empty');
  if (!client.harvestProjectId) gaps.push('harvest_project_id is empty, so hours are not updating');
  if (!client.tokenEnv) gaps.push('token_env is empty');
  else if (!process.env[client.tokenEnv]) gaps.push(`GitHub secret ${client.tokenEnv} is missing (add it to the repo secrets and to the env block in nightly.yml)`);
  return gaps;
}

const skip = () => Promise.resolve(null);
const allProblems = [];
const cmsFailures = [];

for (const client of clients) {
  const problems = [];
  const gaps = setupGaps(client);
  if (gaps.length) problems.push({ source: 'Setup', message: gaps.join('\n') });

  const has = {
    ga4: Boolean(client.ga4PropertyId),
    site: Boolean(client.domain),
    forms: Boolean(client.webflowSiteId && client.tokenEnv && process.env[client.tokenEnv]),
    harvest: Boolean(client.harvestProjectId),
    asana: Boolean(client.asanaProjectId)
  };

  const [ga4, uptime, ssl, forms, harvest, asana] = await Promise.all([
    has.ga4 ? attempt('GA4', () => getGa4(analytics, client.ga4PropertyId), problems) : skip(),
    has.site ? attempt('uptime', () => checkUptime(client.domain), problems) : skip(),
    has.site ? attempt('SSL', () => checkSsl(client.domain), problems) : skip(),
    has.forms ? attempt('Webflow forms', () => getFormSubmissions(client.webflowSiteId, process.env[client.tokenEnv]), problems) : skip(),
    has.harvest ? attempt('Harvest', () => getHarvestHours(client.harvestProjectId, process.env.HARVEST_TOKEN, process.env.HARVEST_ACCOUNT_ID), problems) : skip(),
    has.asana ? attempt('Asana', () => getAsanaTasks(client.asanaProjectId, process.env.ASANA_TOKEN), problems) : skip()
  ]);

  const rowDate = ga4
    ? ga4.yesterday.date
    : new Date(Date.now() - 86400000).toISOString().slice(0, 10);

  const action = client.sheetId
    ? await attempt('Sheet', () => writeDailyRow(client.sheetId, [
        rowDate,
        ga4 ? ga4.yesterday.sessions : '',
        ga4 ? ga4.monthTotal : '',
        uptime ? (uptime.up ? 1 : 0) : '',
        uptime ? uptime.ms : '',
        ssl && ssl.days != null ? ssl.days : '',
        forms ? forms.yesterday : '',
        harvest ? harvest.hoursUsed : '',
        ga4 ? ga4.counts.newUsers : '',
        ga4 ? ga4.counts.returningUsers : '',
        ga4 ? ga4.counts.mobile : '',
        ga4 ? ga4.counts.desktop : ''
      ]), problems)
    : null;

  const staleSources = new Set(
    problems
      .map((p) => p.source)
      .filter((source) => !['Sheet', 'Webflow CMS', 'Setup'].includes(source))
  );
  if (!ga4) staleSources.add('GA4');
  if (!uptime) staleSources.add('uptime');
  if (!ssl || ssl.days == null) staleSources.add('SSL');
  if (!forms) staleSources.add('Webflow forms');
  if (!harvest) staleSources.add('Harvest');
  if (!asana) staleSources.add('Asana');

  const fieldData = { 'last-updated': new Date().toISOString(), 'stale': [...staleSources].join(',') };

  if (ga4) Object.assign(fieldData, {
    'sessions-month': ga4.monthTotal,
    'sessions-30d': ga4.series,
    'top-pages': ga4.topPages,
    'sources': ga4.sources,
    'device-split': ga4.deviceSplit,
    'new-returning': ga4.newReturning,
    'new-pct': ga4.newPct
  });

  if (uptime) Object.assign(fieldData, {
    'site-up': uptime.up,
    'response-ms': uptime.ms
  });

  if (ssl && ssl.days != null) fieldData['ssl-days'] = ssl.days;

  if (forms) Object.assign(fieldData, {
    'forms-month': forms.monthTotal,
    'forms-30d-2': forms.series
  });

  if (harvest) Object.assign(fieldData, {
    'hours-used': harvest.hoursUsed,
    'retainer-hours': client.retainerHours,
    'worklog': harvest.worklog
  });

  if (asana) fieldData['tasks'] = asana.encoded;

  if (client.cmsItemId) {
    await attempt('Webflow CMS', () => updateItem(client.cmsItemId, fieldData), problems);
    if (problems.some((p) => p.source === 'Webflow CMS')) cmsFailures.push(client.name);
  } else {
    cmsFailures.push(client.name);
  }

  const parts = [
    ga4 ? `${ga4.monthTotal} sessions` : 'GA4 —',
    uptime ? (uptime.up ? `UP ${uptime.ms}ms` : `DOWN (${uptime.status})`) : 'uptime —',
    ssl && ssl.days != null ? `SSL ${ssl.days}d` : 'SSL —',
    forms ? `${forms.monthTotal} forms` : 'forms —',
    harvest ? `${harvest.hoursUsed}/${client.retainerHours}h` : 'hours —',
    asana ? `${asana.counts.inProgress} active, ${asana.counts.upNext} queued` : 'tasks —',
    action ? `row ${action}` : 'row —',
    cmsFailures.includes(client.name) ? 'portal NOT updated' : 'portal updated'
  ];

  console.log(`${client.name}: ${parts.join(' | ')}`);

  for (const p of problems) {
    console.error(`  ${client.name} · ${p.source} — ${p.message.replace(/\n/g, '; ')}`);
    allProblems.push({ client: client.name, ...p });
  }
}

if (allProblems.length) {
  console.error(`\n${allProblems.length} problem(s) across ${clients.length} client(s). Details are in the Asana alert tasks.`);
  try {
    const result = await raiseAlerts(allProblems, process.env.ASANA_ALERT_PROJECT, process.env.ASANA_TOKEN);
    console.error(`Asana alerts: ${result.created} opened, ${result.commented} updated.`);
  } catch (err) {
    console.error(`Could not raise Asana alerts — ${err.message}`);
    process.exitCode = 1;
  }
}

if (cmsFailures.length) {
  console.error(`Portal pages not updated for: ${cmsFailures.join(', ')}`);
  process.exitCode = 1;
}
