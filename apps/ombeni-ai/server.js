const express = require('express');
const session = require('express-session');
const path = require('path');
const env = require('./config/env');
const store = require('./data/store');
const { verifyHubUser, nameFromEmail } = require('./services/hubTrust');

const app = express();
const PORT = env.PORT;

// Slack buttons and thread replies (see services/slackHooks.js). Inside the hub
// they arrive at /hooks/ombeni-ai/<name>, outside its login; standalone, at
// /hooks/<name>. Raw body, before the JSON parser, for Slack's signature check.
const slackHooks = require('./services/slackHooks');
app.publicHooks = { 'slack-events': slackHooks.events, 'slack-interactions': slackHooks.interactions };
if (!env.IN_HUB) {
  app.post('/hooks/:hook', express.raw({ type: '*/*', limit: '1mb' }), (req, res, next) => {
    const hook = Object.prototype.hasOwnProperty.call(app.publicHooks, req.params.hook) ? app.publicHooks[req.params.hook] : null;
    if (!hook) return res.status(404).send('Not found');
    Promise.resolve(hook(req, res)).catch(next);
  });
}

// Chief-of-Staff, a separate admin-only agent (agents/chief-of-staff). It takes
// its identity only from the hub and checks its own permissions. Off unless OMBENI_CHIEF_OF_STAFF=on.
const { chiefOfStaffRouter } = require('./agents/chief-of-staff');

app.use(express.json());

// This app's per-user state (who's signed in here; Google tokens only when there's no token key) lives on
// req.appSession. Inside the hub, req.session is the HUB's own session (express-session would
// simply reuse it), so the state is kept in its own corner of it and can never overwrite the
// hub's identity. Standalone it's this app's own session, as before.
if (env.IN_HUB) {
  app.use((req, res, next) => {
    req.session.ombeni = req.session.ombeni || {};
    req.appSession = req.session.ombeni;
    req.destroyAppSession = (done) => {
      delete req.session.ombeni;
      done();
    };
    next();
  });
} else {
  app.use(session({
    // Named explicitly (not the express-session default "connect.sid") so it
    // can't collide with the hub's own session cookie once this app is
    // reverse-proxied under the hub's origin.
    name: 'ombeni_ai.sid',
    secret: env.SESSION_SECRET,
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', maxAge: 1000 * 60 * 60 * 24 * 7 }
  }));
  app.use((req, res, next) => {
    req.appSession = req.session;
    req.destroyAppSession = (done) => req.session.destroy(done);
    next();
  });
}

// Trusts the Zawadie Hub's already-completed login (see services/hubTrust.js)
// so this app never needs its own login gate for identity. Runs on every
// request, not just page loads, so a session started before the user had
// hub access still picks up admin/role changes made at the hub.
app.use((req, res, next) => {
  const hubUser = verifyHubUser(req);
  if (hubUser && (!req.appSession.user || req.appSession.user.email !== hubUser.email)) {
    req.appSession.user = { email: hubUser.email, name: nameFromEmail(hubUser.email), picture: null };
  }
  next();
});

app.use('/chief-of-staff', chiefOfStaffRouter());
app.use(express.static(path.join(__dirname, 'public')));

app.use('/auth', require('./routes/auth'));
app.use('/api', require('./routes/api'));

// Every refresh also writes success statements for new meetings and sends
// them to the people they're for.
store.onMeetingsRefreshed(meetings => require('./services/statementService').processNewMeetings(meetings));

// Morning messages and notes before meetings, for everyone who connected Google.
require('./services/coworker').start();

store.refreshMeetings()
  .then(() => console.log(store.isUsingNotetaker() ? '✅ Loaded real meetings from Monday Notetaker' : 'ℹ️ Monday not configured — using demo meeting data'))
  .catch(err => console.error('⚠️ Failed to load Notetaker meetings, falling back to demo data:', err.message))
  .finally(() => {
    // Only self-listen when run standalone (`node server.js`, e.g. local dev).
    // When required by the hub (see hub.js) it mounts this
    // same app into its own single Hostinger-managed server instead.
    if (require.main === module) {
      app.listen(PORT, () => {
        console.log(`🚀 Ombeni AI running locally at http://localhost:${PORT}`);
      });
    }
  });

// Without this, the in-memory meeting list only updates on server restart or
// a manual "Refresh from Notetaker" click — so a meeting that just finished
// recording wouldn't show up (or match against today's calendar events) until
// someone happened to click refresh. Keep it modest: Notetaker recordings
// don't appear instantly anyway, and this only needs to run a few times an hour.
setInterval(() => {
  store.refreshMeetings().catch(err => console.error('⚠️ Background meeting refresh failed:', err.message));
}, 5 * 60 * 1000);

module.exports = app;