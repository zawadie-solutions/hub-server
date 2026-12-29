// Zawadie Solutions Hub — login-gated router for ai.zawadie.com (local dev).
//
// Serves the hub + login + admin pages (server-rendered, see views/), and
// reverse-proxies each solution's path to the real app already running on
// its own localhost port. Each backend's own frontend code was made
// relative-path / base-path aware (see ombeni-ai/public/app.js,
// Prompt-Engineering/vite.config.ts and Face-match-system's static page) so
// it works both standalone on its own port and here, behind a path prefix.
// One .env for the whole app: the hub's own settings plus the built-in
// solutions' (e.g. Google Review Monitor's DATABASE_URL, ASANA_TOKEN).
//
// Locally this file always runs via `tsx` (see package.json "start"), which
// transparently transpiles TS and resolves extensionless relative imports
// (e.g. "./db/db" -> "./db/db.ts") the way bundlers do. Hostinger's Node.js
// hosting instead runs this file directly with plain `node`, which has none
// of that: Node's native ESM resolver requires an explicit file extension on
// every relative import. Registering tsx's runtime hooks here reproduces the
// same behavior under plain `node`, so built-in solutions like
// google-review-monitor and company-research (whose hub.ts files import
// sibling modules without extensions) start the same way in both places.
require('tsx/cjs/api').register();
require('tsx/esm/api').register();

require('dotenv').config();

const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const session = require('express-session');
const { createProxyMiddleware, fixRequestBody } = require('http-proxy-middleware');

const SOLUTIONS = require('./solutions');
const catalog = require('./store/catalog');
const users = require('./store/users');
const sessions = require('./store/sessions');
const { getSessionSecret } = require('./store/secret');
const { getSsoSecret } = require('./store/ssoSecret');
const { requireLogin, requireAdmin, requireSolutionAccess } = require('./middleware/auth');
// Who manages the BAM Design Checker's guideline is chosen on this hub's admin page.
const bamManager = require('./apps/bam-design-checker/src/hubAdmin');
const BAM_CHECKER = 'bam-design-checker';
const ai = require('./lib/ai');
const governance = require('./lib/ai/governanceStore');
const aiRegistry = require('./lib/ai/registry');
const multer = require('multer');

const SSO_SECRET = getSsoSecret();

// Signs the signed-in user's identity so a proxied solution can trust it
// instead of showing its own login screen. Verified by each solution with
// the same ZAWADIE_SSO_SECRET value (see store/ssoSecret.js).
function signHubIdentity(user) {
  const ts = Date.now().toString();
  const sig = crypto.createHmac('sha256', SSO_SECRET).update(`${user.email}|${user.role}|${ts}`).digest('hex');
  return { 'X-Zawadie-User-Email': user.email, 'X-Zawadie-User-Role': user.role, 'X-Zawadie-User-Ts': ts, 'X-Zawadie-User-Sig': sig };
}

const ZAWADIE_EMAIL_RE = /^[^\s@]+@zawadie\.com$/i;

// Express 4 doesn't catch a rejected promise from an async handler, so a
// database error would otherwise leave the request hanging.
const wrap = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);

const app = express();
// Without this, Express treats "/ombeni-ai" and "/ombeni-ai/" as the same
// route, so the redirect-to-trailing-slash handler below would also catch
// (and re-redirect) the already-correct trailing-slash URL.
app.set('strict routing', true);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// ---------------- public hooks ----------------
// A built-in solution can take calls from an outside service (e.g. Slack
// button clicks and thread replies) at POST /hooks/<solution>/<hook>, without
// the hub login: the outside service has no hub session. Each hook checks the
// caller's own signature, so it gets the body exactly as sent (raw), which is
// why this sits before every body parser and the session. A solution offers
// hooks by putting them on its handler as `publicHooks` (see mountBuiltInSolutions).
const publicHooks = {};
app.post('/hooks/:solution/:hook', express.raw({ type: '*/*', limit: '1mb' }), (req, res, next) => {
  const hooks = Object.prototype.hasOwnProperty.call(publicHooks, req.params.solution) ? publicHooks[req.params.solution] : null;
  const hook = hooks && Object.prototype.hasOwnProperty.call(hooks, req.params.hook) ? hooks[req.params.hook] : null;
  if (typeof hook !== 'function') return res.status(404).send('Not found');
  // Kill switch: a suspended solution takes no calls from outside services either.
  if (ai.controls.isSuspended(req.params.solution)) {
    ai.audit.record({ solution: req.params.solution, event: 'public-hook', decision: 'denied', detail: { hook: req.params.hook, reason: 'suspended' } });
    return res.status(503).send('Suspended');
  }
  ai.context.run({ solution: req.params.solution, user: null }, () => Promise.resolve(hook(req, res)).catch(next));
});

app.use(express.urlencoded({ extended: false }));
app.use(express.static(path.join(__dirname, 'public')));
app.use(
  session({
    // Named explicitly (not the express-session default "connect.sid") so
    // this cookie can't collide with a proxied solution's own session
    // cookie — both are set under the same origin once proxied.
    name: 'zawadie_hub.sid',
    store: new sessions.MysqlSessionStore(),
    secret: getSessionSecret(),
    resave: false,
    saveUninitialized: false,
    cookie: { httpOnly: true, sameSite: 'lax', maxAge: 1000 * 60 * 60 * 24 * 7 },
  })
);

// The session keeps a copy of the user's role and solutions from sign-in.
// Re-read them on every request so access an admin grants (or removes) in
// the admin panel shows up on the employee's hub straight away, instead of
// only after they sign out and back in. A removed account is signed out.
app.use(wrap(async (req, res, next) => {
  const sessionUser = req.session.user;
  if (!sessionUser) return next();
  const record = await users.findByEmail(sessionUser.email);
  if (!record) {
    delete req.session.user;
    return next();
  }
  req.session.user = { email: record.email, role: record.role, solutions: record.solutions || [] };
  next();
}));

function nameFromEmail(email) {
  return email
    .split('@')[0]
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function solutionsFor(sessionUser) {
  if (!sessionUser) return [];
  if (sessionUser.role === 'admin') return catalog.all();
  return catalog.all().filter((s) => (sessionUser.solutions || []).includes(s.id));
}

function safeNext(value) {
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : '/';
}

function toIdList(raw) {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list.filter((id) => catalog.get(id));
}

function inviteUrl(req, token) {
  return `${req.protocol}://${req.get('host')}/invite/${token}`;
}

// ---------------- auth ----------------

app.get('/login', (req, res) => {
  if (req.session.user) return res.redirect('/');
  res.render('login', { error: null, emailValue: '', next: req.query.next || '' });
});

app.post('/login', wrap(async (req, res) => {
  const email = (req.body.email || '').trim();
  const password = req.body.password || '';
  const next = req.query.next || '';

  if (!ZAWADIE_EMAIL_RE.test(email)) {
    return res.status(401).render('login', { error: 'Access is limited to @zawadie.com accounts.', emailValue: email, next });
  }

  const record = await users.findByEmail(email);
  if (!record || !users.verifyPassword(password, record.passwordHash)) {
    return res.status(401).render('login', { error: 'Incorrect email or password.', emailValue: email, next });
  }

  req.session.regenerate((err) => {
    if (err) return res.status(500).render('login', { error: 'Something went wrong. Try again.', emailValue: email, next });
    req.session.user = { email: record.email, role: record.role, solutions: record.solutions || [] };
    res.redirect(safeNext(next));
  });
}));

app.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

app.get('/invite/:token', wrap(async (req, res) => {
  const record = await users.findByInviteToken(req.params.token);
  if (!record || record.passwordHash) {
    return res.status(400).render('invite', { error: 'This invite link is invalid or has already been used.', email: null, token: null });
  }
  if (users.isInviteExpired(record)) {
    return res.status(400).render('invite', { error: 'This invite link has expired. Ask your admin to resend it.', email: null, token: null });
  }
  res.render('invite', { error: null, email: record.email, token: record.inviteToken });
}));

app.post('/invite/:token', wrap(async (req, res) => {
  const record = await users.findByInviteToken(req.params.token);
  const fail = (error, email, token) => res.status(400).render('invite', { error, email, token });

  if (!record || record.passwordHash) return fail('This invite link is invalid or has already been used.', null, null);
  if (users.isInviteExpired(record)) return fail('This invite link has expired. Ask your admin to resend it.', null, null);

  const password = req.body.password || '';
  const confirm = req.body.confirm || '';
  if (password.length < 8) return fail('Password must be at least 8 characters.', record.email, record.inviteToken);
  if (password !== confirm) return fail('Passwords do not match.', record.email, record.inviteToken);

  const activated = await users.acceptInvite(record.inviteToken, password);
  if (!activated) return fail('This invite link is invalid or has already been used.', null, null);
  req.session.regenerate((err) => {
    if (err) return fail('Something went wrong. Try again.', record.email, record.inviteToken);
    req.session.user = { email: activated.email, role: activated.role, solutions: activated.solutions || [] };
    res.redirect('/');
  });
}));

// ---------------- hub ----------------

function timeOfDayGreeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

// Kill switch (Zawadie AI Governance Framework, section 14): a solution an
// admin has suspended answers with this page instead of running, for
// everyone, admins included. Its API calls get a JSON error instead.
function blockIfSuspended(sol) {
  return (req, res, next) => {
    if (!ai.controls.isSuspended(sol.id)) return next();
    ai.audit.record({ solution: sol.id, user: req.session.user?.email, event: 'request', decision: 'denied', detail: { reason: 'suspended' } });
    const wantsJson = req.xhr || (req.headers.accept || '').includes('application/json') || req.method !== 'GET';
    if (wantsJson) return res.status(503).json({ success: false, error: `${sol.name} has been suspended by a Zawadie admin.` });
    res.status(503).render('error', {
      user: req.session.user || null,
      code: 503,
      message: `${sol.name} has been suspended by a Zawadie admin. Contact your admin for details.`,
    });
  };
}

// A solution an admin marked Not Available is closed to employees; admins can
// still open it to get it ready. (An app on its own subdomain can still be
// reached there directly: the hub only controls its own pages.)
function blockIfUnavailable(sol) {
  return (req, res, next) => {
    if (catalog.statusOf(sol.id) === 'available' || req.session.user?.role === 'admin') return next();
    const message = `${sol.name} isn't available yet.`;
    const wantsJson = req.xhr || (req.headers.accept || '').includes('application/json') || req.method !== 'GET';
    if (wantsJson) return res.status(503).json({ success: false, error: message });
    res.status(503).render('error', { user: req.session.user || null, code: 503, message });
  };
}

app.get('/', requireLogin, (req, res) => {
  const mySolutions = solutionsFor(req.session.user).map((s) => ({ ...s, suspended: ai.controls.isSuspended(s.id) }));
  res.render('hub', {
    user: req.session.user,
    displayName: nameFromEmail(req.session.user.email),
    greeting: timeOfDayGreeting(),
    solutions: mySolutions,
    categories: [...new Set(mySolutions.map((s) => s.category))],
    availableCount: mySolutions.filter((s) => s.status === 'available' && !s.suspended).length,
    unavailableCount: mySolutions.filter((s) => s.status !== 'available' || s.suspended).length,
  });
});

// ---------------- admin ----------------

// The checker's database being down must not take the admin page with it: the
// manager controls are just left out.
async function currentBamManager() {
  try {
    return await bamManager.getManager();
  } catch (err) {
    console.error('[hub] could not read the BAM guideline manager:', err.message);
    return undefined;
  }
}

async function renderAdmin(req, res, { error = null, notice = null, status = 200 } = {}) {
  res.status(status).render('admin', {
    user: req.session.user,
    employees: await users.all(),
    solutions: catalog.all().map((s) => ({ ...s, suspended: ai.controls.isSuspended(s.id) })),
    error,
    notice,
    inviteUrl: (token) => inviteUrl(req, token),
    inviteExpired: users.isInviteExpired,
    bamManager: await currentBamManager(),
  });
}

const backToAdmin = (res, notice) => res.redirect('/admin?notice=' + encodeURIComponent(notice));

app.get('/admin', requireLogin, requireAdmin, wrap((req, res) =>
  renderAdmin(req, res, { error: req.query.error || null, notice: req.query.notice || null })));

app.post('/admin/users', requireLogin, requireAdmin, wrap(async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  const role = req.body.role === 'admin' ? 'admin' : 'employee';
  const solutionIds = toIdList(req.body.solutions);

  const fail = (error) => renderAdmin(req, res, { error, status: 400 });

  if (!ZAWADIE_EMAIL_RE.test(email)) return fail('Email must end in @zawadie.com.');
  if (await users.findByEmail(email)) return fail(`${email} already has an account.`);

  await users.createInvite({
    email,
    role,
    // Admins bypass the per-solution check entirely (see requireSolutionAccess),
    // but store the full list too so the admin table reads consistently.
    solutions: role === 'admin' ? catalog.all().map((s) => s.id) : solutionIds,
  });
  let notice = `Invite created for ${email}. Copy their link below and send it to them.`;
  if (req.body.bamManager && (role === 'admin' || solutionIds.includes(BAM_CHECKER))) {
    try {
      await bamManager.setManager(email);
    } catch (err) {
      console.error('[hub] could not set the BAM guideline manager:', err.message);
      notice += ' The guideline manager could not be saved; try again from the table.';
    }
  }
  backToAdmin(res, notice);
}));

app.post('/admin/users/:email/bam-manager', requireLogin, requireAdmin, wrap(async (req, res) => {
  const record = await users.findByEmail(decodeURIComponent(req.params.email));
  if (!record) return res.redirect('/admin');
  if (req.body.action === 'remove') {
    await bamManager.clearIfManager(record.email);
    return backToAdmin(res, `${record.email} no longer manages the BAM guideline.`);
  }
  if (record.role !== 'admin' && !(record.solutions || []).includes(BAM_CHECKER)) {
    return backToAdmin(res, 'Give them access to BAM Design Checker first.');
  }
  await bamManager.setManager(record.email);
  backToAdmin(res, `${record.email} now manages the BAM guideline.`);
}));

app.post('/admin/users/:email/access', requireLogin, requireAdmin, wrap(async (req, res) => {
  const email = decodeURIComponent(req.params.email);
  const existing = await users.findByEmail(email);
  if (!existing) return res.redirect('/admin');
  if (existing.role === 'admin') return res.redirect('/admin'); // admins always have full access

  const granted = toIdList(req.body.solutions);
  await users.updateSolutions(existing.email, granted);
  // Losing access also ends the manager role, so granting it again later doesn't bring the role back.
  if (!granted.includes(BAM_CHECKER)) await bamManager.clearIfManager(existing.email).catch((err) => console.error('[hub] BAM manager:', err.message));
  res.redirect('/admin?notice=' + encodeURIComponent(`${existing.email}'s access was updated.`));
}));

app.post('/admin/users/:email/resend-invite', requireLogin, requireAdmin, wrap(async (req, res) => {
  const email = decodeURIComponent(req.params.email);
  const resent = await users.resendInvite(email);
  if (!resent) return res.redirect('/admin');
  res.redirect('/admin?notice=' + encodeURIComponent(`A fresh invite link was generated for ${email}.`));
}));

app.post('/admin/users/:email/delete', requireLogin, requireAdmin, wrap(async (req, res) => {
  const email = decodeURIComponent(req.params.email);
  if (email.toLowerCase() === req.session.user.email.toLowerCase()) {
    return res.redirect('/admin?notice=' + encodeURIComponent('You cannot remove your own account.'));
  }
  await users.remove(email);
  await bamManager.clearIfManager(email).catch((err) => console.error('[hub] BAM manager:', err.message));
  res.redirect('/admin?notice=' + encodeURIComponent(`${email} was removed.`));
}));

// ---------------- solutions (admins only) ----------------

const adminRedirect = (res, kind, text) => res.redirect(`/admin?${kind}=${encodeURIComponent(text)}`);

app.post('/admin/solutions', requireLogin, requireAdmin, wrap(async (req, res) => {
  const added = await catalog.addLink(req.body);
  if (added.error) return renderAdmin(req, res, { error: added.error, status: 400 });
  const giveAll = req.body.giveAll === 'yes';
  if (giveAll) {
    for (const emp of await users.all()) {
      if (emp.role !== 'admin') await users.updateSolutions(emp.email, [...new Set([...(emp.solutions || []), added.id])]);
    }
  }
  adminRedirect(res, 'notice', `${added.name} now has a card.${giveAll ? ' Everyone on the team can see it.' : ' Tick it under each person who should see it.'}`);
}));

app.post('/admin/solutions/:id/status', requireLogin, requireAdmin, wrap(async (req, res) => {
  const { status } = req.body;
  if (!(await catalog.setStatus(req.params.id, status))) return adminRedirect(res, 'error', 'That solution or status does not exist.');
  adminRedirect(res, 'notice', `${catalog.get(req.params.id).name} is now ${status === 'available' ? 'Available' : 'Not Available'}.`);
}));

app.post('/admin/solutions/:id/edit', requireLogin, requireAdmin, wrap(async (req, res) => {
  const updated = await catalog.updateLink(req.params.id, req.body);
  if (updated.error) return renderAdmin(req, res, { error: updated.error, status: 400 });
  adminRedirect(res, 'notice', `${updated.name} was updated.`);
}));

app.post('/admin/solutions/:id/remove', requireLogin, requireAdmin, wrap(async (req, res) => {
  const removed = await catalog.removeLink(req.params.id);
  if (!removed) return adminRedirect(res, 'error', 'Only cards added here can be removed.');
  // So a later card with the same name doesn't inherit who could see this one.
  for (const emp of await users.all()) {
    if ((emp.solutions || []).includes(removed.id)) await users.updateSolutions(emp.email, emp.solutions.filter((id) => id !== removed.id));
  }
  adminRedirect(res, 'notice', `The ${removed.name} card was removed. The app itself is still running at its own address.`);
}));

// ---------------- AI governance (admins only) ----------------
// The Zawadie AI Governance Framework in practice: the AI System Register
// (section 5), each solution's approval record (Appendix A) with its change
// history (section 12), the kill switch (section 14), the AI audit log
// (section 13), and the framework document itself. Every route here is
// admin-only, the document included.

const solutionById = (id) => catalog.get(id);
const governanceUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: governance.MAX_DOCUMENT_BYTES, files: 1 } });
const govRedirect = (res, kind, text, path = '/admin/ai-governance') => res.redirect(`${path}?${kind}=${encodeURIComponent(text)}`);

app.get('/admin/ai-governance', requireLogin, requireAdmin, wrap(async (req, res) => {
  const records = await governance.allRecords(catalog.all().map((s) => s.id));
  const summary = await ai.audit.summary({ days: 30 });
  const counts = {};
  for (const row of summary) {
    counts[row.solution] = counts[row.solution] || {};
    counts[row.solution][row.decision] = Number(row.count);
  }
  res.render('ai-governance', {
    user: req.session.user,
    register: catalog.all().map((s) => ({
      ...s,
      aiUse: aiRegistry.defaultsFor(s.id).aiUse,
      usesAI: aiRegistry.usesAI(s.id),
      record: records[s.id],
      control: ai.controls.get(s.id),
      counts: counts[s.id] || {},
    })),
    documents: await governance.documentVersions(),
    events: (await ai.audit.recent({ limit: 300 })).filter((e) => e.decision !== 'allowed').slice(0, 60),
    retentionDays: ai.audit.RETENTION_DAYS,
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
}));

app.get('/admin/ai-governance/document', requireLogin, requireAdmin, wrap(async (req, res) => {
  const doc = await governance.getDocument(req.query.id ? Number(req.query.id) : null);
  if (!doc) return notFound(req, res);
  ai.audit.record({ solution: 'hub', user: req.session.user.email, event: 'governance-document-viewed', decision: 'allowed', detail: { id: doc.id } });
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="${doc.filename.replace(/"/g, '')}"`,
    'Cache-Control': 'no-store, private',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'self'",
  });
  res.send(doc.content);
}));

app.post('/admin/ai-governance/document', requireLogin, requireAdmin, (req, res, next) => {
  governanceUpload.single('file')(req, res, (err) => {
    if (err) return govRedirect(res, 'error', err.code === 'LIMIT_FILE_SIZE' ? 'That file is over 15 MB.' : 'The upload failed.');
    next();
  });
}, wrap(async (req, res) => {
  if (!req.file) return govRedirect(res, 'error', 'Choose the PDF to upload.');
  try {
    await governance.saveDocument({ filename: req.file.originalname, buffer: req.file.buffer, by: req.session.user.email });
  } catch (err) {
    return govRedirect(res, 'error', err.message);
  }
  govRedirect(res, 'notice', 'Governance document uploaded. Only admins can open it.');
}));

app.post('/admin/ai-governance/:id/suspend', requireLogin, requireAdmin, wrap(async (req, res) => {
  const sol = solutionById(req.params.id);
  if (!sol) return notFound(req, res);
  const reason = (req.body.reason || '').trim();
  if (!reason) return govRedirect(res, 'error', `Give a reason for suspending ${sol.name}.`);
  await ai.controls.setSuspended(sol.id, true, { reason, by: req.session.user.email });
  govRedirect(res, 'notice', `${sol.name} is suspended for everyone.${sol.externalUrl ? ' It is hosted outside the hub, so the hub can only block its link: stop the app where it is hosted too.' : ''}`);
}));

app.post('/admin/ai-governance/:id/resume', requireLogin, requireAdmin, wrap(async (req, res) => {
  const sol = solutionById(req.params.id);
  if (!sol) return notFound(req, res);
  const note = (req.body.note || '').trim();
  // Section 14: reactivation needs documented verification.
  if (!note) return govRedirect(res, 'error', `Say what was checked before resuming ${sol.name}.`);
  await ai.controls.setSuspended(sol.id, false, { reason: note, by: req.session.user.email });
  govRedirect(res, 'notice', `${sol.name} is running again.`);
}));

app.get('/admin/ai-governance/:id', requireLogin, requireAdmin, wrap(async (req, res) => {
  const sol = solutionById(req.params.id);
  if (!sol) return notFound(req, res);
  res.render('ai-governance-record', {
    user: req.session.user,
    sol,
    aiUse: aiRegistry.defaultsFor(sol.id).aiUse,
    fields: aiRegistry.FIELDS,
    statuses: aiRegistry.STATUSES,
    record: await governance.getRecord(sol.id),
    changes: await governance.changes(sol.id),
    control: ai.controls.get(sol.id),
    events: await ai.audit.recent({ solution: sol.id, limit: 40 }),
    notice: req.query.notice || null,
    error: req.query.error || null,
  });
}));

app.post('/admin/ai-governance/:id', requireLogin, requireAdmin, wrap(async (req, res) => {
  const sol = solutionById(req.params.id);
  if (!sol) return notFound(req, res);
  const path = `/admin/ai-governance/${encodeURIComponent(sol.id)}`;
  try {
    await governance.saveRecord(sol.id, req.body, { status: req.body.status, changeNote: req.body.changeNote, by: req.session.user.email });
  } catch (err) {
    return govRedirect(res, 'error', err.message, path);
  }
  govRedirect(res, 'notice', 'Approval record saved as a new version.', path);
}));

// ---------------- solution proxies ----------------

for (const sol of SOLUTIONS) {
  if (sol.externalUrl) {
    // Hosted elsewhere: the hub card links straight out, except while the
    // solution is suspended, when it links here and gets the suspended page.
    // (The hub can't switch off the outside app itself.)
    app.get(`/${sol.id}/`, requireSolutionAccess(sol.id), blockIfSuspended(sol), blockIfUnavailable(sol), (req, res) => res.redirect(sol.externalUrl));
    continue;
  }
  if (sol.load) continue; // built in; nothing to proxy
  const prefix = `/${sol.id}`;

  app.get(prefix, requireSolutionAccess(sol.id), (req, res) => res.redirect(301, `${prefix}/`));

  app.use(
    prefix,
    requireSolutionAccess(sol.id),
    blockIfSuspended(sol),
    blockIfUnavailable(sol),
    createProxyMiddleware({
      target: sol.target,
      changeOrigin: true,
      ws: true,
      // Express's app.use(prefix, ...) already strips the mount prefix off
      // req.url before this middleware ever sees it. For backends that need
      // the full prefixed path back (e.g. Vite's `base`), restore it from
      // req.originalUrl; otherwise leave Express's stripped path alone.
      pathRewrite: sol.stripPrefix ? undefined : (_p, req) => req.originalUrl,
      logLevel: 'warn',
      on: {
        error: (err, req, res) => {
          console.error(`[proxy] ${sol.id} unreachable:`, err.message);
          if (res.headersSent) return res.end();
          res.status(502).render('error', {
            user: req.session?.user || null,
            code: 502,
            message: `${sol.name} isn't reachable right now. Try again shortly.`,
          });
        },
        proxyReq: (proxyReq, req) => {
          // changeOrigin rewrites Host to the backend's, so a backend that
          // checks Origin against Host (CSRF guard) would refuse every
          // same-site POST. Only a request already coming from the hub's
          // own origin is re-labelled as coming from the backend's.
          const origin = req.headers.origin;
          if (origin) {
            try {
              if (new URL(origin).host === req.headers.host) proxyReq.setHeader('Origin', new URL(sol.target).origin);
            } catch {
              // malformed Origin: forward it untouched and let the backend decide
            }
          }

          // Lets the solution trust the hub's already-completed login
          // instead of showing its own, so there's only ever one sign-in.
          const identity = signHubIdentity(req.session.user);
          for (const [header, value] of Object.entries(identity)) proxyReq.setHeader(header, value);

          // Some backends also keep their own Basic Auth as defense in
          // depth behind the hub's login. Inject it so a signed-in
          // employee isn't prompted a second time.
          if (sol.basicAuth?.user && sol.basicAuth?.pass) {
            const token = Buffer.from(`${sol.basicAuth.user}:${sol.basicAuth.pass}`).toString('base64');
            proxyReq.setHeader('Authorization', `Basic ${token}`);
          }

          // The hub's express.urlencoded() already consumed form bodies
          // (e.g. a solution's own "Log out" form); re-send them upstream.
          // Must run last: writing the body flushes the headers.
          fixRequestBody(proxyReq, req);
        },
      },
    })
  );
}

// ---------------- built-in solutions ----------------

// Solutions whose code lives in this repo (apps/) run in the hub's own
// process, behind the hub's login. One that fails to start (e.g. its
// database is unreachable) shows an error page instead of taking the
// whole hub down.
// Built-in solutions run in this process, so instead of signed headers they
// get the already-checked user as a request property no client can set.
function handOverUser(req, res, next) {
  req.hubUser = { email: req.session.user.email, role: req.session.user.role };
  next();
}

async function mountBuiltInSolutions() {
  for (const sol of SOLUTIONS) {
    if (!sol.load) continue;
    const prefix = `/${sol.id}`;
    let handler;
    try {
      const { createSolution } = await sol.load();
      handler = await createSolution({ userOf: (req) => req.session.user?.email ?? null, signOutPath: '/logout' });
      if (handler && handler.publicHooks) publicHooks[sol.id] = handler.publicHooks;
      console.log(`[built-in] ${sol.id} ready`);
    } catch (err) {
      console.error(`[built-in] ${sol.id} failed to start:`, err.message);
      handler = (req, res) =>
        res.status(503).render('error', { user: req.session.user || null, code: 503, message: `${sol.name} isn't available right now.` });
    }
    app.get(prefix, requireSolutionAccess(sol.id), (req, res) => res.redirect(301, `${prefix}/`));
    app.use(prefix, requireSolutionAccess(sol.id), blockIfSuspended(sol), blockIfUnavailable(sol), handOverUser, ai.context.withContext(sol.id), handler);
  }
}

// Cards added on the admin page link straight to their subdomain. This address
// is where a suspended one points, so it shows the same pages as the others.
function openLinkSolution(req, res, next) {
  const sol = catalog.get(req.params.id);
  if (!sol?.custom) return next();
  const gates = [requireSolutionAccess(sol.id), blockIfSuspended(sol), blockIfUnavailable(sol)];
  const run = (i) => (i < gates.length ? gates[i](req, res, () => run(i + 1)) : res.redirect(sol.externalUrl));
  run(0);
}

function notFound(req, res) {
  res.status(404).render('error', { user: req.session.user || null, code: 404, message: "We couldn't find that page." });
}

// ---------------- boot ----------------

const DEFAULT_PORT = Number(process.env.PORT) || 80;
const FALLBACK_PORT = 8080;

function start(port) {
  const server = app.listen(port, () => {
    console.log(`Zawadie Solutions Hub listening on http://ai.zawadie.com${port === 80 ? '' : ':' + port}`);
    console.log('Routes:');
    for (const sol of SOLUTIONS) console.log(`  /${sol.id}/*  ->  ${sol.externalUrl || sol.target || 'built in'}`);
  });
  server.on('error', (err) => {
    if (err.code === 'EACCES' && port !== FALLBACK_PORT) {
      console.warn(`Port ${port} needs admin rights; falling back to ${FALLBACK_PORT}.`);
      start(FALLBACK_PORT);
    } else if (err.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Is the hub already running?`);
      process.exit(1);
    } else {
      throw err;
    }
  });
}

function serverError(err, req, res, next) {
  console.error('[hub] request failed:', err);
  if (res.headersSent) return next(err);
  res.status(500).render('error', { user: req.session?.user || null, code: 500, message: 'Something went wrong. Try again shortly.' });
}

async function boot() {
  await catalog.init(SOLUTIONS);
  await users.init(catalog.all().map((s) => s.id));
  await sessions.init();
  // Before the solutions start, so the kill switch is in force from the first request.
  await ai.controls.init();
  await ai.audit.ensureTable();
  await governance.init();
  await mountBuiltInSolutions();
  app.get(['/:id', '/:id/'], openLinkSolution);
  app.use(notFound); // last, so it can't shadow the built-in solutions' routes
  app.use(serverError);
  start(DEFAULT_PORT);
}

// Without its database the hub can't check anyone's password, so stop with a
// clear reason in the log instead of serving a login page that can't work.
boot().catch((err) => {
  console.error('[hub] could not start:', err.message);
  process.exit(1);
});
