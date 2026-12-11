const http = require('http');
const https = require('https');
const dns = require('dns');
const net = require('net');
const zlib = require('zlib');
const { detectInjection, stripHiddenChars } = require('../../../lib/ai/guardrails');

// Reads a whole public website into plain text for the knowledge base.
//
// Security (Zawadie AI Governance Framework, sections 8.1 and 9):
// - https only, on the standard port, no user:password in the address.
// - Every connection is checked AFTER the name is looked up, so neither the
//   address nor a redirect nor a DNS trick can reach Zawadie's own servers,
//   the local network or cloud metadata (no SSRF).
// - Only the same site is crawled, robots.txt is followed, and page count,
//   page size, time and total text are all capped.
// - Scripts, styles and hidden characters are removed, and lines that try to
//   give an AI instructions are left out and reported to the admin.

const USER_AGENT = 'ZawadieOmbeniBot/1.0 (+https://zawadie.com; knowledge base reader)';
const LIMITS = {
  maxPages: 50,
  pageBytes: 2 * 1024 * 1024,
  pageTimeoutMs: 15_000,
  totalTimeMs: 120_000,
  maxChars: 120_000,
  maxRedirects: 5,
  concurrency: 4,
};

// ------------------------------------------------------------ address rules

function ipv4Blocked(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0) ||
    (a === 198 && (b === 18 || b === 19));
}

/** True for any address that isn't on the public internet. */
function isBlockedAddress(ip) {
  if (net.isIPv4(ip)) return ipv4Blocked(ip);
  if (!net.isIPv6(ip)) return true;
  const v6 = ip.toLowerCase();
  const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return ipv4Blocked(mapped[1]);
  return v6 === '::' || v6 === '::1' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith('ff') || v6.startsWith('64:ff9b') || v6.startsWith('2001:db8');
}

// Looks the name up and refuses private answers. Used as the socket's lookup,
// so the address checked is the address connected to.
function safeLookup(hostname, options, callback) {
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err);
    const bad = addresses.find(a => isBlockedAddress(a.address));
    if (bad || addresses.length === 0) {
      const e = new Error(`${hostname} points to a private or internal address, which isn't allowed`);
      e.code = 'EBLOCKED';
      return callback(e);
    }
    if (options && options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

/** Checks an address someone typed in. Returns a URL or throws a readable error. */
function validateStartUrl(input) {
  let raw = String(input || '').trim();
  if (!raw) throw new Error('Enter a website address');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('That isn\'t a valid website address');
  }
  if (url.protocol !== 'https:') throw new Error('Only https:// websites can be added');
  if (url.username || url.password) throw new Error('Website addresses with a username or password aren\'t allowed');
  if (url.port && url.port !== '443') throw new Error('Only websites on the standard https port can be added');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(host) && isBlockedAddress(host)) throw new Error('Private or internal addresses aren\'t allowed');
  if (!net.isIP(host) && (!host.includes('.') || /\.(local|localhost|internal|lan|home|corp|test|invalid)$/i.test(host) || host === 'localhost')) {
    throw new Error('Enter a public website address, like https://example.com');
  }
  url.hash = '';
  return url;
}

// ------------------------------------------------------------------ fetching

function siteKey(hostname) {
  return hostname.toLowerCase().replace(/^www\./, '');
}

function requestOnce(url, { timeoutMs, maxBytes }) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(url, {
      method: 'GET',
      lookup: safeLookup,
      timeout: timeoutMs,
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,text/plain;q=0.9,*/*;q=0.1', 'Accept-Encoding': 'gzip, deflate, br' },
    }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        return resolve({ status, location: res.headers.location });
      }
      const type = String(res.headers['content-type'] || '').toLowerCase();
      const declared = Number(res.headers['content-length'] || 0);
      if (declared > maxBytes) {
        res.destroy();
        return resolve({ status, type, body: '', skipped: 'too large' });
      }
      let stream = res;
      const enc = String(res.headers['content-encoding'] || '').toLowerCase();
      if (enc === 'gzip') stream = res.pipe(zlib.createGunzip());
      else if (enc === 'deflate') stream = res.pipe(zlib.createInflate());
      else if (enc === 'br') stream = res.pipe(zlib.createBrotliDecompress());
      const chunks = [];
      let size = 0;
      stream.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) {
          res.destroy();
          stream.destroy();
          resolve({ status, type, body: '', skipped: 'too large' });
          return;
        }
        chunks.push(c);
      });
      stream.on('end', () => resolve({ status, type, body: Buffer.concat(chunks).toString('utf-8') }));
      stream.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', reject);
    req.end();
  });
}

/** GET with redirects followed by hand, each one re-checked. */
async function safeGet(url, { site, timeoutMs = LIMITS.pageTimeoutMs, maxBytes = LIMITS.pageBytes } = {}) {
  let current = url;
  for (let hop = 0; hop <= LIMITS.maxRedirects; hop++) {
    const res = await requestOnce(current, { timeoutMs, maxBytes });
    if (!res.location) return { ...res, url: current };
    let next;
    try {
      next = new URL(res.location, current);
    } catch {
      throw new Error('bad redirect');
    }
    if (next.protocol !== 'https:' || next.username || next.password || (next.port && next.port !== '443')) throw new Error('redirected to a disallowed address');
    if (site && siteKey(next.hostname) !== site) throw new Error(`redirected to another website (${next.hostname})`);
    next.hash = '';
    current = next;
  }
  throw new Error('too many redirects');
}

// ---------------------------------------------------------------- robots.txt

function parseRobots(text) {
  const groups = [];
  let group = null;
  let lastWasAgent = false;
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === 'user-agent') {
      if (!lastWasAgent) {
        group = { agents: [], rules: [] };
        groups.push(group);
      }
      group.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (group && (key === 'allow' || key === 'disallow')) group.rules.push({ allow: key === 'allow', path: value });
    }
  }
  const mine = groups.filter(g => g.agents.some(a => a !== '*' && 'zawadieombenibot'.includes(a)));
  const chosen = mine.length ? mine : groups.filter(g => g.agents.includes('*'));
  const rules = chosen.flatMap(g => g.rules).filter(r => r.path !== '' || r.allow);
  return function allowed(pathAndQuery) {
    let best = null;
    for (const r of rules) {
      if (!r.path) continue;
      const pattern = '^' + r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$');
      if (new RegExp(pattern).test(pathAndQuery) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
    }
    return !best || best.allow;
  };
}

// ------------------------------------------------------------- HTML to text

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', bull: '•', middot: '·' };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** { title, text, links } from a page's HTML. */
function htmlToText(html, baseUrl) {
  let h = String(html || '');
  const title = decodeEntities(((h.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '').replace(/\s+/g, ' ').trim());
  const links = [];
  for (const m of h.matchAll(/<a\s[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
    const href = decodeEntities(m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (!href || /^(mailto|tel|javascript|data):/i.test(href)) continue;
    try {
      links.push(new URL(href, baseUrl));
    } catch { /* skip */ }
  }
  h = h
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|object|canvas|head|nav)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    // Elements hidden from people can carry instructions meant only for an AI.
    .replace(/<([a-z0-9]+)\b[^>]*(\shidden\b|aria-hidden\s*=\s*["']?true|display\s*:\s*none|visibility\s*:\s*hidden)[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<h([1-6])\b[^>]*>/gi, (m, n) => `\n${'#'.repeat(Math.min(Number(n) + 1, 4))} `)
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/(p|div|section|article|header|footer|li|ul|ol|table|tr|h[1-6]|blockquote|main|aside|address|figure|figcaption|dd|dt)\s*>/gi, '\n')
    .replace(/<(td|th)\b[^>]*>/gi, ' | ')
    .replace(/<[^>]+>/g, ' ');
  const text = stripHiddenChars(decodeEntities(h))
    .split('\n')
    .map(l => l.replace(/[ \t\f\v\u00a0]+/g, ' ').trim())
    // Drop empty lines and number-only fragments ("0", "M+", "%") from counters and widgets.
    .filter(l => l && !/^[-|#\s]+$/.test(l) && !(l.length < 4 && !/[a-z]{2}/i.test(l)))
    .join('\n');
  return { title, text, links };
}

const SKIP_EXT = /\.(pdf|jpe?g|png|gif|webp|svg|ico|bmp|tiff?|mp[34]|m4a|wav|avi|mov|webm|zip|rar|7z|gz|tar|exe|dmg|msi|apk|docx?|xlsx?|pptx?|csv|xml|json|js|css|woff2?|ttf|eot|rss|atom)$/i;

function normalizePageUrl(u) {
  const url = new URL(u.toString());
  url.hash = '';
  for (const p of [...url.searchParams.keys()]) if (/^(utm_|fbclid|gclid|mc_|ref$|_hs)/i.test(p)) url.searchParams.delete(p);
  if (url.pathname !== '/' && url.pathname.endsWith('/')) url.pathname = url.pathname.slice(0, -1);
  return url;
}

// ------------------------------------------------------------------ crawling

/**
 * Crawls a website and returns:
 * { url, site, title, body, pages: [{url,title,chars}], skipped: [{url,reason}],
 *   flagged: [{url, line, signals}], truncated, robotsBlocked }
 */
async function scrapeWebsite(input, { maxPages = LIMITS.maxPages } = {}) {
  const start = validateStartUrl(input);
  const site = siteKey(start.hostname);
  const deadline = Date.now() + LIMITS.totalTimeMs;
  const pagesLimit = Math.max(1, Math.min(LIMITS.maxPages, Number(maxPages) || LIMITS.maxPages));

  let robotsAllowed = () => true;
  try {
    const robots = await safeGet(new URL('/robots.txt', start), { site, timeoutMs: 8000, maxBytes: 512 * 1024 });
    if (robots.status === 200 && robots.body) robotsAllowed = parseRobots(robots.body);
  } catch (err) {
    if (err.code === 'EBLOCKED') throw new Error(err.message);
    // No robots.txt, or it couldn't be read: crawl normally.
  }
  if (!robotsAllowed(start.pathname + start.search)) {
    throw new Error('That website\'s robots.txt asks automated readers not to read this page, so it wasn\'t added');
  }

  const queue = [normalizePageUrl(start)];
  const seen = new Set([queue[0].toString()]);
  const pages = [];
  const skipped = [];
  let robotsBlocked = 0;

  async function visit(url) {
    try {
      const res = await safeGet(url, { site });
      if (res.skipped) return skipped.push({ url: url.toString(), reason: res.skipped });
      if (res.status !== 200) return skipped.push({ url: url.toString(), reason: `HTTP ${res.status}` });
      if (!/text\/html|application\/xhtml|text\/plain/.test(res.type || 'text/html')) return skipped.push({ url: url.toString(), reason: 'not a web page' });
      const { title, text, links } = res.type.includes('text/plain') ? { title: '', text: stripHiddenChars(res.body), links: [] } : htmlToText(res.body, res.url);
      pages.push({ url: res.url.toString(), title, text });
      for (const link of links) {
        if (link.protocol !== 'https:' || siteKey(link.hostname) !== site || SKIP_EXT.test(link.pathname)) continue;
        const n = normalizePageUrl(link);
        const key = n.toString();
        if (seen.has(key)) continue;
        seen.add(key);
        if (!robotsAllowed(n.pathname + n.search)) {
          robotsBlocked++;
          continue;
        }
        queue.push(n);
      }
    } catch (err) {
      skipped.push({ url: url.toString(), reason: err.code === 'EBLOCKED' ? 'blocked address' : String(err.message).slice(0, 120) });
    }
  }

  while (queue.length && pages.length < pagesLimit && Date.now() < deadline) {
    const batch = queue.splice(0, Math.min(LIMITS.concurrency, pagesLimit - pages.length));
    await Promise.all(batch.map(visit));
  }
  if (pages.length === 0) {
    const why = skipped[0] ? `${skipped[0].reason}` : 'no readable pages';
    throw new Error(`Couldn't read that website (${why})`);
  }

  // Menus, headers and footers repeat on every page: keep them once.
  const lineCount = new Map();
  for (const p of pages) for (const l of new Set(p.text.split('\n'))) lineCount.set(l, (lineCount.get(l) || 0) + 1);
  const repeatCutoff = pages.length >= 4 ? Math.ceil(pages.length * 0.5) : Infinity;
  const keptOnce = new Set();

  const flagged = [];
  const sections = [];
  let total = 0;
  let truncated = false;
  for (const p of pages) {
    const lines = [];
    for (const l of p.text.split('\n')) {
      if (lineCount.get(l) >= repeatCutoff) {
        if (keptOnce.has(l)) continue;
        keptOnce.add(l);
      }
      const check = detectInjection(l);
      if (check.flagged) {
        flagged.push({ url: p.url, line: l.slice(0, 300), signals: check.signals });
        continue;
      }
      lines.push(l);
    }
    const body = lines.join('\n').trim();
    if (!body) continue;
    const section = `### ${p.title || p.url}\nPage: ${p.url}\n${body}`;
    if (total + section.length > LIMITS.maxChars) {
      truncated = true;
      break;
    }
    sections.push(section);
    total += section.length + 2;
    p.chars = body.length;
  }

  const home = pages[0];
  return {
    url: start.toString(),
    site,
    title: home.title || site,
    body: sections.join('\n\n'),
    pages: pages.filter(p => p.chars).map(p => ({ url: p.url, title: p.title, chars: p.chars })),
    skipped,
    flagged,
    truncated,
    robotsBlocked,
  };
}

module.exports = { scrapeWebsite, validateStartUrl, isBlockedAddress, parseRobots, htmlToText, LIMITS };
