"use strict";
const mysql = require("mysql2/promise");

const TABLES = [
  `CREATE TABLE IF NOT EXISTS bam_design_settings (name VARCHAR(50) NOT NULL PRIMARY KEY, value VARCHAR(255) NOT NULL) DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS bam_design_rule_versions (
    id INT AUTO_INCREMENT PRIMARY KEY, number INT NULL, status VARCHAR(12) NOT NULL, content MEDIUMTEXT NULL,
    source_name VARCHAR(255) NULL, error VARCHAR(500) NULL, created_by VARCHAR(191) NOT NULL, created_at DATETIME NOT NULL,
    published_by VARCHAR(191) NULL, published_at DATETIME NULL) DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS bam_design_checks (
    id INT AUTO_INCREMENT PRIMARY KEY, user_email VARCHAR(191) NOT NULL, file_name VARCHAR(255) NOT NULL, format_name VARCHAR(100) NOT NULL,
    width INT NOT NULL, height INT NOT NULL, mime VARCHAR(20) NOT NULL, rules_number INT NOT NULL, verdict VARCHAR(12) NOT NULL,
    results MEDIUMTEXT NOT NULL, created_at DATETIME NOT NULL, KEY bam_design_checks_user (user_email)) DEFAULT CHARSET=utf8mb4`,
  // Images are kept in small rows so the server's max_allowed_packet never blocks a 10 MB upload.
  `CREATE TABLE IF NOT EXISTS bam_design_image_chunks (check_id INT NOT NULL, seq INT NOT NULL, data MEDIUMBLOB NOT NULL, PRIMARY KEY (check_id, seq))`,
  `CREATE TABLE IF NOT EXISTS bam_design_comments (
    id INT AUTO_INCREMENT PRIMARY KEY, check_id INT NOT NULL, user_email VARCHAR(191) NOT NULL, body TEXT NOT NULL,
    created_at DATETIME NOT NULL, KEY bam_design_comments_check (check_id)) DEFAULT CHARSET=utf8mb4`,
  // Reference logos, kept as small PNGs (see logos.js).
  `CREATE TABLE IF NOT EXISTS bam_design_logos (
    id INT AUTO_INCREMENT PRIMARY KEY, kind VARCHAR(10) NOT NULL, label VARCHAR(100) NOT NULL, data MEDIUMBLOB NOT NULL,
    created_by VARCHAR(191) NOT NULL, created_at DATETIME NOT NULL) DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS bam_design_ai_usage (
    id INT AUTO_INCREMENT PRIMARY KEY, task VARCHAR(30) NOT NULL, input_tokens INT NOT NULL, output_tokens INT NOT NULL,
    cost_usd DECIMAL(12,6) NOT NULL, created_at DATETIME NOT NULL, KEY bam_design_ai_usage_at (created_at))`,
];

function createDb(uri) {
  if (!uri) throw new Error("Set DATABASE_URL (or BAM_DESIGN_DATABASE_URL) to a MySQL database for BAM Design Checker");
  const pool = mysql.createPool({ uri, connectionLimit: 3, timezone: "Z", charset: "utf8mb4" });
  const query = async (sql, params = []) => (await pool.query(sql, params))[0];
  return {
    query,
    async transaction(work) {
      const conn = await pool.getConnection();
      try {
        await conn.beginTransaction();
        const result = await work(async (sql, params = []) => (await conn.query(sql, params))[0]);
        await conn.commit();
        return result;
      } catch (err) {
        await conn.rollback();
        throw err;
      } finally {
        conn.release();
      }
    },
    async migrate() {
      for (const sql of TABLES) await query(sql);
    },
    end: () => pool.end(),
  };
}

module.exports = { createDb };
