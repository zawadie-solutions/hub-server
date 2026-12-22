// Google tokens stay out of the sign-in session (the hub stores it unencrypted)
// and are read from the person's encrypted record on each request.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ombeni-tokens-'));
process.env.OMBENI_WORK_STORE_FILE = path.join(dir, 'work.json');
process.env.OMBENI_PEOPLE_FILE = path.join(dir, 'people.json');
process.env.TOKEN_KEY = 'test-token-key';
process.env.GOOGLE_CLIENT_ID = 'google-client';
process.env.GOOGLE_CLIENT_SECRET = 'google-secret';
process.env.ZAWADIE_SSO_SECRET = 'x'; // an identity source, so the API isn't in open mode

const express = require('express');
const env = require('../config/env');
const store = require('../data/store');
const people = require('../data/people');
const authService = require('../services/authService');
const calendarService = require('../services/calendarService');

store.getMeetings = () => [];
store.ensureFreshMeetings = async () => [];

const used = []; // the tokens each calendar read was given
calendarService.listEventsForRange = async (tokens) => { used.push(tokens); return []; };

const COMPOSE = 'openid https://www.googleapis.com/auth/gmail.compose';
let fromGoogle;
authService.exchangeCodeForUser = async () => ({ user: { email: fromGoogle.email, name: 'Kit' }, googleTokens: fromGoogle.tokens });

// Sessions are kept as JSON between requests, the way the hub's MySQL store does.
const sessions = new Map();
const read = (email) => JSON.parse(sessions.get(email) || JSON.stringify({ user: { email, name: 'Kit' } }));
const seed = (email, googleTokens) => sessions.set(email, JSON.stringify({ user: { email, name: 'Kit' }, googleTokens }));
const legacy = (refresh = 'old-refresh') => ({ access_token: 'old-access', refresh_token: refresh, expiry_date: 1, scope: COMPOSE });

let server, base;

test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const email = req.headers['x-test-user'];
    req.appSession = read(email);
    const end = res.end;
    res.end = function (...args) {
      sessions.set(email, JSON.stringify(req.appSession));
      return end.apply(this, args);
    };
    next();
  });
  app.use('/auth', require('../routes/auth'));
  app.use('/api/me', require('../routes/me'));
  app.use('/api', require('../routes/api'));
  await new Promise(resolve => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => server && server.close());

const call = (user, url, method = 'GET') => fetch(`${base}${url}`, { method, redirect: 'manual', headers: { 'x-test-user': user } });
const json = async (user, url, method) => (await call(user, url, method)).json();
const noTokens = (email) => assert.doesNotMatch(sessions.get(email), /googleTokens|refresh|access_token/);

test('connecting Google writes nothing about the tokens to the session', async () => {
  const email = 'connect@zawadie.com';
  fromGoogle = { email, tokens: legacy('new-refresh') };
  assert.equal((await call(email, '/auth/google/callback?code=c')).status, 302);
  noTokens(email);
  assert.equal(people.googleTokens(await people.get(email)).refresh_token, 'new-refresh');
  assert.doesNotMatch(fs.readFileSync(process.env.OMBENI_PEOPLE_FILE, 'utf-8'), /new-refresh/);

  assert.equal((await json(email, '/auth/me')).data.calendarConnected, true);
  used.length = 0;
  assert.equal((await json(email, '/api/meetings/upcoming')).data.calendarAvailable, true);
  assert.equal(used[0].refresh_token, 'new-refresh');
  assert.match(used[0].scope, /gmail\.compose/);
  noTokens(email);
});

test('an older session\'s tokens are moved to the encrypted record, so nobody reconnects', async () => {
  for (const [email, url] of [['me@zawadie.com', '/auth/me'], ['upcoming@zawadie.com', '/api/meetings/upcoming']]) {
    seed(email, legacy());
    const { data } = await json(email, url);
    assert.equal(data.calendarConnected ?? data.calendarAvailable, true);
    noTokens(email);
    const stored = people.googleTokens(await people.get(email));
    assert.equal(stored.refresh_token, 'old-refresh');
    assert.match(stored.scope, /gmail\.compose/);
  }
});

test('an older session never replaces a newer stored connection', async () => {
  const email = 'newer@zawadie.com';
  await people.saveGoogle(email, { refresh_token: 'stored', scope: 'openid' });
  seed(email, legacy());
  await json(email, '/auth/me');
  noTokens(email);
  assert.equal(people.googleTokens(await people.get(email)).refresh_token, 'stored');
});

test('an older session does not bring back a disconnected or broken connection', async () => {
  const gone = 'gone@zawadie.com';
  await people.forgetGoogle(gone);
  const broken = 'broken@zawadie.com';
  await people.saveGoogle(broken, { refresh_token: 'revoked', scope: 'openid' });
  await people.markGoogleBroken(broken);
  for (const email of [gone, broken]) {
    seed(email, legacy());
    assert.equal((await json(email, '/auth/me')).data.calendarConnected, false);
    noTokens(email);
    assert.equal(people.googleTokens(await people.get(email)), null);
  }
});

test('after the token key changes, a signed-in session restores the connection', async () => {
  const email = 'rekeyed@zawadie.com';
  env.TOKEN_KEY = 'previous-key';
  await people.saveGoogle(email, { refresh_token: 'old-refresh', scope: 'openid' });
  env.TOKEN_KEY = 'test-token-key';
  seed(email, legacy());
  assert.equal((await json(email, '/auth/me')).data.calendarConnected, true);
  noTokens(email);
});

test('if saving fails, the session keeps its tokens for the next try', async (t) => {
  const email = 'dbdown@zawadie.com';
  seed(email, legacy());
  t.mock.method(people, 'saveGoogle', async () => { throw new Error('database down'); });
  assert.equal((await call(email, '/auth/me')).status, 500);
  assert.match(sessions.get(email), /old-refresh/);
});

test('disconnecting removes an older session\'s tokens too', async (t) => {
  const email = 'bye@zawadie.com';
  seed(email, legacy());
  const realFetch = global.fetch;
  t.mock.method(global, 'fetch', async (url, init) => (String(url).startsWith(base) ? realFetch(url, init) : new Response('')));
  await call(email, '/api/me/google', 'DELETE');
  noTokens(email);
  assert.equal((await json(email, '/auth/me')).data.calendarConnected, false);
});

test('without a token key, the session is used as before', async (t) => {
  env.TOKEN_KEY = '';
  t.after(() => { env.TOKEN_KEY = 'test-token-key'; });
  t.mock.method(console, 'warn', () => {});
  const email = 'nokey@zawadie.com';
  fromGoogle = { email, tokens: legacy('session-only') };
  await call(email, '/auth/google/callback?code=c');
  assert.equal(read(email).googleTokens.refresh_token, 'session-only');
  assert.equal((await json(email, '/auth/me')).data.calendarConnected, true);
  used.length = 0;
  await json(email, '/api/meetings/upcoming');
  assert.equal(used[0].refresh_token, 'session-only');
  assert.equal(await people.get(email), null);
});
