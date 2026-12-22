// The only ways business records change: by a signed-in manager or owner,
// through these validated functions. The agent has no access to this module.
const { STATUSES: INITIATIVE_STATUSES } = require('./initiativeService');
const { monthPeriod } = require('./periods');

class InputError extends Error {
  constructor(message) { super(message); this.status = 400; }
}

const OBJECTIVE_STATUSES = ['active', 'paused', 'achieved', 'retired'];
const QUALITIES = ['confirmed', 'estimate', 'unverified'];

function text(value, label, { max = 2000, required = false } = {}) {
  const s = String(value ?? '').trim();
  if (!s) {
    if (required) throw new InputError(`${label} is required.`);
    return null;
  }
  if (s.length > max) throw new InputError(`${label} is limited to ${max} characters.`);
  return s;
}

function date(value, label) {
  const s = text(value, label, { max: 10 });
  if (s === null) return null;
  const d = new Date(`${s}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) throw new InputError(`${label} must be a date (YYYY-MM-DD).`);
  return s;
}

function number(value, label, { required = false, min = 0, max = 1e12 } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') {
    if (required) throw new InputError(`${label} is required.`);
    return null;
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new InputError(`${label} must be a number from ${min} to ${max}.`);
  return n;
}

function oneOf(value, allowed, label) {
  if (!allowed.includes(value)) throw new InputError(`${label} must be one of: ${allowed.join(', ')}.`);
  return value;
}

const email = (value) => {
  const s = text(value, 'Owner', { max: 191 });
  if (s && !/^[^\s@]+@[^\s@]+$/.test(s)) throw new InputError('Owner must be an email address.');
  return s && s.toLowerCase();
};

function dates(input) {
  const start_date = date(input.start_date, 'Start date');
  const end_date = date(input.end_date, 'End date');
  if (start_date && end_date && end_date < start_date) throw new InputError('The end date is before the start date.');
  return { start_date, end_date };
}

function createStrategicGoalService({ repo, performance }) {
  const found = (list, id, label) => {
    const row = list.find(r => r.id === Number(id));
    if (!row) throw new InputError(`That ${label} does not exist.`);
    return row;
  };
  const kpiByCode = async (code) => {
    const kpi = (await repo.listKpis()).find(k => k.code === code);
    if (!kpi) throw new InputError('That KPI does not exist.');
    return kpi;
  };
  const optionalRef = async (value, list, label) => (value ? found(await list(), value, label).id : null);

  return {
    async saveObjective(id, input) {
      const fields = {
        name: text(input.name, 'Name', { max: 191, required: true }),
        description: text(input.description, 'Description'),
        target_text: text(input.target_text, 'Target', { max: 255 }),
        owner_email: email(input.owner_email),
        ...dates(input),
        status: oneOf(input.status || 'active', OBJECTIVE_STATUSES, 'Status')
      };
      if (!id) return repo.insertObjective(fields);
      const row = found(await repo.listObjectives(), id, 'objective');
      await repo.updateObjective(row.id, fields);
      return row.id;
    },

    async updateKpiDefinition(code, input) {
      const kpi = await kpiByCode(code);
      const fields = {};
      if ('description' in input) fields.description = text(input.description, 'Description');
      if ('calculation' in input) fields.calculation = text(input.calculation, 'Definition');
      if ('active' in input) fields.active = input.active ? 1 : 0;
      await repo.updateKpi(kpi.id, fields);
      return kpi.id;
    },

    async setTarget(code, input, by) {
      const kpi = await kpiByCode(code);
      const period = monthPeriod(String(input.from_month || ''));
      const min = number(input.target_min, 'Target', { required: true });
      const max = number(input.target_max, 'Upper target');
      if (max !== null && max < min) throw new InputError('The upper target is below the target.');
      await repo.upsertTarget({ kpi_id: kpi.id, period_start: period.start, period_end: null, target_min: min, target_max: max, set_by: by });
      return kpi.id;
    },

    async recordResult(code, input, by) {
      const kpi = await kpiByCode(code);
      const period = monthPeriod(String(input.month || ''));
      if (period.start > performance.today()) throw new InputError('That month has not started yet.');
      return repo.insertResult({
        kpi_id: kpi.id,
        period_start: period.start,
        period_end: period.end,
        actual: number(input.actual, 'Result', { required: true, max: kpi.unit === 'percent' ? 100 : 1e12 }),
        source: text(input.source, 'Source (where the figure comes from)', { max: 191, required: true }),
        quality: oneOf(input.quality, QUALITIES, 'Data quality'),
        note: text(input.note, 'Note'),
        measured_at: new Date().toISOString().slice(0, 19).replace('T', ' '),
        entered_by: by
      });
    },

    async saveInitiative(id, input) {
      const progress = number(input.progress_percent, 'Progress', { max: 100 });
      const fields = {
        name: text(input.name, 'Name', { max: 191, required: true }),
        description: text(input.description, 'Description'),
        function_id: await optionalRef(input.function_id, repo.listFunctions, 'business function'),
        objective_id: await optionalRef(input.objective_id, repo.listObjectives, 'objective'),
        owner_email: email(input.owner_email),
        ...dates(input),
        status: oneOf(input.status || 'planned', INITIATIVE_STATUSES, 'Status'),
        progress_percent: progress === null ? null : Math.round(progress),
        progress_note: text(input.progress_note, 'Progress note')
      };
      const kpis = await repo.listKpis();
      const kpiIds = [...new Set((Array.isArray(input.kpi_ids) ? input.kpi_ids : []).map(k => found(kpis, k, 'KPI').id))];
      let rowId = id;
      if (rowId) {
        rowId = found(await repo.listInitiatives(), rowId, 'initiative').id;
        await repo.updateInitiative(rowId, fields);
      } else {
        rowId = await repo.insertInitiative(fields);
      }
      await repo.setInitiativeKpis(rowId, kpiIds);
      return rowId;
    }
  };
}

module.exports = { createStrategicGoalService, InputError, QUALITIES, OBJECTIVE_STATUSES };
