// The validated snapshot behind the dashboard, the reports and the agent. There
// is deliberately no single "business score": nobody has defined one.
const { evaluate } = require('./kpiService');
const { today, monthPeriod, addMonths } = require('./periods');
const { assessInitiatives } = require('./initiativeService');
const { dataQuality } = require('./dataQualityService');

function createPerformanceService({ repo, timeZone = 'UTC', staleAfterDays = 7, now = () => new Date() }) {
  const currentMonth = () => today(timeZone, now()).slice(0, 7);

  async function load(fromMonth, toMonth) {
    const [kpis, targets, results] = await Promise.all([
      repo.listKpis(), repo.listTargets(), repo.listResults(`${fromMonth}-01`, `${toMonth}-01`)
    ]);
    return { kpis: kpis.filter(k => k.active), targets, results };
  }

  async function snapshot(month = currentMonth()) {
    const period = monthPeriod(month);
    const todayDate = today(timeZone, now());
    if (period.start > todayDate) throw new Error('That month has not started yet.');
    const [data, functions, objectives, initiatives, sources] = await Promise.all([
      load(addMonths(month, -1), month), repo.listFunctions(), repo.listObjectives(), repo.listInitiatives(), repo.listDataSources()
    ]);
    const metrics = data.kpis.map(k => evaluate(k, data, { period, todayDate, staleAfterDays }));
    const elapsed = todayDate > period.end ? 100 : Math.round((Number(todayDate.slice(8)) / period.days) * 100);
    const assessed = assessInitiatives(initiatives, todayDate);
    return {
      month,
      period: { start: period.start, end: period.end, percentElapsed: elapsed },
      asOf: todayDate,
      metrics,
      functions: functions.map(f => ({ ...f, kpiCodes: metrics.filter(m => m.functionId === f.id).map(m => m.code) })),
      objectives,
      initiatives: assessed,
      attention: attentionItems(metrics, assessed),
      positives: positiveItems(metrics),
      dataQuality: dataQuality(metrics, sources)
    };
  }

  async function history(code, months = 12) {
    const count = Math.min(36, Math.max(1, Number(months) || 12));
    const to = currentMonth();
    const data = await load(addMonths(to, -count), to);
    const kpi = data.kpis.find(k => k.code === code);
    if (!kpi) return null;
    const todayDate = today(timeZone, now());
    const rows = [];
    for (let i = count - 1; i >= 0; i--) {
      rows.push(evaluate(kpi, data, { period: monthPeriod(addMonths(to, -i)), todayDate, staleAfterDays }));
    }
    return { code: kpi.code, name: kpi.name, unit: kpi.unit, months: rows };
  }

  return { snapshot, history, currentMonth, today: () => today(timeZone, now()) };
}

// Stated as facts, from fixed rules. No invented thresholds.
function attentionItems(metrics, initiatives) {
  const items = [];
  for (const m of metrics) {
    const worse = m.change && (m.direction === 'lower' ? m.change.difference > 0 : m.change.difference < 0);
    if (m.status === 'missed') items.push({ kind: 'missed_target', code: m.code, text: `${m.name}: target missed (${m.actual} of ${m.target.min}).` });
    else if (m.status === 'not_yet_met') items.push({ kind: 'below_target', code: m.code, text: `${m.name}: ${m.actual} of ${m.target.min} so far this month.` });
    // A part-month total is not comparable with a whole previous month.
    if (worse && (m.unit === 'percent' || m.status === 'missed')) items.push({ kind: 'declined', code: m.code, text: `${m.name}: worse than the previous month (${m.previous.actual} to ${m.actual}).` });
    if (m.status === 'no_data' && m.target) items.push({ kind: 'missing_data', code: m.code, text: `${m.name}: has a target but no result for this month.` });
  }
  for (const i of initiatives) {
    if (i.status === 'blocked') items.push({ kind: 'blocked_initiative', id: i.id, text: `${i.name}: blocked.` });
    else if (i.overdue) items.push({ kind: 'overdue_initiative', id: i.id, text: `${i.name}: past its end date (${i.end_date}).` });
  }
  return items;
}

const positiveItems = (metrics) => metrics.filter(m => m.status === 'met')
  .map(m => ({ code: m.code, text: `${m.name}: target met (${m.actual} against ${m.target.min}).` }));

module.exports = { createPerformanceService, attentionItems };
