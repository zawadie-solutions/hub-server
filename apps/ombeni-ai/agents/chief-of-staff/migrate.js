// Applies or reverses the Chief-of-Staff database migrations. Run by a person,
// never at app start:
//   npm run cos:migrate -- status
//   npm run cos:migrate -- up   --confirm <database name>
//   npm run cos:migrate -- down --confirm <database name>
// --confirm must match the database DATABASE_URL points at, so a migration
// can't be run against the wrong one by habit. Take a backup first.
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, 'migrations');

const versions = () => fs.readdirSync(DIR).filter(f => f.endsWith('.up.sql')).map(f => f.replace('.up.sql', '')).sort();

// Our own migration files only: comment lines dropped, split on ";" at line ends.
const statements = (file) => fs.readFileSync(path.join(DIR, file), 'utf8')
  .split(/\r?\n/).filter(l => !l.trim().startsWith('--')).join('\n')
  .split(/;\s*(?:\n|$)/).map(s => s.trim()).filter(Boolean);

async function applied(conn) {
  await conn.query('CREATE TABLE IF NOT EXISTS cos_schema_migrations (version VARCHAR(64) NOT NULL PRIMARY KEY, applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP)');
  const [rows] = await conn.query('SELECT version FROM cos_schema_migrations');
  return new Set(rows.map(r => r.version));
}

async function up(conn) {
  const done = await applied(conn);
  const ran = [];
  for (const v of versions()) {
    if (done.has(v)) continue;
    for (const sql of statements(`${v}.up.sql`)) await conn.query(sql);
    await conn.query('INSERT INTO cos_schema_migrations (version) VALUES (?)', [v]);
    ran.push(v);
  }
  return ran;
}

// Reverses every applied migration, newest first.
async function down(conn) {
  const done = await applied(conn);
  const ran = [];
  for (const v of versions().reverse()) {
    if (!done.has(v)) continue;
    for (const sql of statements(`${v}.down.sql`)) await conn.query(sql);
    await conn.query('DELETE FROM cos_schema_migrations WHERE version = ?', [v]);
    ran.push(v);
  }
  return ran;
}

async function main(argv) {
  require('dotenv').config({ quiet: true });
  const mysql = require('mysql2/promise');
  const [command = 'status', flag, confirm] = argv;
  if (!['status', 'up', 'down'].includes(command)) throw new Error('Use status, up or down.');
  const uri = process.env.HUB_DATABASE_URL || process.env.DATABASE_URL;
  if (!uri) throw new Error('DATABASE_URL is not set.');
  const conn = await mysql.createConnection({ uri });
  try {
    const [[{ name }]] = await conn.query('SELECT DATABASE() AS name');
    console.log(`Database: ${name}`);
    if (command === 'status') {
      const done = await applied(conn);
      for (const v of versions()) console.log(`${done.has(v) ? 'applied' : 'pending'}  ${v}`);
      return;
    }
    if (flag !== '--confirm' || confirm !== name) throw new Error(`Nothing changed. To continue, back up first, then add: --confirm ${name}`);
    const ran = command === 'up' ? await up(conn) : await down(conn);
    console.log(ran.length ? `${command}: ${ran.join(', ')}` : 'Nothing to do.');
  } finally {
    await conn.end();
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = { up, down, statements, versions };
