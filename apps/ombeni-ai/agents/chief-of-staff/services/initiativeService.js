const STATUSES = ['planned', 'active', 'blocked', 'completed', 'cancelled'];

const assessInitiatives = (initiatives, todayDate) => initiatives.map(i => ({
  ...i,
  overdue: Boolean(i.end_date && i.end_date < todayDate && !['completed', 'cancelled'].includes(i.status))
}));

module.exports = { STATUSES, assessInitiatives };
