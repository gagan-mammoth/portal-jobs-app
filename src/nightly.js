import 'dotenv/config';
import { google } from 'googleapis';
import { getGa4 } from './sources/ga4.js';
import { checkUptime } from './sources/uptime.js';
import { checkSsl } from './sources/ssl.js';
import { getFormSubmissions } from './sources/webflow-forms.js';
import { getHarvestHours } from './sources/harvest.js';
import { getAsanaTasks } from './sources/asana.js';
import { raiseAlerts } from './alerts.js';
import { DEFAULT_TZ, isValidTimeZone, localDate, addDays } from './time.js';

const RETRY_DELAY_MS = 3000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const ONLY_CLIENT = String(process.env.CLIENT || '').trim().toLowerCase();
const ALERTS = String(process.env.ALERTS || '').toLowerCase() === 'true';
const DRY_RUN = String(process.env.DRY_RUN || '').toLowerCase() === 'true';

console.log(`Run: ${ONLY_CLIENT || 'all'} · alerts ${ALERTS ? 'on' : 'off'} · dry run ${DRY_RUN ? 'on' : 'off'}`);

async function sendAlerts(problems) {
  if (!ALERTS || DRY_RUN || !problems.length) return null;
  return raiseAlerts(problems, process.env.ASANA_ALERT_PROJECT, process.env.ASANA_TOKEN);
}

async function alertAndExit(source, message) {
  console.error(`${source} — ${message}`);
  try {
    await sendAlerts([{ client: 'All clients', source, message }]);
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
        asanaProjectId: r.asana_project_id ?? '',
        timezone: r.timezone || DEFAULT_TZ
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

if (ONLY_CLIENT) {
  clients = clients.filter((c) => String(c.id).trim().toLowerCase() === ONLY_CLIENT);
  if (!clients.length) {
    console.error(`No active client with id "${ONLY_CLIENT}"`);
    process.exit(1);
  }
}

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

function retainerOf(client) {
  if (client.retainerHours === '' || client.retainerHours == null) return null;
  const n = Number(client.retainerHours);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function setupGaps(client, tzOk) {
  const gaps = [];
  if (!client.cmsItemId) gaps.push('cms_item_id is empty, so the portal page cannot be updated');
  if (!client.sheetId) gaps.push('sheet_id is empty');
  if (!client.domain) gaps.push('domain is empty');
  if (!client.ga4PropertyId) gaps.push('ga4_property_id is empty');
  if (!client.asanaProjectId) gaps.push('asana_project_id is empty');
  if (!client.harvestProjectId) gaps.push('harvest_project_id is empty, so hours are not updating');
  if (retainerOf(client) == null) gaps.push('retainer_hours is empty or not a number above 0');
  if (!tzOk) gaps.push(`timezone "${client.timezone}" is not a valid time zone, using ${DEFAULT_TZ}`);
  if (!client.tokenEnv) gaps.push('token_env is empty');
  else if (!process.env[client.tokenEnv]) gaps.push(`GitHub secret ${client.tokenEnv} is missing (add it to the repo secrets and to the env block in nightly.yml)`);
  return gaps;
}

const skip = () => Promise.resolve(null);
const allProblems = [];
const cmsFailures = [];

for (const client of clients) {
  const problems = [];
  const tzOk = isValidTimeZone(client.timezone);
  const tz = tzOk ? client.timezone : DEFAULT_TZ;
  const gaps = setupGaps(client, tzOk);
  if (gaps.length) problems.push({ source: 'Setup', message: gaps.join('\n') });

  const has = {
    ga4: Boolean(client.ga4PropertyId),
    site: Boolean(client.domain),
    forms: Boolean(client.webflowSiteId && client.tokenEnv && process.env[client.tokenEnv]),
    harvest: Boolean(client.harvestProjectId),
    asana: Boolean(client.asanaProjectId)
  };

  const [ga4, uptime, ssl, forms, harvest, asana] = await Promise.all([
    has.ga4 ? attempt('GA4', () => getGa4(analytics, client.ga4PropertyId, tz), problems) : skip(),
    has.site ? attempt('uptime', () => checkUptime(client.domain), problems) : skip(),
    has.site ? attempt('SSL', () => checkSsl(client.domain), problems) : skip(),
    has.forms ? attempt('Webflow forms', () => getFormSubmissions(client.webflowSiteId, process.env[client.tokenEnv], tz), problems) : skip(),
    has.harvest ? attempt('Harvest', () => getHarvestHours(client.harvestProjectId, process.env.HARVEST_TOKEN, process.env.HARVEST_ACCOUNT_ID, tz), problems) : skip(),
    has.asana ? attempt('Asana', () => getAsanaTasks(client.asanaProjectId, process.env.ASANA_TOKEN), problems) : skip()
  ]);

  const sslOk = Boolean(ssl && ssl.days != null);
  const notSetup = [];
  const stale = [];
  const mark = (name, configured, ok) => {
    if (!configured) notSetup.push(name);
    else if (!ok) stale.push(name);
  };
  mark('GA4', has.ga4, Boolean(ga4));
  mark('uptime', has.site, Boolean(uptime));
  mark('SSL', has.site, sslOk);
  mark('Webflow forms', has.forms, Boolean(forms));
  mark('Harvest', has.harvest, Boolean(harvest));
  mark('Asana', has.asana, Boolean(asana));

  const retainer = retainerOf(client);
  const rowDate = addDays(localDate(tz), -1);

  const fieldData = {
    'last-updated': new Date().toISOString(),
    'stale': stale.join(','),
    'not-setup': notSetup.join(',')
  };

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

  if (sslOk) fieldData['ssl-days'] = ssl.days;

  if (forms) Object.assign(fieldData, {
    'forms-month': forms.monthTotal,
    'forms-30d-2': forms.series
  });

  if (retainer != null) fieldData['retainer-hours'] = retainer;

  if (harvest) Object.assign(fieldData, {
    'hours-used': harvest.hoursUsed,
    'worklog': harvest.worklog
  });

  if (asana) fieldData['tasks'] = asana.encoded;

  let action = null;
  if (DRY_RUN) {
    console.log(`  [dry run] ${client.name} (${tz}): sessions-month ${fieldData['sessions-month'] ?? '—'} · series ${ga4 ? ga4.seriesLength : '—'} days · hours-used ${fieldData['hours-used'] ?? '—'} · retainer-hours ${fieldData['retainer-hours'] ?? '—'} · stale "${fieldData.stale}" · not-setup "${fieldData['not-setup']}" · sheet row ${rowDate}`);
  } else {
    if (client.sheetId) {
      action = await attempt('Sheet', () => writeDailyRow(client.sheetId, [
        rowDate,
        ga4 ? ga4.yesterday.sessions : '',
        ga4 ? ga4.monthTotal : '',
        uptime ? (uptime.up ? 1 : 0) : '',
        uptime ? uptime.ms : '',
        sslOk ? ssl.days : '',
        forms ? forms.yesterday : '',
        harvest ? harvest.hoursUsed : '',
        ga4 ? ga4.counts.newUsers : '',
        ga4 ? ga4.counts.returningUsers : '',
        ga4 ? ga4.counts.mobile : '',
        ga4 ? ga4.counts.desktop : ''
      ]), problems);
    }

    if (client.cmsItemId) {
      await attempt('Webflow CMS', () => updateItem(client.cmsItemId, fieldData), problems);
      if (problems.some((p) => p.source === 'Webflow CMS')) cmsFailures.push(client.name);
    } else {
      cmsFailures.push(client.name);
    }
  }

  const parts = [
    ga4 ? `${ga4.monthTotal} sessions this month` : 'GA4 —',
    uptime ? (uptime.up ? `UP ${uptime.ms}ms` : `DOWN (${uptime.status})`) : 'uptime —',
    sslOk ? `SSL ${ssl.days}d${ssl.valid ? '' : ' (not valid)'}` : 'SSL —',
    forms ? `${forms.monthTotal} forms` : 'forms —',
    harvest ? `${harvest.hoursUsed}/${retainer ?? '?'}h` : 'hours —',
    asana ? `${asana.counts.inProgress} active, ${asana.counts.upNext} queued` : 'tasks —',
    DRY_RUN ? 'no writes' : (action ? `row ${action}` : 'row —'),
    DRY_RUN ? '' : (cmsFailures.includes(client.name) ? 'portal NOT updated' : 'portal updated')
  ].filter(Boolean);

  console.log(`${client.name}: ${parts.join(' | ')}`);

  for (const p of problems) {
    console.error(`  ${client.name} · ${p.source} — ${p.message.replace(/\n/g, '; ')}`);
    allProblems.push({ client: client.name, ...p });
  }
}

if (allProblems.length) {
  console.error(`\n${allProblems.length} problem(s) across ${clients.length} client(s).`);
  try {
    const result = await sendAlerts(allProblems);
    if (result) console.error(`Asana alerts: ${result.created} opened, ${result.commented} updated.`);
    else console.error('Asana alerts are off for this run.');
  } catch (err) {
    console.error(`Could not raise Asana alerts — ${err.message}`);
    process.exitCode = 1;
  }
}

if (cmsFailures.length) {
  console.error(`Portal pages not updated for: ${cmsFailures.join(', ')}`);
  process.exitCode = 1;
}
