// The hub's live list of solutions: the ones built into this repo
// (solutions.js) plus the link cards admins add on the admin page for apps
// hosted on their own subdomain. Admins also switch any of them between
// Available and Not Available. Both are kept in MySQL, so they survive a
// redeploy, and cached in memory, so checking them is instant.
const { query } = require('./db');

const STATUSES = ['available', 'unavailable'];

// Cards that exist from the first start. Admins can edit or remove them like
// any card they add themselves; a removed one doesn't come back.
const SEED_LINKS = [
  {
    id: 'bam-events',
    name: 'BAM Events',
    category: 'Events',
    description:
      'Birthday party bookings for Bricks & Minifigs stores: pick a store and time, pay online, send invitations and track RSVPs.',
    url: 'https://bam-events.zawadie.com/',
  },
  {
    id: 'learning',
    name: 'Internal Training Hub',
    category: 'Internal Training',
    description: "Zawadie's internal training platform for the team.",
    url: 'https://learning.zawadie.com/login',
  },
];

// Paths the hub already uses, which a card's address (/<id>/) must not take.
const RESERVED_IDS = ['admin', 'login', 'logout', 'invite', 'hooks', 'css', 'js', 'images'];

// solutions.js entries, the saved statuses and the added cards.
let builtIn = [];
const statuses = new Map(); // id -> status
let links = [];

const CREATE_STATUS_TABLE = `
  CREATE TABLE IF NOT EXISTS hub_solution_status (
    solution_id VARCHAR(64) NOT NULL PRIMARY KEY,
    status VARCHAR(20) NOT NULL
  )`;

// Removed cards are only marked, so the seed cards aren't re-created.
const CREATE_LINK_TABLE = `
  CREATE TABLE IF NOT EXISTS hub_link_solutions (
    id VARCHAR(64) NOT NULL PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    category VARCHAR(60) NOT NULL,
    description TEXT NOT NULL,
    url VARCHAR(500) NOT NULL,
    removed TINYINT NOT NULL DEFAULT 0,
    created_at VARCHAR(32) NOT NULL
  )`;

const LINK_COLUMNS = '(id, name, category, description, url, removed, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)';
const linkValues = (l) => [l.id, l.name, l.category, l.description, l.url, new Date().toISOString()];

async function reload() {
  const statusRows = await query('SELECT solution_id, status FROM hub_solution_status');
  statuses.clear();
  for (const row of statusRows) statuses.set(row.solution_id, row.status);
  links = await query('SELECT id, name, category, description, url FROM hub_link_solutions WHERE removed = 0 ORDER BY created_at, id');
}

// Safe to call every boot.
async function init(solutions) {
  builtIn = solutions;
  await query(CREATE_STATUS_TABLE);
  await query(CREATE_LINK_TABLE);
  for (const link of SEED_LINKS) {
    await query(`INSERT IGNORE INTO hub_link_solutions ${LINK_COLUMNS}`, linkValues(link));
  }
  await reload();
}

function statusOf(id) {
  const code = builtIn.find((s) => s.id === id);
  return statuses.get(id) || code?.status || 'available';
}

function all() {
  return [
    ...builtIn.map((s) => ({ ...s, status: statusOf(s.id), custom: false })),
    ...links.map((l) => ({ ...l, externalUrl: l.url, icon: 'globe', status: statusOf(l.id), custom: true })),
  ];
}

const get = (id) => all().find((s) => s.id === id) || null;

async function setStatus(id, status) {
  if (!get(id) || !STATUSES.includes(status)) return false;
  await query('REPLACE INTO hub_solution_status (solution_id, status) VALUES (?, ?)', [id, status]);
  statuses.set(id, status);
  return true;
}

function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
}

// Checks what an admin typed. The address may be a bare subdomain
// ("events.zawadie.com"); only https is accepted.
function parseLink(body) {
  const name = String(body.name || '').trim();
  const category = String(body.category || '').trim() || 'General';
  const description = String(body.description || '').trim();
  let address = String(body.url || '').trim();

  if (!name || !description || !address) return { error: 'Give a name, a subdomain and a description.' };
  if (name.length > 120) return { error: 'Keep the name under 120 characters.' };
  if (category.length > 60) return { error: 'Keep the category under 60 characters.' };
  if (description.length > 600) return { error: 'Keep the description under 600 characters.' };

  if (!/^[a-z][a-z0-9+.-]*:/i.test(address)) address = `https://${address}`;
  let url;
  try {
    url = new URL(address);
  } catch {
    return { error: "That subdomain isn't a valid web address." };
  }
  if (url.protocol !== 'https:') return { error: 'The address must start with https://.' };
  if (url.username || url.password || !url.hostname.includes('.')) return { error: "That subdomain isn't a valid web address." };
  if (url.href.length > 500) return { error: 'That address is too long.' };

  return { value: { name, category, description, url: url.href } };
}

async function addLink(body) {
  const { value, error } = parseLink(body);
  if (error) return { error };
  const id = slugify(value.name);
  if (!id) return { error: 'Use at least one letter or number in the name.' };
  if (RESERVED_IDS.includes(id) || get(id)) return { error: `There is already a page or solution called "${value.name}".` };

  // A card removed earlier under the same name is replaced by the new one.
  await query(`REPLACE INTO hub_link_solutions ${LINK_COLUMNS}`, linkValues({ id, ...value }));
  await query('DELETE FROM hub_solution_status WHERE solution_id = ?', [id]);
  await reload();
  return { id, ...value };
}

async function updateLink(id, body) {
  if (!links.some((l) => l.id === id)) return { error: 'That card no longer exists.' };
  const { value, error } = parseLink(body);
  if (error) return { error };
  await query('UPDATE hub_link_solutions SET name = ?, category = ?, description = ?, url = ? WHERE id = ?', [
    value.name,
    value.category,
    value.description,
    value.url,
    id,
  ]);
  await reload();
  return { id, ...value };
}

async function removeLink(id) {
  const link = links.find((l) => l.id === id);
  if (!link) return null;
  await query('UPDATE hub_link_solutions SET removed = 1 WHERE id = ?', [id]);
  await reload();
  return link;
}

module.exports = { init, all, get, statusOf, setStatus, parseLink, addLink, updateLink, removeLink };
