// Tasks a person adds to My Work themselves, not from a meeting. They're kept
// as the same kind of record as meeting work (an "assignment" with a success
// statement), so everything that tracks meeting work tracks these too: the
// morning Slack message (open, due today and overdue), Explain it back, Check
// my work, Mark done / Reopen, and Send to Monday.com. They're private to the
// person who added them, like the rest of My Work.
//
// source: 'manual' marks them. meetingId is the fixed 'manual', which no
// recorded meeting uses, so they never show up as unassigned meeting work.

const MANUAL_MEETING_ID = 'manual';
const LIMITS = { title: 200, outcome: 1000, item: 300, items: 10, deliverTo: 120, assignedBy: 120 };

const str = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

// One requirement per line (or an array of lines from the API).
function lines(v) {
  const list = Array.isArray(v) ? v : String(v || '').split(/\r?\n/);
  return list.map(l => str(String(l).replace(/^\s*[-*•]\s*/, ''), LIMITS.item)).filter(Boolean).slice(0, LIMITS.items);
}

function validDate(v) {
  const s = str(v, 10);
  if (!s) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T12:00:00Z`))) throw new Error('Due date must be a valid date.');
  return s;
}

const isManual = (a) => Boolean(a && a.source === 'manual');

/**
 * The task fields from a form or API body, checked. Throws a readable error.
 * Returns { title, assignedBy, statement }.
 */
function taskFields(input) {
  const body = input || {};
  const title = str(body.title, LIMITS.title);
  if (title.length < 3) throw new Error('Give the task a short title (at least 3 characters).');
  return {
    title,
    assignedBy: str(body.assignedBy, LIMITS.assignedBy) || 'self',
    statement: {
      outcome: str(body.outcome, LIMITS.outcome),
      mustHaves: lines(body.mustHaves).map(text => ({ text, quote: '' })),
      avoid: lines(body.avoid).map(text => ({ text, quote: '' })),
      due: validDate(body.due),
      dueSaid: '',
      deliverTo: str(body.deliverTo, LIMITS.deliverTo),
      unclear: []
    }
  };
}

/** A new manual task for this person, ready to save. */
function newManualTask(input, { email, name }) {
  const today = new Date().toISOString().slice(0, 10);
  return {
    ...taskFields(input),
    source: 'manual',
    meetingId: MANUAL_MEETING_ID,
    meetingTitle: null,
    meetingDate: today,
    ownerEmail: String(email).toLowerCase(),
    ownerName: name || null,
    // They wrote it themselves, so it's already understood.
    status: 'confirmed',
    confirmedAt: new Date().toISOString(),
    declinedBy: [],
    explained: null,
    checks: [],
    slack: null,
    monday: null
  };
}

/** Where a piece of work came from, for prompts and messages. */
function originText(a) {
  return isManual(a) ? 'that they added to their own task list' : `in the meeting "${a.meetingTitle}"`;
}

module.exports = { newManualTask, taskFields, isManual, originText, MANUAL_MEETING_ID, LIMITS };
