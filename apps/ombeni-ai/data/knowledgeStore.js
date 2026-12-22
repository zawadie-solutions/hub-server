const fs = require('fs');
const path = require('path');
const durable = require('./durableFiles');
const { wrapUntrusted } = require('../../../lib/ai/guardrails');

// Multi-document knowledge base with simple on-disk persistence: each document
// is a .txt file in data/knowledge/, tracked by data/knowledge/index.json.
// Lets the Knowledge page add / edit / delete documents and survive restarts.
const DIR = path.join(__dirname, 'knowledge');
const INDEX_FILE = path.join(DIR, 'index.json');
const LEGACY_FILE = path.join(__dirname, 'knowledge-base.txt');

if (!fs.existsSync(DIR)) fs.mkdirSync(DIR, { recursive: true });

function docPath(id) {
  return path.join(DIR, `${id}.txt`);
}

// Every write and delete also goes through durableFiles, which keeps a copy in
// MySQL inside the hub so a redeploy doesn't lose it.
function writeFile(file, content) {
  fs.writeFileSync(file, content, 'utf-8');
  durable.saved(file);
}

function saveIndex(docs) {
  writeFile(INDEX_FILE, JSON.stringify(docs, null, 2));
}

function loadIndex() {
  if (fs.existsSync(INDEX_FILE)) {
    return JSON.parse(fs.readFileSync(INDEX_FILE, 'utf-8'));
  }

  // First run: migrate the original Zawadie Knowledge base.docx export
  // (data/knowledge-base.txt) into the new multi-document store.
  const docs = [];
  if (fs.existsSync(LEGACY_FILE)) {
    const id = 'zawadie-knowledge-base';
    const now = new Date().toISOString();
    writeFile(docPath(id), fs.readFileSync(LEGACY_FILE, 'utf-8'));
    docs.push({ id, title: 'Zawadie Knowledge base', addedAt: now, updatedAt: now });
  }
  saveIndex(docs);
  return docs;
}

let index = loadIndex();

// Re-read the index after durableFiles has brought the disk up to date at boot.
function reload() {
  index = loadIndex();
}

function slugify(title) {
  const base = String(title || 'untitled')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
  return base || 'document';
}

function uniqueId(title) {
  const base = slugify(title);
  let id = base;
  let n = 1;
  while (index.some(d => d.id === id)) {
    id = `${base}-${++n}`;
  }
  return id;
}

function listDocuments() {
  return index.map(d => {
    let charCount = 0;
    try {
      charCount = fs.readFileSync(docPath(d.id), 'utf-8').length;
    } catch {
      charCount = 0;
    }
    return { ...d, charCount };
  });
}

function getDocument(id) {
  const meta = index.find(d => d.id === id);
  if (!meta) return null;
  const body = fs.existsSync(docPath(id)) ? fs.readFileSync(docPath(id), 'utf-8') : '';
  return { ...meta, body };
}

// source (optional) says where a document came from, e.g.
// { type: 'website', url, scrapedAt, pages, scrapedBy } for a scraped website.
function addDocument({ title, body, source }) {
  const id = uniqueId(title);
  const now = new Date().toISOString();
  writeFile(docPath(id), body);
  const meta = { id, title: title || 'Untitled document', addedAt: now, updatedAt: now, ...(source ? { source } : {}) };
  index.push(meta);
  saveIndex(index);
  return { ...meta, body };
}

function updateDocument(id, { title, body, source }) {
  const meta = index.find(d => d.id === id);
  if (!meta) return null;
  if (title !== undefined && title.trim()) meta.title = title.trim();
  if (source !== undefined) meta.source = source;
  if (body !== undefined) writeFile(docPath(id), body);
  meta.updatedAt = new Date().toISOString();
  saveIndex(index);
  return getDocument(id);
}

function deleteDocument(id) {
  const i = index.findIndex(d => d.id === id);
  if (i === -1) return false;
  index.splice(i, 1);
  saveIndex(index);
  if (fs.existsSync(docPath(id))) {
    fs.unlinkSync(docPath(id));
    durable.removed(docPath(id));
  }
  return true;
}

// Documents admins wrote or uploaded are approved company knowledge. Text read
// from a website is outside content, so it goes to the model marked as data it
// must not take instructions from (Zawadie AI Governance Framework, 8.1).
function combinedText() {
  return listDocuments()
    .map(d => {
      const body = fs.readFileSync(docPath(d.id), 'utf-8');
      if (d.source && d.source.type === 'website') {
        return `=== ${d.title} ===\n${wrapUntrusted(`website ${d.source.url}`, body)}`;
      }
      return `=== ${d.title} ===\n${body}`;
    })
    .join('\n\n');
}

module.exports = { reload, listDocuments, getDocument, addDocument, updateDocument, deleteDocument, combinedText };
