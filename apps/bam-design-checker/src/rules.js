"use strict";
// Versions of the rules. One "working" row (reading, draft or failed) at most, one published version at a time.
const { HttpError } = require("./errors");
const { AREAS, DEFAULT_FORMATS, LOGO_RULE } = require("./defaults");

const WORKING = "status IN ('reading','draft','failed')";
const STUCK_MS = 15 * 60 * 1000;

const text = (value, max) => String(value ?? "").trim().slice(0, max);
const int = (value, min, max) => {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

/** Turns anything (a person's edit or the AI's draft) into well-formed rules, dropping what is unusable. */
function cleanContent(content) {
  const list = (v) => (Array.isArray(v) ? v : []);
  const rules = list(content?.rules)
    .map((r) => ({ area: AREAS.includes(r?.area) ? r.area : "Other", text: text(r?.text, 500), required: Boolean(r?.required) }))
    .filter((r) => r.text)
    .slice(0, 80)
    .map((r, i) => ({ id: `R${i + 1}`, ...r }));
  const colors = list(content?.colors)
    .map((c) => ({ name: text(c?.name, 60), hex: text(c?.hex, 7).toUpperCase() }))
    .filter((c) => /^#[0-9A-F]{6}$/.test(c.hex))
    .slice(0, 30);
  const formats = list(content?.formats)
    .map((f) => ({
      name: text(f?.name, 100),
      sizes: list(f?.sizes).map((s) => [int(s?.[0], 50, 10000), int(s?.[1], 50, 10000)]).filter(([w, h]) => w && h).slice(0, 4),
      safeTop: int(f?.safeTop ?? 0, 0, 45) ?? 0,
      safeBottom: int(f?.safeBottom ?? 0, 0, 45) ?? 0,
    }))
    .filter((f) => f.name && f.sizes.length)
    .slice(0, 12)
    .map((f, i) => ({ id: `f${i + 1}`, ...f }));
  return { rules, colors, formats: formats.length ? formats : DEFAULT_FORMATS.map((f, i) => ({ ...f, id: `f${i + 1}` })) };
}

function fromRow(row) {
  if (!row) return null;
  const stuck = row.status === "reading" && Date.now() - row.created_at.getTime() > STUCK_MS;
  return {
    id: row.id,
    number: row.number,
    status: stuck ? "failed" : row.status,
    error: stuck ? "Reading the guideline was interrupted. Upload it again." : row.error,
    sourceName: row.source_name,
    createdAt: row.created_at,
    publishedBy: row.published_by,
    publishedAt: row.published_at,
    content: row.content ? JSON.parse(row.content) : null,
  };
}

const getPublished = async (db) => fromRow((await db.query("SELECT * FROM bam_design_rule_versions WHERE status = 'published' LIMIT 1"))[0]);
const getWorking = async (db) => fromRow((await db.query(`SELECT * FROM bam_design_rule_versions WHERE ${WORKING} ORDER BY id DESC LIMIT 1`))[0]);

async function listVersions(db) {
  const rows = await db.query("SELECT number, status, published_by, published_at FROM bam_design_rule_versions WHERE number IS NOT NULL ORDER BY number DESC");
  return rows.map((r) => ({ number: r.number, active: r.status === "published", publishedBy: r.published_by, publishedAt: r.published_at }));
}

const insertWorking = (query, { status, content, sourceName, email }) =>
  query("INSERT INTO bam_design_rule_versions (status, content, source_name, created_by, created_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP())",
    [status, content ? JSON.stringify(content) : null, sourceName ?? null, email]);

/** A draft to edit by hand, copied from the published rules. Keeps a draft that already exists. */
async function startDraft(db, email) {
  const working = await getWorking(db);
  if (working?.status === "draft") return working;
  if (working?.status === "reading") throw new HttpError(409, "A guideline is still being read.", "reading");
  const published = await getPublished(db);
  await db.transaction(async (query) => {
    await query(`DELETE FROM bam_design_rule_versions WHERE ${WORKING}`);
    await insertWorking(query, { status: "draft", content: published?.content ?? cleanContent({}), email });
  });
  return getWorking(db);
}

async function saveDraft(db, content) {
  const working = await getWorking(db);
  if (working?.status !== "draft") throw new HttpError(409, "There is no draft to save.", "no_draft");
  await db.query("UPDATE bam_design_rule_versions SET content = ? WHERE id = ? AND status = 'draft'", [JSON.stringify(cleanContent(content)), working.id]);
  return getWorking(db);
}

async function publish(db, email) {
  await db.transaction(async (query) => {
    const [draft] = await query("SELECT * FROM bam_design_rule_versions WHERE status = 'draft' ORDER BY id DESC LIMIT 1 FOR UPDATE");
    if (!draft) throw new HttpError(409, "There is no draft to publish.", "no_draft");
    if (!JSON.parse(draft.content).rules.length) throw new HttpError(422, "Add at least one rule before publishing.", "no_rules");
    const [{ next }] = await query("SELECT COALESCE(MAX(number), 0) + 1 AS next FROM bam_design_rule_versions");
    await query("UPDATE bam_design_rule_versions SET status = 'archived' WHERE status = 'published'");
    await query("UPDATE bam_design_rule_versions SET status = 'published', number = ?, published_by = ?, published_at = UTC_TIMESTAMP() WHERE id = ?",
      [next, email, draft.id]);
  });
  return getPublished(db);
}

const discard = (db) => db.query(`DELETE FROM bam_design_rule_versions WHERE ${WORKING}`);

/**
 * Starts reading a guideline PDF. Returns once the 'reading' row exists; `done` settles when the AI has finished.
 * The PDF itself is never stored.
 */
async function readGuideline(db, ai, { buffer, name }, email) {
  const working = await getWorking(db);
  if (working?.status === "reading") throw new HttpError(409, "A guideline is already being read.", "reading");
  await ai.ready();
  const { insertId } = await db.transaction(async (query) => {
    await query(`DELETE FROM bam_design_rule_versions WHERE ${WORKING}`);
    return insertWorking(query, { status: "reading", sourceName: text(name, 255), email });
  });
  const done = (async () => {
    try {
      const content = cleanContent(await ai.draftRules({ buffer, name: text(name, 255) || "guideline.pdf" }));
      if (!content.rules.length) throw new HttpError(422, "No design rules were found in that PDF.", "no_rules");
      content.rules = cleanContent({ rules: [LOGO_RULE, ...content.rules] }).rules;
      await db.query("UPDATE bam_design_rule_versions SET status = 'draft', content = ? WHERE id = ? AND status = 'reading'", [JSON.stringify(content), insertId]);
    } catch (err) {
      console.error("[bam-design-checker] reading the guideline failed:", err.message);
      const message = err instanceof HttpError ? err.message : "The guideline could not be read. Try again.";
      await db.query("UPDATE bam_design_rule_versions SET status = 'failed', error = ? WHERE id = ? AND status = 'reading'", [message.slice(0, 500), insertId]);
    }
  })().catch((err) => console.error("[bam-design-checker] could not record the failure:", err.message));
  return { done };
}

module.exports = { cleanContent, getPublished, getWorking, listVersions, startDraft, saveDraft, publish, discard, readGuideline };
