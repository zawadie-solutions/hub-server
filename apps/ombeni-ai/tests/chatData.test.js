// Ask Ombeni reading the person's own My Work, Clients and Meetings pages:
// it sees what they see there, and nothing of anyone else's.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ombeni-chatdata-'));
process.env.OMBENI_WORK_STORE_FILE = path.join(dir, 'work.json');
process.env.OMBENI_PEOPLE_FILE = path.join(dir, 'people.json');
process.env.TOKEN_KEY = 'test-token-key';
process.env.OPENAI_API_KEY = process.env.OPENAI_API_KEY || 'test';

const store = require('../data/store');
const workStore = require('../data/workStore');
const chatData = require('../services/chatData');
const { newManualTask } = require('../services/manualTasks');

const KIT = 'kit@zawadie.com';
const TYLER = 'tyler@zawadie.com';
const meetings = [
  { id: 'm1', title: 'Tidey Ocean weekly', date: '2026-11-03', participants: [KIT, 'anna@tideyocean.org'], analysis: { summary: 'Website launch plan', decisions: ['Launch in January'], actionItems: [], unresolved: [] } },
  { id: 'm2', title: 'Fathom Sync', date: '2025-02-18', participants: [KIT, 'matt@fathom.video'], analysis: { summary: 'Old pricing talk' } },
  { id: 'm3', title: 'Tyler with Acme', date: '2026-10-01', participants: [TYLER, 'x@acme.com'], analysis: { summary: 'Secret Acme deal' } }
];
store.getMeetings = () => meetings;
store.getMeeting = (id) => meetings.find(m => m.id === id);
const canSee = (email) => (m) => store.isAuthorizedForMeeting(m, email);

test.before(async () => {
  await workStore.saveAssignment({ ...newManualTask({ title: 'Send the proposal', due: '2020-01-01', mustHaves: 'Two pages' }, { email: KIT, name: 'Kit' }) });
  await workStore.saveAssignment({ meetingId: 'm1', meetingTitle: 'Tidey Ocean weekly', meetingDate: '2026-11-03', ownerEmail: KIT, title: 'Draft the launch email', status: 'new', statement: { outcome: '', mustHaves: [], avoid: [], due: null, unclear: [] } });
  await workStore.saveAssignment({ meetingId: 'm3', meetingTitle: 'Tyler with Acme', meetingDate: '2026-10-01', ownerEmail: TYLER, title: 'Tyler private task', status: 'confirmed', statement: { mustHaves: [], avoid: [], unclear: [] } });
  await workStore.saveBrief({ meetingId: 'm1', status: 'done', waitingOnClient: [{ who: 'Anna', what: 'the logo files' }] });
});

test('my work lists only my tasks, with overdue flags and what clients owe', async () => {
  const work = await chatData.forUser(KIT, canSee(KIT)).myWork();
  const titles = work.open_tasks.map(t => t.title);
  assert.deepEqual(titles.sort(), ['Draft the launch email', 'Send the proposal']);
  assert.equal(work.open_tasks.find(t => t.title === 'Send the proposal').overdue, true);
  assert.match(work.open_tasks.find(t => t.title === 'Send the proposal').from, /Added by the user/);
  assert.deepEqual(work.waiting_on_clients[0].items, ['Anna: the logo files']);
  assert.ok(!JSON.stringify(work).includes('Tyler private task'));
});

test('clients and one client come only from my meetings', async () => {
  const kit = chatData.forUser(KIT, canSee(KIT));
  const list = (await kit.myClients()).clients.map(c => c.client);
  assert.ok(list.includes('tideyocean.org'));
  assert.ok(!list.includes('acme.com'));
  const tidey = await kit.client({ client: 'tidey' });
  assert.equal(tidey.client, 'tideyocean.org');
  assert.deepEqual(tidey.meetings[0].decisions, ['Launch in January']);
  assert.equal(tidey.my_tasks_for_them[0].title, 'Draft the launch email');
  assert.match((await kit.client({ client: 'acme' })).error, /No client/);
});

test('meeting search reaches old meetings but never other people\'s', async () => {
  const kit = chatData.forUser(KIT, canSee(KIT));
  assert.equal((await kit.findMeetings({ query: 'pricing' })).meetings[0].title, 'Fathom Sync');
  assert.equal((await kit.findMeetings({ from: '2025-01-01', to: '2025-12-31' })).total_found, 1);
  assert.equal((await kit.findMeetings({ query: 'acme' })).total_found, 0);
});
