// The hub's MySQL (store/db.js) when there is one. A solution run on its own,
// outside the hub, may have no DATABASE_URL: then the governance tables are
// simply not available, and callers fall back (audit to the console).
function hasDatabase() {
  return Boolean(process.env.HUB_DATABASE_URL || process.env.DATABASE_URL);
}

function query(sql, params) {
  return require('../../store/db').query(sql, params);
}

module.exports = { hasDatabase, query };
