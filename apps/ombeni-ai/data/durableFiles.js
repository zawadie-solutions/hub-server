const fs = require('fs');
const path = require('path');
const env = require('../config/env');

// Inside the hub a redeploy puts this folder's files back to their GitHub
// versions, which would throw away knowledge documents (including scraped
// websites) and system instructions saved since the last deploy. So inside the
// hub every such file is also kept in MySQL: at boot the database copy is
// written back to disk, and every later write or delete is mirrored to it.
// The rest of the app keeps reading and writing plain files.
// Standalone (`node server.js`) the files alone are the store.
const db = env.IN_HUB ? require('../../../store/db') : null;

const DATA_DIR = __dirname;

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS ombeni_files (
    name VARCHAR(191) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
    content LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL,
    updated_at VARCHAR(32) NOT NULL
  )`;

// Files that change at runtime and must survive a redeploy, relative to data/.
function isTracked(name) {
  return /^knowledge\/[a-z0-9-]+\.(txt|json)$/.test(name) ||
    /^system-instructions(\.meta|\.history)?\.(txt|json)$/.test(name);
}

function nameOf(file) {
  return path.relative(DATA_DIR, file).split(path.sep).join('/');
}

function trackedOnDisk() {
  const names = [];
  for (const f of ['system-instructions.txt', 'system-instructions.meta.json', 'system-instructions.history.json']) {
    if (fs.existsSync(path.join(DATA_DIR, f))) names.push(f);
  }
  const kDir = path.join(DATA_DIR, 'knowledge');
  if (fs.existsSync(kDir)) {
    for (const f of fs.readdirSync(kDir)) if (isTracked(`knowledge/${f}`)) names.push(`knowledge/${f}`);
  }
  return names;
}

// Writes to the same file go out in order.
const queues = new Map();
function enqueue(name, job) {
  const next = (queues.get(name) || Promise.resolve()).then(job).catch(err => {
    console.error(`[ombeni] couldn't keep ${name} in the database:`, err.message);
  });
  queues.set(name, next);
  return next;
}

/** Call after writing a tracked file to disk. */
function saved(file) {
  if (!db) return;
  const name = nameOf(file);
  if (!isTracked(name)) return;
  const content = fs.readFileSync(file, 'utf-8');
  enqueue(name, () => db.query(
    'REPLACE INTO ombeni_files (name, content, updated_at) VALUES (?, ?, ?)',
    [name, content, new Date().toISOString()]
  ));
}

/** Call after deleting a tracked file from disk. */
function removed(file) {
  if (!db) return;
  const name = nameOf(file);
  if (!isTracked(name)) return;
  enqueue(name, () => db.query('DELETE FROM ombeni_files WHERE name = ?', [name]));
}

// Run at boot, before anything reads these files.
async function init() {
  if (!db) return;
  await db.query(CREATE_TABLE);
  const rows = await db.query('SELECT name, content FROM ombeni_files');
  if (rows.length === 0) {
    // First boot with this table: the files from GitHub are the starting point.
    const now = new Date().toISOString();
    for (const name of trackedOnDisk()) {
      const content = fs.readFileSync(path.join(DATA_DIR, name), 'utf-8');
      await db.query('REPLACE INTO ombeni_files (name, content, updated_at) VALUES (?, ?, ?)', [name, content, now]);
    }
    return;
  }
  // The database is the record from here on: bring the disk in line with it,
  // including removing files that were deleted since the last deploy.
  const inDb = new Set();
  for (const { name, content } of rows) {
    if (!isTracked(name)) continue;
    inDb.add(name);
    const file = path.join(DATA_DIR, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content, 'utf-8');
  }
  for (const name of trackedOnDisk()) {
    if (!inDb.has(name)) fs.unlinkSync(path.join(DATA_DIR, name));
  }
}

module.exports = { init, saved, removed, isTracked };
