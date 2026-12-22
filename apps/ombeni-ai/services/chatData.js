// What Ask Ombeni can look up about the signed-in person, from the same pages
// they have on the left: My Work, Clients and Meetings. Read-only, and built
// for one person at a time: each lookup sees exactly what that person sees on
// those pages (their own work, the meetings they attended, their own client
// list), never anyone else's.
const store = require('../data/store');
const workStore = require('../data/workStore');
const people = require('../data/people');
const clients = require('./clients');

const MAX_DONE = 20;
const MAX_MEETINGS = 10;
const MAX_CLIENT_MEETINGS = 8;
const short = (s, n = 600) => (typeof s === 'string' ? s.trim().slice(0, n) : '');

function taskView(a, today) {
  const s = a.statement || {};
  const last = (a.checks || [])[0];
  const open = last ? last.result.items.filter(i => i.status !== 'met').length : null;
  return {
    title: a.title,
    from: a.source === 'manual' ? 'Added by the user themselves' : `Meeting "${a.meetingTitle}" (${a.meetingDate})`,
    status: a.status === 'done' ? 'done' : a.status === 'new' ? 'new (not yet confirmed)' : 'in progress',
    due: s.due || s.dueSaid || null,
    overdue: Boolean(s.due && a.status !== 'done' && s.due < today),
    deliver_to: s.deliverTo || null,
    asked_by: a.assignedBy && a.assignedBy !== 'self' ? a.assignedBy : null,
    success_looks_like: short(s.outcome, 400) || null,
    must_have: (s.mustHaves || []).map(p => p.text),
    avoid: (s.avoid || []).map(p => p.text),
    still_unclear: s.unclear || [],
    last_work_check: last ? (open ? `${open} requirement(s) not met yet` : 'ready to deliver') : 'not checked yet',
    on_monday: a.monday ? a.monday.boardName : null,
    sample: Boolean(a.sample)
  };
}

function meetingView(m, { full = false } = {}) {
  const a = m.analysis || {};
  return {
    id: m.id,
    title: m.title,
    date: m.date,
    project: m.project || null,
    participants: m.participants || [],
    summary: short(a.summary, full ? 2000 : 500) || '(not summarized yet)',
    ...(full ? {
      decisions: a.decisions || [],
      action_items: (a.actionItems || []).map(i => `${i.task} (owner: ${i.owner || 'n/a'}, due: ${i.due || 'n/a'})`),
      unresolved: a.unresolved || []
    } : {})
  };
}

/**
 * The lookups for one person. canSee(meeting) is the same check the Meetings
 * page uses for them.
 */
function forUser(email, canSee) {
  const me = String(email || '').toLowerCase();
  const visible = () => store.getMeetings().filter(m => canSee(m));
  // Clients and work come only from meetings with named attendees, the same as those pages.
  const attended = () => visible().filter(m => (m.participants || []).length);
  const myClientList = async () => clients.withoutDeleted(clients.listClients(attended()), ((await people.get(me)) || {}).deletedClients || {});

  async function myWork({ include_done: includeDone = false } = {}) {
    const today = new Date().toISOString().slice(0, 10);
    const meetings = attended();
    const ids = meetings.map(m => m.id);
    const titles = new Map(meetings.map(m => [m.id, m]));
    const [mine, unassigned, briefs] = await Promise.all([
      workStore.assignmentsForOwner(me),
      workStore.unassignedForMeetings(ids),
      workStore.getBriefs(ids)
    ]);
    const byDue = (a, b) => String((a.statement || {}).due || '9999').localeCompare(String((b.statement || {}).due || '9999'));
    const open = mine.filter(a => a.status !== 'done').sort(byDue);
    const done = mine.filter(a => a.status === 'done').sort((a, b) => String(b.doneAt || '').localeCompare(String(a.doneAt || '')));
    return {
      today,
      open_tasks: open.map(a => taskView(a, today)),
      done_tasks: includeDone ? done.slice(0, MAX_DONE).map(a => taskView(a, today)) : `${done.length} done (ask with include_done to list them)`,
      unassigned_from_my_meetings: unassigned.map(a => ({ title: a.title, meeting: a.meetingTitle, date: a.meetingDate })),
      waiting_on_clients: briefs
        .filter(b => b.status === 'done' && (b.waitingOnClient || []).length && titles.get(b.meetingId))
        .map(b => ({ meeting: titles.get(b.meetingId).title, date: titles.get(b.meetingId).date, items: b.waitingOnClient.map(w => `${w.who ? `${w.who}: ` : ''}${w.what}`) }))
    };
  }

  async function myClients() {
    const list = await myClientList();
    return { clients: list.map(c => ({ client: c.key, meetings: c.meetings, last_meeting: c.lastDate, recent_meetings: c.titles })) };
  }

  async function client({ client: name } = {}) {
    const wanted = String(name || '').toLowerCase().trim();
    if (!wanted) return { error: 'Say which client.' };
    const list = await myClientList();
    const match = list.find(c => c.key === wanted) || list.filter(c => c.key.includes(wanted) || c.titles.some(t => t.toLowerCase().includes(wanted)));
    const found = Array.isArray(match) ? (match.length === 1 ? match[0] : null) : match;
    if (!found) {
      return Array.isArray(match) && match.length > 1
        ? { error: `More than one client matches "${name}". Ask which one: ${match.map(c => c.key).join(', ')}.` }
        : { error: `No client matching "${name}" in the user's Clients list. Their clients: ${list.map(c => c.key).join(', ') || '(none)'}.` };
    }
    const meetings = clients.meetingsFor(found.key, attended());
    const ids = new Set(meetings.map(m => m.id));
    const today = new Date().toISOString().slice(0, 10);
    const [briefs, mine] = await Promise.all([workStore.getBriefs([...ids]), workStore.assignmentsForOwner(me)]);
    return {
      client: found.key,
      meetings_count: meetings.length,
      meetings: meetings.slice(0, MAX_CLIENT_MEETINGS).map(m => meetingView(m, { full: true })),
      waiting_on_them: briefs.flatMap(b => (b.waitingOnClient || []).map(w => `${w.who ? `${w.who}: ` : ''}${w.what}`)),
      my_tasks_for_them: mine.filter(a => ids.has(a.meetingId)).map(a => taskView(a, today))
    };
  }

  async function findMeetings({ query = '', from = '', to = '' } = {}) {
    const q = String(query || '').toLowerCase().trim();
    const hits = visible()
      .filter(m => !from || String(m.date) >= from)
      .filter(m => !to || String(m.date) <= to)
      .filter(m => !q || [m.title, m.project, (m.participants || []).join(' '), m.analysis && m.analysis.summary]
        .some(v => String(v || '').toLowerCase().includes(q)))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    return {
      total_found: hits.length,
      meetings: hits.slice(0, MAX_MEETINGS).map(m => meetingView(m, { full: hits.length <= 3 })),
      ...(hits.length > MAX_MEETINGS ? { note: `Showing the ${MAX_MEETINGS} most recent. Narrow it with a query or dates.` } : {})
    };
  }

  return { myWork, myClients, client, findMeetings };
}

// The tools offered to the model for these lookups.
const READ_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_my_work',
      description: "The user's My Work page: their open tasks (from meetings and ones they added themselves) with due dates, status and requirements, unassigned work from their meetings, and what clients promised to send. Use for any question about their tasks, to-dos, deadlines, what's due or overdue, or what they should work on.",
      parameters: { type: 'object', properties: { include_done: { type: 'boolean', description: 'Also list tasks they already finished.' } } }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_my_clients',
      description: "The user's Clients page: the clients they have met, how many meetings and when the last one was.",
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_client',
      description: 'One client from their Clients page: the meetings with them (summaries, decisions, action items), what the client still owes, and the user\'s tasks for that client.',
      parameters: { type: 'object', properties: { client: { type: 'string', description: 'The client name or email domain, as the user said it.' } }, required: ['client'] }
    }
  },
  {
    type: 'function',
    function: {
      name: 'find_meetings',
      description: "Search all the recorded meetings the user attended (the Meetings page), not just the recent ones already given to you. Filter by words in the title, project, attendees or summary, and/or by date.",
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Words to look for. Leave out to list by date only.' },
          from: { type: 'string', description: 'Earliest date, YYYY-MM-DD.' },
          to: { type: 'string', description: 'Latest date, YYYY-MM-DD.' }
        }
      }
    }
  }
];

const READ_TOOL_NAMES = { get_my_work: 'myWork', list_my_clients: 'myClients', get_client: 'client', find_meetings: 'findMeetings' };

module.exports = { forUser, READ_TOOLS, READ_TOOL_NAMES, taskView };
