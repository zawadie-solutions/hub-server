"use strict";
// The guideline manager: at most one person, chosen by a hub admin.
const MANAGER = "guideline_manager";

async function getManager(db) {
  const rows = await db.query("SELECT value FROM bam_design_settings WHERE name = ?", [MANAGER]);
  return rows[0]?.value ?? null;
}

async function setManager(db, email) {
  if (!email) return db.query("DELETE FROM bam_design_settings WHERE name = ?", [MANAGER]);
  const value = String(email).trim().toLowerCase();
  return db.query("INSERT INTO bam_design_settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = ?", [MANAGER, value, value]);
}

async function clearIfManager(db, email) {
  if ((await getManager(db)) === String(email).trim().toLowerCase()) await setManager(db, null);
}

/** 'admin' | 'manager' | 'user' for a person the hub already let in. */
async function roleOf(db, user) {
  if (user.role === "admin") return "admin";
  return (await getManager(db)) === user.email.toLowerCase() ? "manager" : "user";
}

module.exports = { getManager, setManager, clearIfManager, roleOf };
