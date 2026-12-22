// Everything under /ombeni-ai/chief-of-staff. One gate in front of all of it:
// pages, scripts and data alike. Only /access answers someone without access,
// and only with "no".
const path = require('path');
const express = require('express');
const { rateLimit } = require('../../../../lib/ai/guardrails');
const { sanitizeChatMessages } = require('../../services/chatGuard');
const { InputError } = require('./services/strategicGoalService');

const UI = path.join(__dirname, 'ui');
const PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

function createRouter({ enabled, repo, access, performance, goals, reports, agent, audit, aiAvailable }) {
  const router = express.Router();
  const record = (req, event, decision = 'allowed', detail) =>
    audit.record({ solution: 'ombeni-ai', user: req.hubUser?.email, event, decision, detail });
  const wrap = (handler) => (req, res) => Promise.resolve(handler(req, res)).catch((err) => {
    if (err instanceof InputError || err.status === 400) return res.status(400).json({ success: false, error: err.message });
    if (err.code === 'ER_DUP_ENTRY') return res.status(400).json({ success: false, error: 'One with that name already exists.' });
    console.error('[chief-of-staff]', err.message);
    res.status(err.status || 500).json({ success: false, error: 'Something went wrong. Try again shortly.' });
  });

  // Off unless switched on: then none of it exists.
  router.use((req, res, next) => (enabled ? next() : res.status(404).json({ success: false, error: 'Not found' })));
  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store, private', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' });
    next();
  });

  // Fails closed: no database, no migrations or an error all mean "no".
  async function resolve(req) {
    if (!req.hubUser || !repo || !(await repo.isReady())) return null;
    return access.roleFor(req.hubUser);
  }

  router.get('/access', wrap(async (req, res) => {
    const role = await resolve(req);
    res.json({ success: true, data: { allowed: Boolean(role) } });
  }));

  router.use(async (req, res, next) => {
    try {
      req.cosRole = await resolve(req);
    } catch (err) {
      console.error('[chief-of-staff] access check failed:', err.message);
      req.cosRole = null;
    }
    if (req.cosRole) return next();
    record(req, 'cos-access', 'denied', { path: req.path.slice(0, 100) });
    res.status(403).json({ success: false, error: 'You do not have access to Chief-of-Staff.' });
  });

  // ---- page ----
  router.get('/', (req, res) => {
    // The page's links are relative, so the address must end in "/".
    const [pathname] = req.originalUrl.split('?');
    if (!pathname.endsWith('/')) return res.redirect(`${pathname}/`);
    record(req, 'cos-access');
    res.set('Content-Security-Policy', PAGE_CSP);
    res.sendFile(path.join(UI, 'index.html'));
  });
  router.get('/app.js', (req, res) => res.sendFile(path.join(UI, 'app.js'), { cacheControl: false }));
  router.get('/app.css', (req, res) => res.sendFile(path.join(UI, 'app.css'), { cacheControl: false }));

  // ---- data ----
  const api = express.Router();
  router.use('/api', api);

  // Changes must be same-origin JSON: a form on another site (or another
  // subdomain, which the session cookie would accompany) can't send that.
  api.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    let sameOrigin = true;
    if (req.headers.origin) {
      try { sameOrigin = new URL(req.headers.origin).host === req.headers.host; } catch { sameOrigin = false; }
    }
    if (!sameOrigin || !String(req.headers['content-type'] || '').startsWith('application/json')) {
      record(req, 'cos-request', 'denied', { reason: 'cross-origin or not JSON' });
      return res.status(403).json({ success: false, error: 'Request refused.' });
    }
    next();
  });
  api.use(express.json({ limit: '200kb' }));

  const need = (level) => (req, res, next) => {
    if (access.atLeast(req.cosRole, level)) return next();
    record(req, 'cos-access', 'denied', { path: req.path.slice(0, 100), need: level });
    res.status(403).json({ success: false, error: `Only a Chief-of-Staff ${level} can do that.` });
  };
  const ok = (res, data) => res.json({ success: true, data });
  const changed = (req, what, detail) => record(req, `cos-${what}`, 'changed', detail);
  const by = (req) => req.hubUser.email;

  api.get('/me', wrap(async (req, res) => ok(res, { email: by(req), role: req.cosRole, aiAvailable })));

  api.get('/snapshot', wrap(async (req, res) => {
    const month = req.query.month ? String(req.query.month) : undefined;
    let data;
    try { data = await performance.snapshot(month); } catch (err) {
      if (/month/.test(err.message)) throw new InputError(err.message);
      throw err;
    }
    record(req, 'cos-data', 'allowed', { what: 'snapshot', month: data.month });
    ok(res, data);
  }));

  api.get('/kpis', wrap(async (req, res) => ok(res, await repo.listKpis())));
  api.get('/kpis/:code/history', wrap(async (req, res) => {
    const data = await performance.history(req.params.code, req.query.months);
    if (!data) return res.status(404).json({ success: false, error: 'That KPI does not exist.' });
    record(req, 'cos-data', 'allowed', { what: 'history', kpi: data.code });
    ok(res, data);
  }));
  api.put('/kpis/:code', need('manager'), wrap(async (req, res) => {
    await goals.updateKpiDefinition(req.params.code, req.body);
    changed(req, 'kpi-definition', { kpi: req.params.code, fields: Object.keys(req.body) });
    ok(res, true);
  }));
  api.post('/kpis/:code/targets', need('manager'), wrap(async (req, res) => {
    await goals.setTarget(req.params.code, req.body, by(req));
    changed(req, 'kpi-target', { kpi: req.params.code });
    ok(res, true);
  }));
  api.post('/kpis/:code/results', need('manager'), wrap(async (req, res) => {
    const id = await goals.recordResult(req.params.code, req.body, by(req));
    changed(req, 'kpi-result', { kpi: req.params.code, resultId: id });
    ok(res, { id });
  }));

  for (const [route, save, event] of [['objectives', 'saveObjective', 'objective'], ['initiatives', 'saveInitiative', 'initiative']]) {
    const handler = wrap(async (req, res) => {
      const id = await goals[save](req.params.id ? Number(req.params.id) : null, req.body);
      changed(req, event, { id });
      ok(res, { id });
    });
    api.post(`/${route}`, need('manager'), handler);
    api.put(`/${route}/:id`, need('manager'), handler);
  }

  api.get('/reports', wrap(async (req, res) => ok(res, await reports.list())));
  api.get('/reports/:id', wrap(async (req, res) => {
    const report = await reports.get(req.params.id);
    if (!report) return res.status(404).json({ success: false, error: 'Report not found.' });
    record(req, 'cos-data', 'allowed', { what: 'report', id: report.id });
    ok(res, report);
  }));

  const aiLimit = rateLimit({ windowMs: 60_000, max: 10, keyOf: (req) => req.hubUser?.email });
  api.post('/reports', aiLimit, wrap(async (req, res) => {
    const report = await reports.generate({ type: req.body.type, month: req.body.month, by: by(req) });
    record(req, 'cos-report-generated', 'allowed', { id: report.id, type: report.type });
    ok(res, report);
  }));

  api.post('/ask', aiLimit, wrap(async (req, res) => {
    if (!agent) return res.status(503).json({ success: false, error: 'The AI is not set up on this server.' });
    const checked = sanitizeChatMessages(req.body.messages);
    if (checked.error) throw new InputError(checked.error);
    record(req, 'cos-question');
    try {
      ok(res, await agent.ask(checked.messages, { email: by(req), stillAllowed: async () => Boolean(await resolve(req)) }));
    } catch (err) {
      console.error('[chief-of-staff] ask failed:', err.message);
      res.status(502).json({ success: false, error: 'The Chief-of-Staff could not answer just now. Try again shortly.' });
    }
  }));

  // ---- administration ----
  api.get('/sources', wrap(async (req, res) => ok(res, await repo.listDataSources())));
  api.get('/access-list', need('owner'), wrap(async (req, res) => ok(res, { owners: access.owners, grants: await repo.listAccess() })));
  api.put('/access-list', need('owner'), wrap(async (req, res) => {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!/^[^\s@]+@zawadie\.com$/.test(email)) throw new InputError('Enter an @zawadie.com email address.');
    if (access.isOwnerEmail(email)) throw new InputError('Owners are set in the server settings.');
    if (!['viewer', 'manager'].includes(req.body.role)) throw new InputError('Role must be viewer or manager.');
    await repo.upsertAccess({ email, role: req.body.role, granted_by: by(req) });
    changed(req, 'permission', { grantedTo: email, role: req.body.role });
    ok(res, true);
  }));
  api.delete('/access-list/:email', need('owner'), wrap(async (req, res) => {
    const email = String(req.params.email).toLowerCase();
    await repo.deleteAccess(email);
    changed(req, 'permission', { removed: email });
    ok(res, true);
  }));

  router.use((req, res) => res.status(404).json({ success: false, error: 'Not found' }));
  return router;
}

module.exports = { createRouter };
