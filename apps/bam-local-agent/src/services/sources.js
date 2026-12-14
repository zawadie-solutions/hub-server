// Checking the web pages the AI cites, shared by the local research and the group finder.
import { publicFetch } from './publicWeb.js';

/** "https://site/page?utm_source=openai" -> "https://site/page"; anything that isn't an http(s) URL -> null. */
export function cleanUrl(u) {
  try {
    const url = new URL(String(u).trim());
    if (!/^https?:$/.test(url.protocol)) return null;
    for (const k of [...url.searchParams.keys()]) if (/^utm_/i.test(k)) url.searchParams.delete(k);
    return url.toString().replace(/\?$/, '');
  } catch { return null; }
}

/**
 * False when a URL clearly doesn't exist (404/410, or the site can't be reached at all), which is how a made-up link
 * shows up, or isn't a public address. Sites that block bots (401/403/405/429) or answer slowly count as real.
 */
export async function urlExists(url, timeoutMs = 8000) {
  for (const method of ['HEAD', 'GET']) {
    try {
      const res = await publicFetch(url, { method, timeoutMs, maxBytes: 0 });
      if (res.status === 405 && method === 'HEAD') continue;
      return ![404, 410].includes(res.status);
    } catch (err) {
      if (err.code === 'EBLOCKED') return false;
      if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
      if (method === 'GET') return false;
    }
  }
  return false;
}

/**
 * Keeps each entry's sources that web search actually cited, or that exist when checked. In web mode an entry left with
 * no source is dropped: every AI fact in the admin must point to a page someone can open.
 */
export async function verifySources(entries, cited, { web, check = urlExists, min = 3 } = {}) {
  const citedSet = new Set(cited.map(cleanUrl).filter(Boolean));
  const unique = [...new Set(entries.flatMap((c) => c.sources))].filter((u) => !citedSet.has(u));
  const ok = new Map(await Promise.all(unique.map(async (u) => [u, await check(u)])));
  const out = entries.map((c) => ({ ...c, sources: c.sources.filter((u) => citedSet.has(u) || ok.get(u)) }));
  const kept = web ? out.filter((c) => c.sources.length) : out;
  const dropped = { entries: out.length - kept.length, links: unique.filter((u) => !ok.get(u)).length };
  if (web && kept.length < min) throw new Error('The web research found too few entries it could back with a source. Try again in a moment.');
  return { chunks: kept, dropped };
}

/** Text of a Responses API reply plus the pages web search cited in it. */
export function textAndSources(response) {
  const text = response.output_text
    ?? (response.output || []).flatMap((o) => o.content || []).filter((c) => c.type === 'output_text').map((c) => c.text).join('');
  const urls = [];
  for (const item of response.output || []) {
    for (const c of item.content || []) {
      for (const a of c.annotations || []) if (a.type === 'url_citation' && a.url && !urls.includes(a.url)) urls.push(a.url);
    }
  }
  return { text, sources: urls };
}

/** The visible text of a public web page, '' when it cannot be read, or null when the site refuses the app. */
export async function pageText(url, timeoutMs = 10_000, tries = 2) {
  const again = () => new Promise((r) => setTimeout(r, 1500)).then(() => pageText(url, timeoutMs, tries - 1));
  try {
    const res = await publicFetch(url, { timeoutMs });
    if (tries > 1 && (res.status === 429 || res.status >= 500)) return again();
    if ([401, 403, 429].includes(res.status)) return null;
    if (res.status < 200 || res.status >= 300 || !/text|html/i.test(res.type)) return '';
    return res.body.slice(0, 1_500_000)
      .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' ').replace(/&#0?39;|&rsquo;/g, "'").replace(/&amp;/g, '&').replace(/&[a-z#0-9]+;/gi, ' ');
  } catch (err) { return tries > 1 && err.code !== 'EBLOCKED' ? again() : ''; }
}
