// The kill switch (Zawadie AI Governance Framework, section 14): a hub admin
// can suspend any AI solution. A suspended solution's pages, API and public
// hooks answer "suspended", and every model call made through guardedClient
// fails, which also stops its scheduled jobs. Kept in MySQL and cached in
// memory, so the check is instant and survives restarts and redeploys.
const db = require('./db');
const audit = require('./audit');

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS ai_controls (
    solution_id VARCHAR(64) NOT NULL PRIMARY KEY,
    suspended TINYINT NOT NULL DEFAULT 0,
    reason TEXT NULL,
    changed_by VARCHAR(191) NULL,
    changed_at VARCHAR(32) NULL
  )`;

const state = new Map(); // solution_id -> { suspended, reason, changedBy, changedAt }

async function init() {
  if (!db.hasDatabase()) return;
  await db.query(CREATE_TABLE);
  const rows = await db.query('SELECT solution_id, suspended, reason, changed_by, changed_at FROM ai_controls');
  state.clear();
  for (const r of rows) {
    state.set(r.solution_id, { suspended: Boolean(r.suspended), reason: r.reason, changedBy: r.changed_by, changedAt: r.changed_at });
  }
}

function get(solutionId) {
  return state.get(solutionId) || { suspended: false, reason: null, changedBy: null, changedAt: null };
}

function isSuspended(solutionId) {
  return get(solutionId).suspended;
}

async function setSuspended(solutionId, suspended, { reason, by } = {}) {
  const entry = { suspended: Boolean(suspended), reason: reason ? String(reason).slice(0, 1000) : null, changedBy: by || null, changedAt: new Date().toISOString() };
  await db.query(
    'REPLACE INTO ai_controls (solution_id, suspended, reason, changed_by, changed_at) VALUES (?, ?, ?, ?, ?)',
    [solutionId, entry.suspended ? 1 : 0, entry.reason, entry.changedBy, entry.changedAt]
  );
  state.set(solutionId, entry);
  audit.record({ solution: solutionId, user: by, event: suspended ? 'solution-suspended' : 'solution-resumed', decision: 'changed', detail: entry.reason ? { reason: entry.reason } : null });
  return entry;
}

class SuspendedError extends Error {
  constructor(solutionId) {
    super('This AI solution has been suspended by a Zawadie admin.');
    this.name = 'SuspendedError';
    this.code = 'AI_SUSPENDED';
    this.solution = solutionId;
    this.status = 503;
  }
}

/** Throws SuspendedError when the solution is suspended. */
function assertActive(solutionId) {
  if (isSuspended(solutionId)) throw new SuspendedError(solutionId);
}

// Tests only: set the cached state without a database.
function __setForTest(solutionId, suspended) {
  state.set(solutionId, { suspended: Boolean(suspended), reason: null, changedBy: 'test', changedAt: new Date().toISOString() });
}

module.exports = { init, get, isSuspended, setSuspended, assertActive, SuspendedError, __setForTest };
