// Fetching pages the AI cites. Those addresses come from web search, so they are untrusted: a request must never reach
// this server, the local network or cloud metadata, whether the address says so, a name resolves there or a public page
// redirects there (Zawadie AI Governance Framework, sections 8.1 and 9).
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import zlib from 'node:zlib';
// The hub's rules for which addresses are not on the public internet, shared with Ombeni AI's website reader.
import websiteRules from '../../../ombeni-ai/services/websiteScraper.js';

const { isBlockedAddress } = websiteRules;
const USER_AGENT = 'Mozilla/5.0 (BAM Local Agent source check)';
const MAX_REDIRECTS = 5;

const blocked = (what) => Object.assign(new Error(`${what} isn't a public web address`), { code: 'EBLOCKED' });

/** The address as a URL, or an error: only http(s) on the standard port, a public name or IP, no user:password. */
export function publicUrl(input, base) {
  const url = new URL(input, base);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const ok = /^https?:$/.test(url.protocol) && !url.username && !url.password && !url.port
    && (net.isIP(host) ? !isBlockedAddress(host) : host.includes('.') && !/\.(local|localhost|internal|lan|home|corp)\.?$/i.test(host));
  if (!ok) throw blocked(url.host || String(input));
  return url;
}

/** Used as the socket's own name lookup, so the address that is checked is the one connected to. */
export function publicLookup(hostname, options, callback, resolve = dns.lookup) {
  resolve(hostname, { all: true, verbatim: true }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || addresses.some((a) => isBlockedAddress(a.address))) return callback(blocked(hostname));
    if (options?.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

/** One request, no redirects followed. The body is cut off at maxBytes. */
function requestOnce(url, { method, signal, maxBytes }) {
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http).request(url, {
      method, signal, lookup: publicLookup,
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,text/plain;q=0.9,*/*;q=0.8', 'accept-encoding': 'gzip, deflate, br' }
    }, (res) => {
      const head = { status: res.statusCode || 0, location: res.headers.location, type: String(res.headers['content-type'] || '') };
      const done = (chunks) => { resolve({ ...head, body: Buffer.concat(chunks).toString('utf8') }); req.destroy(); };
      if (method === 'HEAD' || maxBytes === 0 || (head.status >= 300 && head.status < 400)) return done([]);
      const unzip = { gzip: zlib.createGunzip, deflate: zlib.createInflate, br: zlib.createBrotliDecompress }[res.headers['content-encoding']];
      const stream = unzip ? res.pipe(unzip()) : res;
      const chunks = [];
      let size = 0;
      stream.on('data', (c) => {
        chunks.push(c);
        size += c.length;
        if (size >= maxBytes) done(chunks);
      });
      stream.on('end', () => done(chunks));
      stream.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

/** GET or HEAD with redirects followed by hand, every address checked. `request` is replaceable for tests. */
export async function publicFetch(input, { method = 'GET', timeoutMs = 10_000, maxBytes = 3_000_000, request = requestOnce } = {}) {
  const signal = AbortSignal.timeout(timeoutMs);
  let url = publicUrl(input);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await request(url, { method, signal, maxBytes });
    if (!(res.status >= 300 && res.status < 400 && res.location)) return res;
    url = publicUrl(res.location, url);
  }
  throw new Error('Too many redirects');
}
