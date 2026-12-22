// Every business figure is worked out here, in code. The model is only ever
// given these results to explain: it never does the arithmetic.
const { monthPeriod, addMonths } = require('./periods');

const round = (n, places = 1) => Math.round(n * 10 ** places) / 10 ** places;
const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);

/** The newest target that covers this period, or null. */
function targetFor(targets, kpiId, period) {
  return targets
    .filter(t => t.kpi_id === kpiId && t.period_start <= period.start && (!t.period_end || t.period_end >= period.end))
    .sort((a, b) => (a.period_start < b.period_start ? 1 : -1))[0] || null;
}

/** The latest measurement for exactly this period (rows come oldest first), or null. */
function resultFor(results, kpiId, period) {
  const rows = results.filter(r => r.kpi_id === kpiId && r.period_start === period.start && r.period_end === period.end);
  return rows[rows.length - 1] || null;
}

// achieved% = actual / target x 100. For a range such as 2-5, the minimum is
// the target and reaching it counts as met. No percentage without a result and
// a target above zero. A "lower is better" KPI has no percentage.
function compareToTarget(actual, target, { direction = 'higher', periodOver }) {
  if (!target) return { status: isNumber(actual) ? 'no_target' : 'no_data', achievementPercent: null, gap: null };
  if (!isNumber(actual)) return { status: 'no_data', achievementPercent: null, gap: null };
  const goal = target.target_min;
  const met = direction === 'lower' ? actual <= goal : actual >= goal;
  return {
    status: met ? 'met' : periodOver ? 'missed' : 'not_yet_met',
    achievementPercent: direction === 'higher' && goal > 0 ? round((actual / goal) * 100) : null,
    // How much is still needed (0 once met).
    gap: met ? 0 : round(Math.abs(goal - actual), 2),
    aboveRange: isNumber(target.target_max) && actual > target.target_max
  };
}

function change(current, previous) {
  if (!current || !previous) return null;
  const difference = round(current.actual - previous.actual, 2);
  return { difference, percent: previous.actual !== 0 ? round((difference / Math.abs(previous.actual)) * 100) : null };
}

/** One KPI for one month, with everything needed to trace the figure. */
function evaluate(kpi, { targets, results }, { period, todayDate, staleAfterDays = 7 }) {
  const periodOver = todayDate > period.end;
  const current = resultFor(results, kpi.id, period);
  const previousPeriod = monthPeriod(addMonths(period.month, -1));
  const previous = resultFor(results, kpi.id, previousPeriod);
  const target = targetFor(targets, kpi.id, period);
  const ageDays = current ? Math.floor((Date.parse(todayDate) - Date.parse(current.measured_at.slice(0, 10))) / 86400000) : null;
  return {
    id: kpi.id,
    code: kpi.code,
    name: kpi.name,
    unit: kpi.unit,
    direction: kpi.direction,
    functionId: kpi.function_id,
    objectiveId: kpi.objective_id,
    definition: kpi.calculation || null,
    period: { start: period.start, end: period.end },
    // A month still running is not comparable like-for-like with a whole one.
    periodInProgress: !periodOver,
    actual: current ? current.actual : null,
    source: current ? current.source : null,
    quality: current ? current.quality : 'missing',
    measuredAt: current ? current.measured_at : null,
    enteredBy: current ? current.entered_by : null,
    resultId: current ? current.id : null,
    stale: Boolean(current && !periodOver && ageDays > staleAfterDays),
    target: target ? { min: target.target_min, max: target.target_max } : null,
    ...compareToTarget(current ? current.actual : null, target, { direction: kpi.direction, periodOver }),
    previous: previous ? { actual: previous.actual, quality: previous.quality, resultId: previous.id } : null,
    change: change(current, previous)
  };
}

module.exports = { targetFor, resultFor, compareToTarget, change, evaluate };
