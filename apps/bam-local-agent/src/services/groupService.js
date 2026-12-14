// Group finder and outreach tracking: adult groups near a store that could book an event, how to approach each, and
// where the conversation with them stands. Only organisations are collected, never private people, every group must
// cite a web page, and nothing counts until a person has reviewed it.
import pool from '../config/db.js';
import { wrapUntrusted } from '../../../../lib/ai/guardrails.js';
import { openai, CHAT_MODEL } from '../config/openai.js';
import { findBrandViolations, BRAND_RULES } from './ragService.js';
import { cleanUrl, verifySources, textAndSources, pageText } from './sources.js';
import { GROUP_CATEGORIES, groupKey, outreachProblem, vouchedFor } from './monitoring.js';

const MODEL = process.env.OPENAI_GROUP_MODEL || process.env.OPENAI_RESEARCH_MODEL || CHAT_MODEL;
export const GROUP_TIMEOUT_MS = 170_000;
const MAX_PER_SEARCH = 5;

// One search per kind of group: a single broad search returns mostly directory pages.
const SEARCHES = {
  hobby_club: 'LEGO user groups and adult LEGO fan clubs serving this area, and tabletop gaming, collector and maker clubs',
  employer: 'larger employers with offices near the store that could book a team-building event',
  college: 'colleges and universities near the store, and their adult student clubs or alumni chapters',
  social_club: 'adult social groups, young professional networks and adult recreation leagues',
  community_org: 'public libraries with adult programs, the chamber of commerce and civic clubs'
};

function systemPrompt(category) {
  return `You find local ADULT groups that a Bricks & Minifigs (LEGO buy, sell and trade) store could invite to events: adult birthday parties, team-building sessions, build nights and club meet-ups.

Use web search. This search is ONLY for: ${SEARCHES[category]}. Look for real, currently active organisations close to the store, and open each organisation's own website to confirm it.

Rules:
- Never list a shop that sells LEGO or toys (a competitor) or another Bricks & Minifigs store. Never list an event planner, team-building company or venue that sells events: list only those who would be the customer.
- Organisations only. Never list a private person, and never give any person's name, email address or phone number.
- Every group MUST have in "sources" the full URL of a page from this search that names it: best the organisation's own website or official social page, otherwise a city, library, chamber of commerce or news page from the last two years. Never a business directory, video or old blog post. Copy URLs exactly. Leave out any group you cannot point to such a page for.
- Only groups active in the last year whose members or staff would plausibly book a group LEGO building event. Leave out the doubtful fits.
- "why" and "approach" are one or two sentences each, specific to this group. "approach" says how to make first contact through a public channel and what to offer.
- "message" is a short first message from the store (under 120 words) with a concrete proposal. Use [Your name] for the sender. Do not invent prices, dates or agreements.
- Fewer real groups beat more doubtful ones. At most ${MAX_PER_SEARCH}.
- The request may list groups already on file. If one is still active and nearby, list it again with exactly that name; also look for others.

${BRAND_RULES}

Return ONLY a JSON object:
{ "groups": [ { "name": "", "category": "${GROUP_CATEGORIES.join('|')}", "why": "", "approach": "", "subject": "", "message": "", "sources": ["URL"] } ] }`;
}

// The prompt asks for no contact details, but the model sometimes adds them anyway, unchecked, so they are taken out here.
const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)+/g;
const PHONE = /(\+?1[-. ]?)?(\(\d{3}\)|\b\d{3})[-. ]?\d{3}[-. ]\d{4}\b/g;
const text = (v, max) => (typeof v === 'string' ? v.replace(/[*`#]+/g, '').replace(EMAIL, '(email on their page)').replace(PHONE, '(number on their page)').trim().slice(0, max) : '');

/** The model's reply as clean group records; anything unusable or breaking the brand rules is left out. */
export function parseGroups(raw) {
  const s = String(raw ?? ''), start = s.indexOf('{'), end = s.lastIndexOf('}');
  let obj;
  try { obj = JSON.parse(s.slice(start, end + 1)); } catch { throw new Error('The group search did not come back in the expected format.'); }
  const seen = new Set();
  return (Array.isArray(obj.groups) ? obj.groups : []).map((g) => ({
    name: text(g?.name, 200),
    category: GROUP_CATEGORIES.includes(g?.category) ? g.category : 'other',
    why: text(g?.why, 500),
    approach: text(g?.approach, 500),
    subject: text(g?.subject, 160),
    message: text(g?.message, 1200),
    sources: Array.isArray(g?.sources) ? [...new Set(g.sources.map(cleanUrl).filter(Boolean))].slice(0, 3) : []
  })).filter((g) => {
    const key = groupKey(g.name);
    if (!key || seen.has(key) || !g.why || !g.approach || findBrandViolations(Object.values(g).join(' ')).length) return false;
    seen.add(key);
    return true;
  });
}

async function searchCategory(store, where, category, known) {
  const response = await openai.responses.create({
    model: MODEL,
    tools: [{ type: 'web_search_preview', search_context_size: 'medium', user_location: { type: 'approximate', country: 'US', city: store.city, region: store.state } }],
    input: [
      { role: 'system', content: systemPrompt(category) },
      { role: 'user', content: `Store: ${store.name}\nAddress: ${where}\nToday: ${new Date().toISOString().slice(0, 10)}${known.length ? `\n\nGroups already on file:\n${wrapUntrusted('group names on file', known.join('\n'))}` : ''}` }
    ]
  }, { timeout: GROUP_TIMEOUT_MS });
  const { text: reply, sources: cited } = textAndSources(response);
  const { chunks } = await verifySources(parseGroups(reply), cited, { web: true, min: 0 });
  return chunks;
}

/**
 * Searches for groups near one store and merges them with those on file. Needs web search: without a page to check,
 * a named group could simply be made up. Returns { found, added }.
 */
export async function researchGroups(store) {
  const [existing] = await pool.execute('SELECT id, name, name_key, reviewed_at FROM outreach_groups WHERE location_id = ?', [store.location_id]);
  const where = [store.address, `${store.city}, ${store.state} ${store.zip || ''}`.trim()].filter(Boolean).join(', ');
  const searches = await Promise.allSettled(Object.keys(SEARCHES).map((category) => searchCategory(store, where, category, existing.map((g) => g.name))));
  const failed = searches.filter((r) => r.status === 'rejected');
  if (failed.length === searches.length) throw failed[0].reason;
  for (const r of failed) console.error(`[groups] ${store.location_id}: one search failed: ${r.reason.message}`);

  const unique = new Map();
  for (const g of searches.flatMap((r) => r.value ?? [])) if (!unique.has(groupKey(g.name))) unique.set(groupKey(g.name), g);
  const { kept: groups, dropped } = await vouchedFor([...unique.values()], { read: pageText });
  if (dropped.length) console.log(`[groups] ${store.location_id}: left out, no page backs them: ${dropped.join('; ')}`);
  if (!groups.length) throw new Error('No group could be backed by a reliable web page this time. Try again later.');

  const byKey = new Map(existing.map((g) => [g.name_key, g]));
  let added = 0;
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    await conn.execute('UPDATE outreach_groups SET seen_latest = 0, is_new = 0 WHERE location_id = ?', [store.location_id]);
    for (const g of groups) {
      const old = byKey.get(groupKey(g.name));
      const fields = [g.category, g.why, g.approach, g.subject, g.message, JSON.stringify(g.sources), g.check_by_hand ? 1 : 0];
      if (!old) {
        await conn.execute(
          `INSERT INTO outreach_groups (location_id, name, name_key, category, why, approach, draft_subject, draft_message, sources, check_by_hand, is_new, last_seen_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
          [store.location_id, g.name, groupKey(g.name), ...fields, existing.length ? 1 : 0]
        );
        added++;
      } else if (old.reviewed_at) {
        // A reviewed group keeps the wording a person approved.
        await conn.execute('UPDATE outreach_groups SET seen_latest = 1, last_seen_at = NOW() WHERE id = ?', [old.id]);
      } else {
        await conn.execute(
          'UPDATE outreach_groups SET category = ?, why = ?, approach = ?, draft_subject = ?, draft_message = ?, sources = ?, check_by_hand = ?, seen_latest = 1, last_seen_at = NOW() WHERE id = ?',
          [...fields, old.id]
        );
      }
    }
    await conn.commit();
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally { conn.release(); }
  return { found: groups.length, added };
}

const parseList = (v) => { try { return typeof v === 'string' ? JSON.parse(v) : v ?? []; } catch { return []; } };

/** All groups, for the Settings page. */
export async function listGroups() {
  const [rows] = await pool.query('SELECT * FROM outreach_groups ORDER BY location_id, is_new DESC, id');
  return rows.map(({ name_key, sources, seen_latest, is_new, ...g }) => ({ ...g, sources: parseList(sources), seen_latest: !!seen_latest, is_new: !!is_new, check_by_hand: !!g.check_by_hand }));
}

const fail = (status, message) => Object.assign(new Error(message), { status });

/** Changes any of: reviewed (boolean), status, notes. */
export async function updateGroup(id, { reviewed, status, notes } = {}, who = 'admin key') {
  const [[g]] = await pool.execute('SELECT status, notes, reviewed_at FROM outreach_groups WHERE id = ?', [id]);
  if (!g) throw fail(404, 'Group not found.');
  const nextStatus = status ?? g.status;
  const nextReviewed = typeof reviewed === 'boolean' ? reviewed : !!g.reviewed_at;
  const problem = outreachProblem({ status: nextStatus, reviewed: nextReviewed });
  if (problem) throw fail(400, problem);

  const sets = ['status = ?', 'notes = ?', 'updated_by = ?', 'updated_at = NOW()'];
  const values = [nextStatus, notes === undefined ? g.notes : String(notes).trim().slice(0, 1000) || null, who];
  if (reviewed === true) { sets.push('reviewed_at = NOW()', 'reviewed_by = ?', 'is_new = 0'); values.push(who); }
  if (reviewed === false) sets.push('reviewed_at = NULL', 'reviewed_by = NULL');
  if (['contacted', 'replied', 'booked'].includes(status)) sets.push('contacted_at = COALESCE(contacted_at, NOW())');
  await pool.execute(`UPDATE outreach_groups SET ${sets.join(', ')} WHERE id = ?`, [...values, id]);
}
