// An in-memory stand-in for agents/chief-of-staff/repository.js. `writes` lists
// every change made, so tests can show that something changed nothing.
function fakeRepo(seed = {}) {
  const data = {
    functions: [{ id: 1, code: 'sales', name: 'Sales' }],
    objectives: [{ id: 1, name: 'Monthly revenue', status: 'active' }],
    kpis: [
      { id: 1, code: 'monthly_revenue', name: 'Monthly revenue', unit: 'USD', direction: 'higher', calculation: null, function_id: 1, objective_id: 1, active: true },
      { id: 2, code: 'new_customers', name: 'New customers', unit: 'count', direction: 'higher', calculation: null, function_id: 1, objective_id: 1, active: true }
    ],
    targets: [
      { kpi_id: 1, period_start: '2026-01-01', period_end: null, target_min: 9000, target_max: null },
      { kpi_id: 2, period_start: '2026-01-01', period_end: null, target_min: 1, target_max: 3 }
    ],
    results: [], initiatives: [], sources: [], reports: [], access: [], ...seed
  };
  const writes = [];
  const write = (what, value) => writes.push([what, value]);
  return {
    data, writes,
    isReady: async () => true,
    listFunctions: async () => data.functions,
    listObjectives: async () => data.objectives,
    insertObjective: async (f) => { write('insertObjective', f); data.objectives.push({ id: data.objectives.length + 1, ...f }); return data.objectives.length; },
    updateObjective: async (id, f) => write('updateObjective', { id, ...f }),
    listKpis: async () => data.kpis,
    updateKpi: async (id, f) => write('updateKpi', { id, ...f }),
    listTargets: async () => data.targets,
    upsertTarget: async (t) => { write('upsertTarget', t); data.targets.push(t); },
    listResults: async (from, to) => data.results.filter(r => r.period_start >= from && r.period_start <= to),
    insertResult: async (r) => { write('insertResult', r); data.results.push({ id: data.results.length + 1, ...r }); return data.results.length; },
    listInitiatives: async () => data.initiatives,
    insertInitiative: async (f) => { write('insertInitiative', f); data.initiatives.push({ id: data.initiatives.length + 1, kpi_ids: [], ...f }); return data.initiatives.length; },
    updateInitiative: async (id, f) => write('updateInitiative', { id, ...f }),
    setInitiativeKpis: async (id, kpiIds) => write('setInitiativeKpis', { id, kpiIds }),
    listDataSources: async () => data.sources,
    listReports: async () => data.reports.map(({ content, ...r }) => r),
    getReport: async (id) => data.reports.find(r => r.id === id) || null,
    insertReport: async (r) => { write('insertReport', r); data.reports.push({ id: data.reports.length + 1, ...r }); return data.reports.length; },
    listAccess: async () => data.access,
    getAccess: async (email) => data.access.find(a => a.email === email) || null,
    upsertAccess: async (a) => { write('upsertAccess', a); data.access = [...data.access.filter(x => x.email !== a.email), a]; },
    deleteAccess: async (email) => { write('deleteAccess', email); data.access = data.access.filter(x => x.email !== email); }
  };
}

const result = (kpiId, month, actual, extra = {}) => ({
  id: Math.floor(Math.random() * 1e6), kpi_id: kpiId, period_start: `${month}-01`,
  period_end: new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).toISOString().slice(0, 10),
  actual, source: 'finance sheet', quality: 'confirmed', measured_at: `${month}-10T00:00:00Z`, entered_by: 'owner@zawadie.com', ...extra
});

module.exports = { fakeRepo, result };
