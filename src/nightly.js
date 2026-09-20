import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { google } from 'googleapis';
import { getGa4 } from './sources/ga4.js';
import { checkUptime } from './sources/uptime.js';
import { checkSsl } from './sources/ssl.js';
import { getFormSubmissions } from './sources/webflow-forms.js';
import { getHarvestHours } from './sources/harvest.js';

const clients = JSON.parse(readFileSync(new URL('../clients.json', import.meta.url)));

const auth = new google.auth.GoogleAuth({
  keyFile: process.env.GOOGLE_APPLICATION_CREDENTIALS,
  scopes: [
    'https://www.googleapis.com/auth/analytics.readonly',
    'https://www.googleapis.com/auth/spreadsheets'
  ]
});
const analytics = google.analyticsdata({ version: 'v1beta', auth });
const sheets = google.sheets({ version: 'v4', auth });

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

const failures = [];

for (const client of clients) {
  try {

    const [ga4, uptime, ssl] = await Promise.all([
      getGa4(analytics, client.ga4PropertyId),
      checkUptime(client.domain),
      checkSsl(client.domain)
    ]);

    const forms = await getFormSubmissions(
      client.webflowSiteId,
      process.env[client.tokenEnv]
    );

    const harvest = await getHarvestHours(
      client.harvestProjectId,
      process.env.HARVEST_TOKEN,
      process.env.HARVEST_ACCOUNT_ID
    );

    const action = await writeDailyRow(client.sheetId, [
      ga4.yesterday.date,
      ga4.yesterday.sessions,
      ga4.monthTotal,
      uptime.up ? 1 : 0,
      uptime.ms,
      ssl.days ?? '',
      forms.yesterday,
      harvest.hoursUsed,
      ga4.counts.newUsers,
      ga4.counts.returningUsers,
      ga4.counts.mobile,
      ga4.counts.desktop
    ]);

    await updateItem(client.cmsItemId, {
      'sessions-month': ga4.monthTotal,
      'sessions-30d': ga4.series,
      'site-up': uptime.up,
      'response-ms': uptime.ms,
      'ssl-days': ssl.days ?? 0,
      'forms-month': forms.monthTotal,
      'forms-30d-2': forms.series,
      'hours-used': harvest.hoursUsed,
      'retainer-hours': client.retainerHours,
      'worklog': harvest.worklog,
      'top-pages': ga4.topPages,
      'sources': ga4.sources,
      'device-split': ga4.deviceSplit,
      'new-returning': ga4.newReturning,
      'new-pct': ga4.newPct,
      'last-updated': new Date().toISOString()
    });

    console.log(
      `${client.name}: ${ga4.monthTotal} sessions | ${uptime.up ? 'UP' : `DOWN (${uptime.status})`} ${uptime.ms}ms | SSL ${ssl.days ?? '?'}d | ${forms.monthTotal} forms | ${harvest.hoursUsed}/${client.retainerHours}h | row ${action}`
    );
  } catch (err) {
    failures.push(`${client.name}: ${err.message}`);
    console.error(`${client.name}: FAILED — ${err.message}`);
  }
}

if (failures.length) {
  console.error(`\n${failures.length} of ${clients.length} clients failed.`);
  process.exitCode = 1;
}
