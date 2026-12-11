const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const durable = require('./durableFiles');

// Admin-editable text that gets woven into Ombeni AI's system prompt for every
// chat response — behavior, tone, limitations, output format. Persisted to
// disk (not just in-memory) since it's meant to be a durable, deliberate
// configuration, not something that resets on every restart.
//
// Under the Zawadie AI Governance Framework (section 7) these instructions are
// protected configuration: every save keeps the version it replaced, with who
// saved it, when, and where the text came from (typed, or an uploaded file), so
// any earlier version can be restored.
const MAX_HISTORY = 10;
const MAX_LENGTH = 50000;

// One store per folder; the app uses this data/ folder, tests use a temporary one.
// onWrite(file) is told about every file written (the app's store keeps them in MySQL).
function createStore(dir, onWrite = () => {}) {
  const BODY_FILE = path.join(dir, 'system-instructions.txt');
  const META_FILE = path.join(dir, 'system-instructions.meta.json');
  const HISTORY_FILE = path.join(dir, 'system-instructions.history.json');

  function readJson(file, fallback) {
    try {
      return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf-8')) : fallback;
    } catch {
      return fallback;
    }
  }

  function get() {
    const body = fs.existsSync(BODY_FILE) ? fs.readFileSync(BODY_FILE, 'utf-8') : '';
    const meta = readJson(META_FILE, {});
    return {
      body,
      updatedAt: meta.updatedAt || null,
      updatedBy: meta.updatedBy || null,
      source: meta.source || null
    };
  }

  // Earlier versions, newest first.
  function history() {
    const list = readJson(HISTORY_FILE, []);
    return Array.isArray(list) ? list : [];
  }

  /**
   * Saves new instructions and keeps the current ones in history.
   * `source` is a short note on where the text came from, e.g. "Uploaded file: policy.pdf".
   */
  function set(body, updatedBy, source) {
    const text = String(body || '');
    if (text.length > MAX_LENGTH) {
      throw new Error(`Instructions are limited to ${MAX_LENGTH.toLocaleString()} characters`);
    }
    const current = get();
    if (current.updatedAt || current.body) {
      const list = history();
      list.unshift({
        id: crypto.randomUUID(),
        body: current.body,
        savedAt: current.updatedAt,
        savedBy: current.updatedBy,
        source: current.source
      });
      fs.writeFileSync(HISTORY_FILE, JSON.stringify(list.slice(0, MAX_HISTORY), null, 2), 'utf-8');
      onWrite(HISTORY_FILE);
    }
    fs.writeFileSync(BODY_FILE, text, 'utf-8');
    onWrite(BODY_FILE);
    fs.writeFileSync(META_FILE, JSON.stringify({
      updatedAt: new Date().toISOString(),
      updatedBy,
      source: source || 'Typed in Settings'
    }, null, 2), 'utf-8');
    onWrite(META_FILE);
    return get();
  }

  // Makes an earlier version current again. The version it replaces goes into history too.
  function restore(id, restoredBy) {
    const version = history().find(v => v.id === id);
    if (!version) return null;
    const when = version.savedAt ? new Date(version.savedAt).toISOString().slice(0, 16).replace('T', ' ') : 'unknown date';
    return set(version.body, restoredBy, `Restored the version from ${when} UTC`);
  }

  return { get, set, history, restore, MAX_LENGTH };
}

module.exports = { ...createStore(__dirname, durable.saved), createStore, MAX_LENGTH };
