"use strict";
const { HttpError } = require("./errors");
const { inspect, sizeResult, paletteResult } = require("./imageChecks");
const { getPublished } = require("./rules");
const { verdictOf, OUTCOMES } = require("./verdict");
const { logosForCheck } = require("./logos");

// Each chunk is sent as hex text, twice its size, and must fit MariaDB's default 1 MB packet.
const CHUNK = 256 * 1024;
const text = (value, max) => String(value ?? "").trim().slice(0, max);

/** One result per published rule, in order. Answers naming unknown rules are dropped; missing ones are "cannot tell". */
function mergeAnswers(rules, answers) {
  const byId = new Map(answers.map((a) => [a?.id, a]));
  return rules.map((rule) => {
    const a = byId.get(rule.id);
    const known = a && OUTCOMES.includes(a.outcome);
    return {
      ...rule,
      outcome: known ? a.outcome : "cant_tell",
      seen: known ? text(a.seen, 1000) : "The AI did not answer for this rule.",
      fix: known ? text(a.fix, 1000) : "Check this rule by eye.",
      ...(known ? {} : { unanswered: true }),
    };
  });
}

async function runCheck(db, ai, { email, file, formatId }) {
  const published = await getPublished(db);
  if (!published) throw new HttpError(409, "No guideline rules are published yet.", "no_rules");
  const { rules, colors, formats } = published.content;
  const format = formats.find((f) => f.id === formatId);
  if (!format) throw new HttpError(422, "Choose a format from the list.", "bad_format");
  const image = await inspect(file.buffer);

  const answers = await ai.judge({ buffer: file.buffer, mime: image.mime, rules, colors, format, logos: await logosForCheck(db) });
  const byCode = [sizeResult(format, image.width, image.height), await paletteResult(file.buffer, colors)].filter(Boolean);
  const results = [...byCode, ...mergeAnswers(rules, answers)];
  const verdict = verdictOf(results);

  return db.transaction(async (query) => {
    const { insertId } = await query(
      `INSERT INTO bam_design_checks (user_email, file_name, format_name, width, height, mime, rules_number, verdict, results, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
      [email, text(file.originalname, 255) || "design", format.name, image.width, image.height, image.mime, published.number, verdict, JSON.stringify(results)]);
    for (let seq = 0; seq * CHUNK < file.buffer.length; seq++) {
      await query("INSERT INTO bam_design_image_chunks (check_id, seq, data) VALUES (?, ?, ?)", [insertId, seq, file.buffer.subarray(seq * CHUNK, (seq + 1) * CHUNK)]);
    }
    return insertId;
  });
}

const summary = (row) => ({
  id: row.id, by: row.user_email, fileName: row.file_name, format: row.format_name, width: row.width, height: row.height,
  rulesVersion: row.rules_number, verdict: row.verdict, createdAt: row.created_at,
});

async function listChecks(db, { email, verdict }) {
  const where = [];
  const params = [];
  if (email) { where.push("c.user_email = ?"); params.push(email); }
  if (["aligned", "partial", "non_aligned"].includes(verdict)) { where.push("c.verdict = ?"); params.push(verdict); }
  const rows = await db.query(
    `SELECT c.id, c.user_email, c.file_name, c.format_name, c.width, c.height, c.rules_number, c.verdict, c.created_at,
            (SELECT COUNT(*) FROM bam_design_comments m WHERE m.check_id = c.id) AS comments
     FROM bam_design_checks c ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY c.id DESC LIMIT 200`, params);
  return rows.map((r) => ({ ...summary(r), comments: Number(r.comments) }));
}

async function findCheck(db, id) {
  const [row] = await db.query("SELECT * FROM bam_design_checks WHERE id = ?", [Number(id) || 0]);
  if (!row) throw new HttpError(404, "That check does not exist.", "not_found");
  return row;
}

async function getCheck(db, id) {
  const row = await findCheck(db, id);
  const comments = await db.query("SELECT user_email, body, created_at FROM bam_design_comments WHERE check_id = ? ORDER BY id", [row.id]);
  return { ...summary(row), results: JSON.parse(row.results), comments: comments.map((c) => ({ by: c.user_email, text: c.body, createdAt: c.created_at })) };
}

async function getImage(db, id) {
  const row = await findCheck(db, id);
  const chunks = await db.query("SELECT data FROM bam_design_image_chunks WHERE check_id = ? ORDER BY seq", [row.id]);
  return { mime: row.mime, data: Buffer.concat(chunks.map((c) => c.data)) };
}

async function addComment(db, id, email, body) {
  const row = await findCheck(db, id);
  const clean = text(body, 2000);
  if (!clean) throw new HttpError(422, "Write a comment first.", "empty");
  await db.query("INSERT INTO bam_design_comments (check_id, user_email, body, created_at) VALUES (?, ?, ?, UTC_TIMESTAMP())", [row.id, email, clean]);
}

async function deleteCheck(db, id, { email, role }) {
  const row = await findCheck(db, id);
  if (role !== "admin" && row.user_email !== email) throw new HttpError(403, "Only the person who ran this check, or an admin, can delete it.", "forbidden");
  await db.transaction(async (query) => {
    await query("DELETE FROM bam_design_comments WHERE check_id = ?", [row.id]);
    await query("DELETE FROM bam_design_image_chunks WHERE check_id = ?", [row.id]);
    await query("DELETE FROM bam_design_checks WHERE id = ?", [row.id]);
  });
}

module.exports = { mergeAnswers, runCheck, listChecks, getCheck, getImage, addComment, deleteCheck };
