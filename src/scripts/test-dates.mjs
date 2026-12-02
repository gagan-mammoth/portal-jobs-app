import assert from 'node:assert/strict';
import { localDate, addDays, monthStart, lastNDates, isValidTimeZone } from '../src/time.js';

const tz = 'America/Whitehorse';

assert.equal(localDate(tz, new Date('2026-12-02T06:29:00Z')), '2026-12-01');
assert.equal(monthStart(tz, new Date('2026-12-02T06:29:00Z')), '2026-12-01');
assert.equal(localDate(tz, new Date('2026-12-01T03:00:00Z')), '2026-11-30');
assert.equal(monthStart(tz, new Date('2026-12-01T03:00:00Z')), '2026-11-01');
assert.equal(localDate('America/Toronto', new Date('2026-12-01T03:00:00Z')), '2026-11-30');
assert.equal(localDate(tz, new Date('2026-07-01T06:30:00Z')), '2026-06-30');

assert.equal(addDays('2026-12-31', 1), '2027-01-01');
assert.equal(addDays('2026-03-01', -1), '2026-02-28');
assert.equal(addDays('2028-03-01', -1), '2028-02-29');
assert.equal(addDays('2026-11-08', 1), '2026-11-09');

const days = lastNDates('2026-12-01', 30);
assert.equal(days.length, 30);
assert.equal(days[0], '2026-11-02');
assert.equal(days[29], '2026-12-01');
assert.equal(new Set(days).size, 30);

assert.equal(isValidTimeZone(tz), true);
assert.equal(isValidTimeZone('Not/AZone'), false);

console.log('Date tests passed');
