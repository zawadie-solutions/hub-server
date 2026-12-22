// Tasks people add to My Work themselves: checked on the way in, private to
// them, and tracked like meeting work (done/reopen, checks, morning message).
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'test';
const os = require('os');
const path = require('path');
process.env.OMBENI_WORK_STORE_FILE = path.join(os.tmpdir(), `ombeni-manual-${process.pid}.json`);

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { newManualTask, taskFields } = require('../services/manualTasks');
const { explainPrompt, requirementsFor } = require('../services/checks');
const { mondayUpdateText } = require('../services/statements');
const plan = require('../services/coworkerPlan');

test('fields are checked and cleaned', () => {
  assert.throws(() => taskFields({ title: 'x' }), /title/);
  assert.throws(() => taskFields({ title: 'Real task', due: '2026-13-45' }), /date/);
  const f = taskFields({ title: '  Write   the checklist ', mustHaves: '- One page\n\n* Access in 2 days', avoid: ['No pricing'], due: '2026-12-20' });
  assert.equal(f.title, 'Write the checklist');
  assert.deepEqual(f.statement.mustHaves.map(m => m.text), ['One page', 'Access in 2 days']);
  assert.deepEqual(f.statement.avoid.map(m => m.text), ['No pricing']);
  assert.equal(f.assignedBy, 'self');
});

test('a manual task is already confirmed, and the prompts and Monday text say where it came from', () => {
  const t = newManualTask({ title: 'Write the checklist', outcome: 'Every client gets one page.', mustHaves: 'One page' }, { email: 'Kit@Zawadie.com', name: 'Kit' });
  assert.equal(t.status, 'confirmed');
  assert.equal(t.ownerEmail, 'kit@zawadie.com');
  assert.equal(t.source, 'manual');
  assert.match(explainPrompt(t, 'I will write one page.'), /added to their own task list/);
  assert.doesNotMatch(explainPrompt(t, 'x'), /meeting "null"/);
  assert.equal(requirementsFor(t).length, 2);
  assert.match(mondayUpdateText(t), /added in Ombeni by Kit/);
});

test('the morning message counts manual tasks that are due', () => {
  const today = new Date().toISOString().slice(0, 10);
  const t = { ...newManualTask({ title: 'Send the report', due: today }, { email: 'kit@zawadie.com', name: 'Kit' }), id: 'm1' };
  const msg = plan.morningMessage({ name: 'Kit', email: 'kit@zawadie.com', timeZone: 'UTC', now: new Date(), events: [], work: [t], ideas: [], link: 'https://x' });
  assert.match(JSON.stringify(msg), /Send the report/);
  assert.doesNotMatch(JSON.stringify(msg), /from null/);
});

let server, base;
test.before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const email = req.headers['x-test-user'];
    req.appSession = email ? { user: { email, name: email.split('@')[0] } } : {};
    next();
  });
  app.use('/work', require('../routes/work'));
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://localhost:${server.address().port}`;
});
test.after(() => server.close());

const call = (method, p, user, body) => fetch(`${base}${p}`, {
  method, headers: { 'Content-Type': 'application/json', 'x-test-user': user }, body: body ? JSON.stringify(body) : undefined
}).then(async r => ({ status: r.status, body: await r.json() }));

test('add, edit, mark done, reopen and delete your own task; nobody else can touch it', async () => {
  const add = await call('POST', '/work', 'kit@zawadie.com', { title: 'Write the checklist', mustHaves: 'One page', due: '2026-12-20' });
  assert.equal(add.status, 200);
  const id = add.body.data.id;

  const list = await call('GET', '/work', 'kit@zawadie.com');
  assert.ok(list.body.data.mine.some(a => a.id === id));
  const other = await call('GET', '/work', 'tyler@zawadie.com');
  assert.ok(!other.body.data.mine.some(a => a.id === id));
  assert.ok(!other.body.data.unassigned.some(a => a.id === id));

  assert.equal((await call('PUT', `/work/${id}`, 'tyler@zawadie.com', { title: 'Hijack' })).status, 404);
  assert.equal((await call('DELETE', `/work/${id}`, 'tyler@zawadie.com')).status, 404);

  const edited = await call('PUT', `/work/${id}`, 'kit@zawadie.com', { title: 'Write the client checklist', mustHaves: 'One page\nIn Google Docs' });
  assert.equal(edited.body.data.statement.mustHaves.length, 2);

  assert.equal((await call('POST', `/work/${id}/respond`, 'kit@zawadie.com', { response: 'not_mine' })).status, 400);
  assert.equal((await call('POST', `/work/${id}/respond`, 'kit@zawadie.com', { response: 'done' })).body.data.status, 'done');
  assert.equal((await call('POST', `/work/${id}/respond`, 'kit@zawadie.com', { response: 'reopen' })).body.data.status, 'confirmed');

  assert.equal((await call('DELETE', `/work/${id}`, 'kit@zawadie.com')).status, 200);
  assert.ok(!(await call('GET', '/work', 'kit@zawadie.com')).body.data.mine.some(a => a.id === id));
});

test('a bad task is refused', async () => {
  assert.equal((await call('POST', '/work', 'kit@zawadie.com', { title: '' })).status, 400);
  assert.equal((await call('POST', '/work', 'kit@zawadie.com', { title: 'Fine title', due: 'tomorrow' })).status, 400);
});
