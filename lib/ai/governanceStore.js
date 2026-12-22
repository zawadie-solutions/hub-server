// Governance records and the governance document, in the hub's MySQL (the
// data/ folder is wiped by a redeploy). Admin-only: every route that reads or
// writes these is behind requireAdmin in server.js.
//
// - ai_governance_records: the current Appendix A approval record per solution.
// - ai_governance_changes: every saved version with who, when and why
//   (framework section 12: change records).
// - ai_governance_documents: uploaded versions of the governance framework PDF.
const crypto = require('node:crypto');
const db = require('./db');
const audit = require('./audit');
const { FIELDS, STATUSES, defaultsFor } = require('./registry');

const TABLES = [
  `CREATE TABLE IF NOT EXISTS ai_governance_records (
    solution_id VARCHAR(64) NOT NULL PRIMARY KEY,
    record MEDIUMTEXT NOT NULL,
    status VARCHAR(32) NOT NULL,
    version INT NOT NULL,
    approved_by VARCHAR(191) NULL,
    approved_at VARCHAR(32) NULL,
    updated_by VARCHAR(191) NOT NULL,
    updated_at VARCHAR(32) NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS ai_governance_changes (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    solution_id VARCHAR(64) NOT NULL,
    version INT NOT NULL,
    record MEDIUMTEXT NOT NULL,
    status VARCHAR(32) NOT NULL,
    change_note TEXT NOT NULL,
    changed_by VARCHAR(191) NOT NULL,
    changed_at VARCHAR(32) NOT NULL,
    KEY ai_gov_changes_solution (solution_id, id)
  )`,
  `CREATE TABLE IF NOT EXISTS ai_governance_documents (
    id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
    filename VARCHAR(255) NOT NULL,
    content LONGBLOB NOT NULL,
    size INT NOT NULL,
    sha256 CHAR(64) NOT NULL,
    uploaded_by VARCHAR(191) NOT NULL,
    uploaded_at VARCHAR(32) NOT NULL
  )`,
];

async function init() {
  if (!db.hasDatabase()) return;
  for (const sql of TABLES) await db.query(sql);
}

const MAX_FIELD = 5000;

/** The record for a solution: saved values over the code defaults. */
async function getRecord(solutionId) {
  const rows = await db.query('SELECT record, status, version, approved_by, approved_at, updated_by, updated_at FROM ai_governance_records WHERE solution_id = ?', [solutionId]);
  const defaults = defaultsFor(solutionId).record;
  if (!rows.length) {
    return { values: { ...defaults }, status: 'Not submitted', version: 0, approvedBy: null, approvedAt: null, updatedBy: null, updatedAt: null, saved: false };
  }
  const r = rows[0];
  let values = {};
  try { values = JSON.parse(r.record); } catch { values = {}; }
  return { values, status: r.status, version: r.version, approvedBy: r.approved_by, approvedAt: r.approved_at, updatedBy: r.updated_by, updatedAt: r.updated_at, saved: true };
}

async function allRecords(solutionIds) {
  const out = {};
  for (const id of solutionIds) out[id] = await getRecord(id);
  return out;
}

/**
 * Saves a new version. Approval details are set here from the signed-in
 * admin, never taken from the form.
 */
async function saveRecord(solutionId, input, { status, changeNote, by }) {
  const note = String(changeNote || '').trim();
  if (!note) throw new Error('Describe what changed and why (the change record needs it).');
  if (!STATUSES.includes(status)) throw new Error('Choose a valid status.');
  const values = {};
  for (const f of FIELDS) {
    const v = typeof input[f.key] === 'string' ? input[f.key].trim().slice(0, MAX_FIELD) : '';
    if (f.options && v && !f.options.includes(v)) throw new Error(`Choose a valid ${f.label.toLowerCase()}.`);
    if (f.type === 'date' && v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new Error(`${f.label} must be a date.`);
    values[f.key] = v;
  }
  if (status === 'Approved' && !values.riskClass) throw new Error('Set the risk class before approving.');
  const current = await getRecord(solutionId);
  const now = new Date().toISOString();
  const version = current.version + 1;
  const approvedBy = status === 'Approved' ? (current.status === 'Approved' && current.approvedBy ? current.approvedBy : by) : null;
  const approvedAt = status === 'Approved' ? (current.status === 'Approved' && current.approvedAt ? current.approvedAt : now) : null;
  const json = JSON.stringify(values);
  await db.query(
    'REPLACE INTO ai_governance_records (solution_id, record, status, version, approved_by, approved_at, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    [solutionId, json, status, version, approvedBy, approvedAt, by, now]
  );
  await db.query(
    'INSERT INTO ai_governance_changes (solution_id, version, record, status, change_note, changed_by, changed_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [solutionId, version, json, status, note.slice(0, 2000), by, now]
  );
  audit.record({ solution: solutionId, user: by, event: 'governance-record-saved', decision: 'changed', detail: { version, status } });
  return getRecord(solutionId);
}

async function changes(solutionId, limit = 30) {
  const n = Math.max(1, Math.min(200, Number(limit) || 30));
  return db.query(`SELECT version, status, change_note AS note, changed_by AS changedBy, changed_at AS changedAt FROM ai_governance_changes WHERE solution_id = ? ORDER BY id DESC LIMIT ${n}`, [solutionId]);
}

// ------------------------------------------------------ governance document

const MAX_DOCUMENT_BYTES = 15 * 1024 * 1024;

function isPdf(buffer) {
  return Buffer.isBuffer(buffer) && buffer.length > 5 && buffer.subarray(0, 5).toString('latin1') === '%PDF-';
}

async function saveDocument({ filename, buffer, by }) {
  if (!isPdf(buffer)) throw new Error('Upload the governance framework as a PDF file.');
  if (buffer.length > MAX_DOCUMENT_BYTES) throw new Error('That file is over 15 MB.');
  const safeName = String(filename || 'governance.pdf').replace(/[^\w .()-]/g, '_').slice(0, 200);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  await db.query(
    'INSERT INTO ai_governance_documents (filename, content, size, sha256, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?)',
    [safeName, buffer, buffer.length, sha256, by, new Date().toISOString()]
  );
  audit.record({ solution: 'hub', user: by, event: 'governance-document-uploaded', decision: 'changed', detail: { filename: safeName, size: buffer.length, sha256 } });
}

async function documentVersions() {
  return db.query('SELECT id, filename, size, sha256, uploaded_by AS uploadedBy, uploaded_at AS uploadedAt FROM ai_governance_documents ORDER BY id DESC LIMIT 20');
}

async function getDocument(id) {
  const rows = id
    ? await db.query('SELECT id, filename, content, size FROM ai_governance_documents WHERE id = ?', [id])
    : await db.query('SELECT id, filename, content, size FROM ai_governance_documents ORDER BY id DESC LIMIT 1');
  return rows[0] || null;
}

module.exports = { init, getRecord, allRecords, saveRecord, changes, saveDocument, documentVersions, getDocument, MAX_DOCUMENT_BYTES };
