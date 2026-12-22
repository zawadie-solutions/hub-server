// AI audit log (Zawadie AI Governance Framework, sections 8.2, 9 and 13):
// which solution, which user, what happened, and the decision taken, for
// model calls, inbound and outbound checks, tool actions, approvals,
// denials, and governance changes. It records labels and counts, never the
// prompt or reply text, so the log doesn't become a copy of sensitive data.
const db = require('./db');
const context = require('./context');

const RETENTION_DAYS = 180;

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS ai_audit_log (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    at VARCHAR(32) NOT NULL,
    solution VARCHAR(64) NOT NULL,
    user_email VARCHAR(191) NULL,
    event VARCHAR(64) NOT NULL,
    decision VARCHAR(32) NOT NULL,
    detail TEXT NULL,
    KEY ai_audit_at (at),
    KEY ai_audit_solution (solution, at)
  )`;

let ready = null;
function ensureTable() {
  if (!db.hasDatabase()) return Promise.resolve(false);
  if (!ready) {
    ready = db.query(CREATE_TABLE)
      .then(() => db.query('DELETE FROM ai_audit_log WHERE at < ?', [new Date(Date.now() - RETENTION_DAYS * 864e5).toISOString()]))
      .then(() => true)
      .catch((err) => {
        ready = null;
        throw err;
      });
  }
  return ready;
}

function clean(detail) {
  if (detail == null) return null;
  const text = typeof detail === 'string' ? detail : JSON.stringify(detail);
  return text.slice(0, 2000);
}

/**
 * Records one event. Never throws and never blocks the caller: a logging
 * failure is reported on the console instead.
 * decision: allowed | denied | redacted | flagged | blocked | approved | changed | error
 */
function record({ solution, user, event, decision = 'allowed', detail } = {}) {
  const ctx = context.current();
  const row = [
    new Date().toISOString(),
    String(solution || ctx.solution || 'hub').slice(0, 64),
    (user ?? ctx.user ?? null) ? String(user ?? ctx.user).slice(0, 191) : null,
    String(event || 'event').slice(0, 64),
    String(decision).slice(0, 32),
    clean(detail),
  ];
  if (!db.hasDatabase()) {
    if (decision !== 'allowed') console.warn('[ai-audit]', row.join(' | '));
    return Promise.resolve();
  }
  return ensureTable()
    .then(() => db.query('INSERT INTO ai_audit_log (at, solution, user_email, event, decision, detail) VALUES (?, ?, ?, ?, ?, ?)', row))
    .catch((err) => console.error('[ai-audit] could not record event:', err.message, row.slice(1, 5).join(' | ')));
}

/** Most recent events, newest first. */
async function recent({ solution, decision, limit = 200 } = {}) {
  if (!(await ensureTable())) return [];
  const where = [];
  const params = [];
  if (solution) { where.push('solution = ?'); params.push(solution); }
  if (decision) { where.push('decision = ?'); params.push(decision); }
  const n = Math.max(1, Math.min(1000, Number(limit) || 200));
  return db.query(
    `SELECT at, solution, user_email AS user, event, decision, detail FROM ai_audit_log ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ${n}`,
    params
  );
}

/** Counts per solution and decision over the last `days` days. */
async function summary({ days = 30 } = {}) {
  if (!(await ensureTable())) return [];
  return db.query(
    'SELECT solution, decision, COUNT(*) AS count FROM ai_audit_log WHERE at >= ? GROUP BY solution, decision',
    [new Date(Date.now() - days * 864e5).toISOString()]
  );
}

module.exports = { record, recent, summary, ensureTable, RETENTION_DAYS };
