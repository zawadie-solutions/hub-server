// Every SQL statement Chief-of-Staff runs, all parameterized. Services get a
// repository passed in, so they can be tested without a database.
// `query(sql, params)` is the hub's store/db.js query.
const DAY = (col, as = col) => `DATE_FORMAT(${col}, '%Y-%m-%d') AS ${as}`;
const num = (v) => (v === null || v === undefined ? null : Number(v));

function createRepository(query) {
  const insert = async (table, fields) => {
    const cols = Object.keys(fields);
    const result = await query(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`, cols.map(c => fields[c]));
    return result.insertId;
  };
  // Column names come only from the services' fixed field lists, never from a request.
  const update = async (table, id, fields) => {
    const cols = Object.keys(fields);
    if (!cols.length) return;
    await query(`UPDATE ${table} SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`, [...cols.map(c => fields[c]), id]);
  };

  return {
    // True once the migrations have been run.
    async isReady() {
      const rows = await query("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'cos_reports'");
      return Number(rows[0].n) > 0;
    },

    listFunctions: () => query('SELECT id, code, name, responsibilities FROM cos_business_functions ORDER BY name'),

    listObjectives: () => query(`SELECT id, name, description, target_text, owner_email, ${DAY('start_date')}, ${DAY('end_date')}, status FROM cos_objectives ORDER BY id`),
    insertObjective: (fields) => insert('cos_objectives', fields),
    updateObjective: (id, fields) => update('cos_objectives', id, fields),

    listKpis: async () => (await query('SELECT id, code, name, description, unit, direction, calculation, frequency, objective_id, function_id, data_source, active FROM cos_kpis ORDER BY id'))
      .map(k => ({ ...k, active: Boolean(k.active) })),
    updateKpi: (id, fields) => update('cos_kpis', id, fields),

    listTargets: async () => (await query(`SELECT kpi_id, ${DAY('period_start')}, ${DAY('period_end')}, target_min, target_max, set_by FROM cos_kpi_targets`))
      .map(t => ({ ...t, target_min: num(t.target_min), target_max: num(t.target_max) })),
    async upsertTarget(t) {
      await query(
        `INSERT INTO cos_kpi_targets (kpi_id, period_start, period_end, target_min, target_max, set_by) VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE period_end = ?, target_min = ?, target_max = ?, set_by = ?, set_at = CURRENT_TIMESTAMP`,
        [t.kpi_id, t.period_start, t.period_end, t.target_min, t.target_max, t.set_by, t.period_end, t.target_min, t.target_max, t.set_by]);
    },

    listResults: async (from, to) => (await query(
      `SELECT id, kpi_id, ${DAY('period_start')}, ${DAY('period_end')}, actual, source, quality, note,
         DATE_FORMAT(measured_at, '%Y-%m-%dT%H:%i:%sZ') AS measured_at, entered_by
       FROM cos_kpi_results WHERE period_start >= ? AND period_start <= ? ORDER BY measured_at, id`, [from, to]))
      .map(r => ({ ...r, actual: num(r.actual) })),
    insertResult: (fields) => insert('cos_kpi_results', fields),

    async listInitiatives() {
      const rows = await query(`SELECT id, name, description, function_id, objective_id, owner_email, ${DAY('start_date')}, ${DAY('end_date')}, status, progress_percent, progress_note, DATE_FORMAT(updated_at, '%Y-%m-%d') AS updated_on FROM cos_initiatives ORDER BY id`);
      const links = await query('SELECT initiative_id, kpi_id FROM cos_initiative_kpis');
      return rows.map(i => ({ ...i, kpi_ids: links.filter(l => l.initiative_id === i.id).map(l => l.kpi_id) }));
    },
    insertInitiative: (fields) => insert('cos_initiatives', fields),
    updateInitiative: (id, fields) => update('cos_initiatives', id, fields),
    async setInitiativeKpis(id, kpiIds) {
      await query('DELETE FROM cos_initiative_kpis WHERE initiative_id = ?', [id]);
      for (const kpiId of kpiIds) await query('INSERT INTO cos_initiative_kpis (initiative_id, kpi_id) VALUES (?, ?)', [id, kpiId]);
    },

    listDataSources: () => query(`SELECT code, name, status,
      DATE_FORMAT(last_success_at, '%Y-%m-%dT%H:%i:%sZ') AS last_success_at,
      DATE_FORMAT(last_failure_at, '%Y-%m-%dT%H:%i:%sZ') AS last_failure_at, last_error FROM cos_data_sources ORDER BY code`),

    listReports: () => query(`SELECT id, type, ${DAY('period_start')}, ${DAY('period_end')}, status, generated_by, DATE_FORMAT(generated_at, '%Y-%m-%dT%H:%i:%sZ') AS generated_at FROM cos_reports ORDER BY id DESC LIMIT 100`),
    async getReport(id) {
      const rows = await query(`SELECT id, type, ${DAY('period_start')}, ${DAY('period_end')}, status, content, generated_by, DATE_FORMAT(generated_at, '%Y-%m-%dT%H:%i:%sZ') AS generated_at FROM cos_reports WHERE id = ?`, [id]);
      return rows[0] ? { ...rows[0], content: JSON.parse(rows[0].content) } : null;
    },
    insertReport: (r) => insert('cos_reports', { ...r, content: JSON.stringify(r.content) }),

    listAccess: () => query("SELECT email, role, granted_by, DATE_FORMAT(granted_at, '%Y-%m-%dT%H:%i:%sZ') AS granted_at FROM cos_access ORDER BY email"),
    async getAccess(email) {
      const rows = await query('SELECT email, role FROM cos_access WHERE email = ?', [email]);
      return rows[0] || null;
    },
    async upsertAccess(a) {
      await query('INSERT INTO cos_access (email, role, granted_by) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE role = ?, granted_by = ?, granted_at = CURRENT_TIMESTAMP',
        [a.email, a.role, a.granted_by, a.role, a.granted_by]);
    },
    deleteAccess: (email) => query('DELETE FROM cos_access WHERE email = ?', [email])
  };
}

module.exports = { createRepository };
