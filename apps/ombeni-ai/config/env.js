// Inside the Zawadie hub (see hub.js) settings come from the hub's shared environment. An
// OMBENI_-prefixed name (OMBENI_OPENAI_API_KEY, ...) wins when it's set, so this app can have its
// own key; otherwise it uses the shared name (OPENAI_API_KEY, ...), so the same key doesn't have
// to be added twice. PORT and SESSION_SECRET are never shared: they mean something else to the hub.
// Standalone (`node server.js`) it reads this project's own .env, unprefixed.
const IN_HUB = process.env.OMBENI_IN_HUB === '1';
const PREFIX = IN_HUB ? 'OMBENI_' : '';

// override: true makes this project's .env win over any same-named variable
// already sitting in the OS environment (e.g. a stale OPENAI_API_KEY set at
// the Windows user/system level) — otherwise dotenv silently keeps the OS
// value and .env changes appear to do nothing. (The hub loads its own .env.)
if (!IN_HUB) require('dotenv').config({ override: true });

// Trimmed: a value pasted into hPanel easily picks up a space or line break,
// which silently breaks a secret (e.g. every Slack signature check fails).
const readOwn = (name) => (process.env[PREFIX + name] || '').trim();
const read = (name) => readOwn(name) || (process.env[name] || '').trim();
const MONDAY_KEY_RE = /^MONDAY_API_KEY(_\d+)?$/;
const mondayIndex = (k) => (k === 'MONDAY_API_KEY' ? 0 : Number(k.slice('MONDAY_API_KEY_'.length)));
const unprefixedNames = new Set(Object.keys(process.env).map(k => (k.startsWith(PREFIX) ? k.slice(PREFIX.length) : k)));

const env = {
  IN_HUB,
  PORT: readOwn('PORT') || 3000,
  OPENAI_API_KEY: read('OPENAI_API_KEY'),
  MONDAY_API_KEY: read('MONDAY_API_KEY'),
  // Recorded meetings can live under more than one Monday.com/Notetaker
  // account (e.g. a teammate's own Notetaker bot that isn't shared into the
  // primary account) — MONDAY_API_KEY_2, _3, etc. let the Notetaker fetch
  // pull from all of them and merge the results, so a recording that's
  // "missing" from one account's view still shows up. Task creation
  // (mondayService) intentionally keeps using MONDAY_API_KEY only.
  MONDAY_API_KEYS: [...unprefixedNames]
    .filter(k => MONDAY_KEY_RE.test(k))
    .sort((a, b) => mondayIndex(a) - mondayIndex(b))
    .map(k => read(k))
    .filter(Boolean),
  SLACK_BOT_TOKEN: read('SLACK_BOT_TOKEN'),
  SLACK_CHANNEL: read('SLACK_CHANNEL'),
  // From the Slack app's "Basic Information" page. Proves a button press or
  // thread reply really came from Slack.
  SLACK_SIGNING_SECRET: read('SLACK_SIGNING_SECRET'),
  GOOGLE_CLIENT_ID: read('GOOGLE_CLIENT_ID'),
  GOOGLE_CLIENT_SECRET: read('GOOGLE_CLIENT_SECRET'),
  GOOGLE_REDIRECT_URI: read('GOOGLE_REDIRECT_URI'),
  // The login screen tells users sign-in is restricted to @zawadie.com — this
  // is what actually enforces that; without it, exchangeCodeForUser accepted
  // any Google account with a verified email, from any domain.
  GOOGLE_ALLOWED_DOMAIN: read('GOOGLE_ALLOWED_DOMAIN') || 'zawadie.com',
  SESSION_SECRET: readOwn('SESSION_SECRET') || 'ombeni-dev-secret-change-me',
  // Standalone only: shared with the Zawadie Hub (hub-server/data/sso-secret.txt)
  // so this app can trust a sign-in that already happened there. Inside the hub
  // the signed-in user is handed over directly (req.hubUser) instead.
  SSO_SHARED_SECRET: process.env.ZAWADIE_SSO_SECRET || '',
  // Attendees on these domains (or full addresses, for people on a personal
  // email) are Zawadie people; anyone else makes a meeting
  // a client meeting. Comma-separated.
  COMPANY_DOMAINS: (read('COMPANY_DOMAINS') || 'zawadie.com')
    .split(',').map(d => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean),
  // Where links in Slack messages point (Ombeni's address on the hub).
  APP_URL: readOwn('APP_URL') || 'https://ai.zawadie.com/ombeni-ai/',
  // Success statements are written for meetings on or after this date
  // (YYYY-MM-DD). Unset: from the day the feature first ran.
  STATEMENTS_FROM: readOwn('STATEMENTS_FROM'),
  // "off" writes success statements without DMing anyone (for local testing).
  SEND_SLACK_DMS: readOwn('SEND_SLACK_DMS') !== 'off',
  // Encrypts each person's stored Google access. Falls back to the hub's
  // SESSION_SECRET; if that one changes, people just connect Google again.
  TOKEN_KEY: readOwn('TOKEN_KEY') || process.env.SESSION_SECRET || '',
  // "off" stops morning messages and meeting prep notes (e.g. for local testing).
  COWORKER: readOwn('COWORKER') !== 'off',
  // The Ombeni AI app in Monday's Developer Center ("Connect Monday"): each
  // person's own Monday account, for their boards and tasks.
  MONDAY_CLIENT_ID: read('MONDAY_CLIENT_ID'),
  MONDAY_CLIENT_SECRET: read('MONDAY_CLIENT_SECRET'),
  MONDAY_REDIRECT_URI: readOwn('MONDAY_REDIRECT_URI')
};
// Must match the Redirect URL set on the Monday app exactly.
env.MONDAY_REDIRECT_URI = env.MONDAY_REDIRECT_URI || `${env.APP_URL.endsWith('/') ? env.APP_URL : `${env.APP_URL}/`}auth/monday/callback`;

// The Chief-of-Staff agent (agents/chief-of-staff): off unless switched on.
env.chiefOfStaff = {
  enabled: readOwn('CHIEF_OF_STAFF').toLowerCase() === 'on',
  owners: readOwn('CHIEF_OF_STAFF_OWNERS').split(',').map(e => e.trim().toLowerCase()).filter(Boolean),
  requireAdmin: readOwn('CHIEF_OF_STAFF_REQUIRE_ADMIN').toLowerCase() !== 'false',
  timeZone: readOwn('CHIEF_OF_STAFF_TIMEZONE') || 'UTC',
  staleAfterDays: Number(readOwn('CHIEF_OF_STAFF_STALE_DAYS')) || 7,
  model: readOwn('CHIEF_OF_STAFF_MODEL') || 'gpt-4o'
};
env.isOpenAIConfigured = Boolean(env.OPENAI_API_KEY);
env.isSlackConfigured = Boolean(env.SLACK_BOT_TOKEN && env.SLACK_CHANNEL);
env.isSlackDmConfigured = Boolean(env.SLACK_BOT_TOKEN);
// Buttons and thread replies in Slack need Slack to reach the hub, signed with this.
env.isSlackInteractive = Boolean(env.SLACK_BOT_TOKEN && env.SLACK_SIGNING_SECRET);
env.isNotetakerConfigured = env.MONDAY_API_KEYS.length > 0;
env.isGoogleConfigured = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);

module.exports = env;
