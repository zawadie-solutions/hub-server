// Rules for the monthly monitoring, outreach tracking and adult events. No database or AI imports, so they can be tested
// on their own (hub-server/tests/bamLocalAgent.test.js).

export function cosineSimilarity(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

/* ---------- comparing a research run with the one before ---------- */

const UNCHANGED_AT = 0.93;   // a rewording of the same fact...
const SAME_TOPIC_AT = 0.85;  // ...or the same subject with something different in it

// Dates, ages, counts and month names: if these differ, the fact changed even when the wording is nearly the same.
const figures = (text) => [...new Set(String(text).toLowerCase().match(/\d+|\b(january|february|march|april|may|june|july|august|september|october|november|december)\b/g) ?? [])].sort().join(' ');

// The wording with dates and numbers taken out: two entries alike in this are about the same thing.
const wording = (text) => String(text).toLowerCase().replace(/\d+|\b(january|february|march|april|may|june|july|august|september|october|november|december)\b/g, '').replace(/[^a-z]+/g, ' ').trim();

/**
 * Decides what a new research run does to the AI entries already on file, so that nothing a person approved disappears
 * just because the research ran again.
 *   current: [{ id, chunkType, content, embedding, reviewed }]   active AI entries
 *   fresh:   [{ chunkType, content, embedding, ... }]            what the new run returned
 * Returns { insert: [fresh entry + { change: null|'new'|'updated', replaces: id|null }], archive: [ids], notFound: [ids] }.
 * - unchanged facts keep the existing entry (and its review);
 * - reviewed entries are never archived here: one that changed is replaced only when the new version is reviewed,
 *   and one the run did not find again is flagged for a person to decide;
 * - unreviewed entries that were not found again are archived (kept as history).
 */
export function planRefresh(current, fresh) {
  const pairs = [];
  fresh.forEach((f, i) => {
    for (const c of current) {
      if (c.chunkType !== f.chunkType) continue;
      const score = c.content === f.content ? 2 : Math.max(cosineSimilarity(c.embedding, f.embedding), wording(c.content) === wording(f.content) ? 1 : 0);
      if (score >= SAME_TOPIC_AT) pairs.push({ i, c, score });
    }
  });
  pairs.sort((a, b) => b.score - a.score);

  const match = new Map(), used = new Set();
  for (const { i, c, score } of pairs) {
    if (match.has(i) || used.has(c.id)) continue;
    match.set(i, { old: c, same: score === 2 || (score >= UNCHANGED_AT && figures(c.content) === figures(fresh[i].content)) });
    used.add(c.id);
  }

  const insert = [], archive = [];
  fresh.forEach((f, i) => {
    const m = match.get(i);
    if (m?.same) return;
    const replaces = m?.old.reviewed ? m.old.id : null;
    if (m && !m.old.reviewed) archive.push(m.old.id);
    insert.push({ ...f, change: current.length ? (m ? 'updated' : 'new') : null, replaces });
  });
  const notFound = [];
  for (const c of current) {
    if (used.has(c.id)) continue;
    if (c.reviewed) notFound.push(c.id); else archive.push(c.id);
  }
  return { insert, archive, notFound };
}

/* ---------- outreach ---------- */

export const GROUP_CATEGORIES = ['hobby_club', 'employer', 'college', 'social_club', 'community_org', 'other'];
export const OUTREACH_STATUSES = ['not_contacted', 'contacted', 'replied', 'booked', 'not_a_fit'];
const NEEDS_REVIEW = ['contacted', 'replied', 'booked'];

/** "The Atlanta LEGO Users Group, Inc." and "Atlanta Lego User's Group" are the same group. */
export const groupKey = (name) => String(name ?? '').toLowerCase().replace(/['’]/g, '').replace(/&/g, ' and ')
  .replace(/[^a-z0-9]+/g, ' ').replace(/\b(the|inc|llc)\b/g, ' ').replace(/users\b/g, 'user').replace(/\s+/g, '').slice(0, 180);

/** Returns a message when this review / status combination is not allowed, otherwise null. */
export function outreachProblem({ status, reviewed }) {
  if (!OUTREACH_STATUSES.includes(status)) return 'Unknown status.';
  if (!reviewed && NEEDS_REVIEW.includes(status)) return 'Check the group and mark it reviewed before recording outreach.';
  return null;
}

/* ---------- adult events ---------- */

const ADULT_RE = /\b(adults?(['’]s?)?(?![- ]and[- ](kids|children|famil))|grown[- ]?ups?|afols?|(18|21)\s*(\+|and (over|up))|team[- ]building|corporate (event|party|outing)|bachelor(ette)?)/i;
const KIDS_TOO_RE = /\b(kids?|children|famil(y|ies)) (and|&|with) adults?\b|\badults? (and|&|with) (their )?(kids?|children|famil(y|ies))\b|\ball ages\b/i;

/** True when the request is for an adults-only audience. */
export const isAdultRequest = (query) => {
  const q = String(query ?? '');
  return ADULT_RE.test(q) && !KIDS_TOO_RE.test(q);
};

/* ---------- is a web page good enough to vouch for a group? ---------- */

// Business directories and video or pin boards: they list almost anything, often years out of date.
const WEAK_HOSTS = /(^|\.)(yellowpages|yellowbot|yelp|mapquest|manta|bizapedia|cylex|hotfrog|superpages|merchantcircle|foursquare|zoominfo|dnb|chamberofcommerce|youtube|youtu|vimeo|tiktok|pinterest)\.(com|be|us|net)$/i;

/** Why a source URL is too weak to use ('directory or video site', 'old page'), or null when it is acceptable. */
export function weakSource(url, today = new Date()) {
  let u;
  try { u = new URL(url); } catch { return 'not a web address'; }
  if (WEAK_HOSTS.test(u.hostname)) return 'directory or video site';
  const year = u.pathname.match(/\/(20\d\d)(\/|-|$)/)?.[1];
  return year && Number(year) < today.getFullYear() - 2 ? 'old page' : null;
}

const words = (t) => String(t ?? '').toLowerCase().replace(/['’]/g, '').replace(/&/g, ' and ').match(/[a-z0-9]+/g)?.filter((w) => !['the', 'inc', 'llc', 'of'].includes(w)).map((w) => (w === 'users' ? 'user' : w)) ?? [];

/**
 * True when the page (its text, or its own address) names the group: every word of the name close together, or a short
 * name given in brackets such as "(DixieLUG)".
 */
export function mentionsGroup(pageText, url, name) {
  const names = [String(name).replace(/\([^)]*\)/g, ' '), ...[...String(name).matchAll(/\(([^)]{4,})\)/g)].map((m) => m[1])];
  const page = words(pageText);
  const address = words(url).join('');
  return names.some((n) => {
    const want = words(n);
    const joined = want.join('');
    if (joined.length < 3) return false;
    if (joined.length >= 6 && address.includes(joined)) return true;
    const span = want.length + 3;
    return page.some((w, i) => want.includes(w) && want.every((x) => page.slice(i, i + span).includes(x)));
  });
}

/** A government or college page: .gov, .edu or a US state address such as cobb.ga.us. */
export function officialSource(url) {
  try { return /\.(gov|edu|[a-z]{2}\.us)$/i.test(new URL(url).hostname); } catch { return false; }
}

/**
 * Keeps only groups that a decent page actually names: drops directory, video and old pages, then reads each remaining
 * page for the group's name. `read` gives the page's text, or null when the site refuses the app. A government or
 * college page that refuses keeps its group, marked for a person to check by hand.
 */
export async function vouchedFor(groups, { read, today = new Date() }) {
  const checked = await Promise.all(groups.map(async (g) => {
    const decent = g.sources.filter((u) => !weakSource(u, today));
    const pages = await Promise.all(decent.map(read));
    const named = decent.filter((u, i) => mentionsGroup(pages[i], u, g.name));
    const blocked = decent.filter((u, i) => pages[i] === null && officialSource(u));
    return { ...g, sources: named.length ? named : blocked, check_by_hand: !named.length && blocked.length > 0 };
  }));
  const kept = checked.filter((g) => g.sources.length);
  const dropped = checked.map((g, i) => (g.sources.length ? null : `${g.name} [${groups[i].sources.join(' ')}]`)).filter(Boolean);
  return { kept, dropped };
}
