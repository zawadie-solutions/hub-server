// Calendar-month periods as 'YYYY-MM-DD' strings, so nothing shifts with the
// server's clock. `timeZone` decides which day it is "today".
function today(timeZone = 'UTC', now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function monthPeriod(month) {
  if (!MONTH_RE.test(month)) throw new Error('Use a month like 2026-03.');
  const [y, m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { month, start: `${month}-01`, end: `${month}-${String(days).padStart(2, '0')}`, days };
}

function addMonths(month, n) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

module.exports = { today, monthPeriod, addMonths, MONTH_RE };
