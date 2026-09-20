export async function getGa4(analytics, propertyId) {
  const property = `properties/${propertyId}`;

  const { data } = await analytics.properties.batchRunReports({
    property,
    requestBody: {
      requests: [
        {
          dateRanges: [{ startDate: '30daysAgo', endDate: 'yesterday' }],
          dimensions: [{ name: 'date' }],
          metrics: [{ name: 'sessions' }],
          orderBys: [{ dimension: { dimensionName: 'date' } }],
          keepEmptyRows: true
        },
        {
          dateRanges: [{ startDate: '30daysAgo', endDate: 'yesterday' }],
          dimensions: [{ name: 'pagePath' }],
          metrics: [{ name: 'screenPageViews' }],
          orderBys: [{ metric: { metricName: 'screenPageViews' }, desc: true }],
          limit: 5
        },
        {
          dateRanges: [{ startDate: '30daysAgo', endDate: 'yesterday' }],
          dimensions: [{ name: 'sessionDefaultChannelGroup' }],
          metrics: [{ name: 'sessions' }],
          orderBys: [{ metric: { metricName: 'sessions' }, desc: true }],
          limit: 6
        },
        {
          dateRanges: [{ startDate: '30daysAgo', endDate: 'yesterday' }],
          dimensions: [{ name: 'deviceCategory' }],
          metrics: [{ name: 'sessions' }]
        },
        {
          dateRanges: [{ startDate: '30daysAgo', endDate: 'yesterday' }],
          dimensions: [{ name: 'newVsReturning' }],
          metrics: [{ name: 'totalUsers' }]
        }
      ]
    }
  });

  const [daily, pages, channels, devices, newReturning] = data.reports;

  const rows = (daily.rows || []).map(r => ({
    date: r.dimensionValues[0].value,
    sessions: Number(r.metricValues[0].value)
  }));
  if (!rows.length) throw new Error(`GA4 returned no rows for property ${propertyId}`);

  const monthPrefix = new Date().toISOString().slice(0, 7).replace('-', '');
  const monthTotal = rows
    .filter(r => r.date.startsWith(monthPrefix))
    .reduce((sum, r) => sum + r.sessions, 0);
  const last = rows[rows.length - 1];

  const pairs = report =>
    (report.rows || [])
      .map(r => `${r.dimensionValues[0].value}|${r.metricValues[0].value}`)
      .join(';');

  const lookup = report => {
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
    series: rows.map(r => r.sessions).join(','),
    monthTotal,
    yesterday: {
      date: `${last.date.slice(0, 4)}-${last.date.slice(4, 6)}-${last.date.slice(6, 8)}`,
      sessions: last.sessions
    },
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
