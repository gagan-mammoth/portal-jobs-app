import { localDate, addDays, monthStart, lastNDates } from '../time.js';

export async function getGa4(analytics, propertyId, tz) {
  const property = `properties/${propertyId}`;
  const today = localDate(tz);
  const yesterday = addDays(today, -1);
  const start = addDays(yesterday, -29);
  const dateRanges = [{ startDate: start, endDate: yesterday }];

  const [{ data }, { data: month }] = await Promise.all([
    analytics.properties.batchRunReports({
      property,
      requestBody: {
        requests: [
          {
            dateRanges,
            dimensions: [{ name: 'date' }],
            metrics: [{ name: 'sessions' }],
            orderBys: [{ dimension: { dimensionName: 'date' } }],
            keepEmptyRows: true
          },
          {
            dateRanges,
            dimensions: [{ name: 'pagePath' }],
            metrics: [{ name: 'screenPageViews' }],
            orderBys: [{ metric: { metricName: 'screenPageViews' }, desc: true }],
            limit: 5
          },
          {
            dateRanges,
            dimensions: [{ name: 'sessionDefaultChannelGroup' }],
            metrics: [{ name: 'sessions' }],
            orderBys: [{ metric: { metricName: 'sessions' }, desc: true }],
            limit: 6
          },
          {
            dateRanges,
            dimensions: [{ name: 'deviceCategory' }],
            metrics: [{ name: 'sessions' }]
          },
          {
            dateRanges,
            dimensions: [{ name: 'newVsReturning' }],
            metrics: [{ name: 'totalUsers' }]
          }
        ]
      }
    }),
    analytics.properties.runReport({
      property,
      requestBody: {
        dateRanges: [{ startDate: monthStart(tz), endDate: today }],
        metrics: [{ name: 'sessions' }]
      }
    })
  ]);

  const [daily, pages, channels, devices, newReturning] = data.reports;

  const byDate = new Map();
  for (const r of daily.rows || []) {
    const v = r.dimensionValues[0].value;
    byDate.set(`${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}`, Number(r.metricValues[0].value));
  }
  const series = lastNDates(yesterday, 30).map((d) => byDate.get(d) || 0);

  const monthTotal = Number(month.rows?.[0]?.metricValues?.[0]?.value || 0);

  const pairs = (report) =>
    (report.rows || [])
      .map((r) => `${r.dimensionValues[0].value}|${r.metricValues[0].value}`)
      .join(';');

  const lookup = (report) => {
    const out = {};
    for (const r of report.rows || []) out[r.dimensionValues[0].value] = Number(r.metricValues[0].value);
    return out;
  };

  const device = lookup(devices);
  const visitors = lookup(newReturning);
  const newUsers = visitors.new || 0;
  const returningUsers = visitors.returning || 0;
  const totalUsers = newUsers + returningUsers;

  return {
    series: series.join(','),
    seriesLength: series.length,
    monthTotal,
    yesterday: { date: yesterday, sessions: series[series.length - 1] },
    topPages: pairs(pages),
    sources: pairs(channels),
    deviceSplit: `mobile|${device.mobile || 0};desktop|${device.desktop || 0};tablet|${device.tablet || 0}`,
    newReturning: `new|${newUsers};returning|${returningUsers}`,
    newPct: totalUsers ? Math.round((newUsers / totalUsers) * 100) : 0,
    counts: {
      newUsers,
      returningUsers,
      mobile: device.mobile || 0,
      desktop: device.desktop || 0
    }
  };
}
