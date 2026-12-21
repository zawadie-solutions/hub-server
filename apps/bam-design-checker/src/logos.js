"use strict";
// Reference logos: the current and outdated versions, sent to the AI with every check. They live in the database
// (this repository is public) and are always stored as small PNGs, so an SVG is never served or executed.
const sharp = require("sharp");
const { HttpError } = require("./errors");

const KINDS = ["current", "old"];
const MAX_LOGOS = 8;
const MAX_STORED = 400 * 1024; // sent to MySQL as hex text, so well under a 1 MB packet
const SIZES = [800, 600, 450, 320, 220];
const BACKDROP = "#c8c8c8"; // shows both white and black outlines; transparent logos would otherwise lose one

/** Any PNG, JPEG or SVG becomes a PNG on a neutral backdrop that fits MAX_STORED. */
async function normalise(buffer) {
  const head = buffer.subarray(0, 512).toString("latin1");
  const known = buffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) || buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) || /<svg[\s>]/i.test(head);
  if (!known) throw new HttpError(422, "Upload the logo as a PNG, JPEG or SVG.", "bad_file");
  for (const size of SIZES) {
    try {
      const out = await sharp(buffer, { density: 192, limitInputPixels: 50e6 })
        .resize({ width: size, height: size, fit: "inside", withoutEnlargement: false })
        .flatten({ background: BACKDROP }).png({ compressionLevel: 9, palette: size <= 450 }).toBuffer();
      if (out.length <= MAX_STORED) return out;
    } catch {
      throw new HttpError(422, "That logo could not be read.", "bad_file");
    }
  }
  throw new HttpError(422, "That logo is too detailed. Use a simpler version.", "bad_file");
}

const listLogos = (db) => db.query("SELECT id, kind, label FROM bam_design_logos ORDER BY kind = 'old', id");

async function addLogo(db, { kind, label, buffer, email }) {
  if (!KINDS.includes(kind)) throw new HttpError(422, "Say whether this is the current or an old logo.", "bad_kind");
  const clean = String(label ?? "").trim().slice(0, 100);
  if (!clean) throw new HttpError(422, "Give the logo a name.", "empty");
  const [{ n }] = await db.query("SELECT COUNT(*) AS n FROM bam_design_logos");
  if (Number(n) >= MAX_LOGOS) throw new HttpError(409, `Keep at most ${MAX_LOGOS} reference logos. Remove one first.`, "too_many");
  const data = await normalise(buffer);
  const { insertId } = await db.query("INSERT INTO bam_design_logos (kind, label, data, created_by, created_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP())", [kind, clean, data, email]);
  return insertId;
}

async function getLogoImage(db, id) {
  const [row] = await db.query("SELECT data FROM bam_design_logos WHERE id = ?", [Number(id) || 0]);
  if (!row) throw new HttpError(404, "That logo does not exist.", "not_found");
  return row.data;
}

async function removeLogo(db, id) {
  const { affectedRows } = await db.query("DELETE FROM bam_design_logos WHERE id = ?", [Number(id) || 0]);
  if (!affectedRows) throw new HttpError(404, "That logo does not exist.", "not_found");
}

/** For the AI: current logos first, then old ones, each with its PNG bytes. */
async function logosForCheck(db) {
  const rows = await db.query("SELECT id, kind, label, data FROM bam_design_logos ORDER BY kind = 'old', id");
  return rows.map((r) => ({ kind: r.kind, label: r.label, buffer: r.data }));
}

module.exports = { KINDS, MAX_LOGOS, listLogos, addLogo, getLogoImage, removeLogo, logosForCheck };
