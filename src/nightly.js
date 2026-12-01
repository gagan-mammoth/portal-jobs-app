import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { google } from 'googleapis';
import { getGa4 } from './sources/ga4.js';
import { checkUptime } from './sources/uptime.js';
import { checkSsl } from './sources/ssl.js';
import { getFormSubmissions } from './sources/webflow-forms.js';
import { getHarvestHours } from './sources/harvest.js';
import { getAsanaTasks } from './sources/asana.js';
import { raiseAlerts } from './alerts.js';

const SB_URL = process.env.SUPABASE_URL;
const SB_KEY = process.env.SUPABASE_SECRET_KEY;
if (!SB_URL || !SB_KEY) throw new Error('Missing SUPABASE_URL or SUPABASE_SECRET_KEY');
const sbRes = await fetch(`${SB_URL}/rest/v1/clients?active=eq.true&select=*&order=id`, {
  headers: { apikey: SB_KEY, Accept: 'application/json' }
});
if (!sbRes.ok) throw new Error(`Supabase clients ${sbRes.status}: ${await sbRes.text()}`);
const clients = (await sbRes.json()).map((r) => ({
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
if (!clients.length) throw new Error('No active clients in Supabase');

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
  } catch (err) {
    problems.push({ source, message: err.message });
    return null;
  }
}

async function writeDailyRow(sheetId, row) {
  const { data } = await sheets.spreadsheets.values.get({ spreadsheetId: sheetId, range: 'daily!A:A' });
  const dates = (data.values || []).map(r => r[0]);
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

const allProblems = [];

for (const client of clients) {
  const problems = [];

  const [ga4, uptime, ssl, forms, harvest, asana] = await Promise.all([
    attempt('GA4', () => getGa4(analytics, client.ga4PropertyId), problems),
    attempt('uptime', () => checkUptime(client.domain), problems),
    attempt('SSL', () => checkSsl(client.domain), problems),
    attempt('Webflow forms', () => getFormSubmissions(client.webflowSiteId, process.env[client.tokenEnv]), problems),
    attempt('Harvest', () => getHarvestHours(client.harvestProjectId, process.env.HARVEST_TOKEN, process.env.HARVEST_ACCOUNT_ID), problems),
    attempt('Asana', () => getAsanaTasks(client.asanaProjectId, process.env.ASANA_TOKEN), problems)
  ]);

  const rowDate = ga4
    ? ga4.yesterday.date
    : new Date(Date.now() - 86400000).toISOString().slice(0, 10);

  const action = await attempt('Sheet', () => writeDailyRow(client.sheetId, [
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
  ]), problems);

  const stale = problems
    .map(p => p.source)
    .filter(source => source !== 'Sheet' && source !== 'Webflow CMS')
    .join(',');

  const fieldData = { 'last-updated': new Date().toISOString(), 'stale': stale };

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

  await attempt('Webflow CMS', () => updateItem(client.cmsItemId, fieldData), problems);

  const parts = [
    ga4 ? `${ga4.monthTotal} sessions` : 'GA4 —',
    uptime ? (uptime.up ? `UP ${uptime.ms}ms` : `DOWN (${uptime.status})`) : 'uptime —',
    ssl && ssl.days != null ? `SSL ${ssl.days}d` : 'SSL —',
    forms ? `${forms.monthTotal} forms` : 'forms —',
    harvest ? `${harvest.hoursUsed}/${client.retainerHours}h` : 'hours —',
    asana ? `${asana.counts.inProgress} active, ${asana.counts.upNext} queued` : 'tasks —',
    action ? `row ${action}` : 'row —'
  ];

  console.log(`${client.name}: ${parts.join(' | ')}`);

  for (const p of problems) {
    console.error(`  ${client.name} \u00b7 ${p.source} — ${p.message}`);
    allProblems.push({ client: client.name, ...p });
  }
}

if (allProblems.length) {
  console.error(`\n${allProblems.length} source failure(s) across ${clients.length} client(s).`);
  try {
    const result = await raiseAlerts(allProblems, process.env.ASANA_ALERT_PROJECT, process.env.ASANA_TOKEN);
    console.error(`Asana alerts: ${result.created} opened, ${result.commented} updated.`);
  } catch (err) {
    console.error(`Could not raise Asana alerts — ${err.message}`);
  }
  process.exitCode = 1;
}
