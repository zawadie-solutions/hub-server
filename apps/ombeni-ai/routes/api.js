const express = require('express');
const chatData = require('../services/chatData');
const multer = require('multer');
const router = express.Router();

const env = require('../config/env');
const store = require('../data/store');
const knowledgeStore = require('../data/knowledgeStore');
const systemInstructions = require('../data/systemInstructions');
const admins = require('../data/admins');
const mondayAuth = require('../services/mondayAuth');
const people = require('../data/people');
const myMonday = require('../services/myMonday');
const { processMeetingAnalysis, handleChat, writeRecapEmail } = require('../services/openaiService');
const gmailService = require('../services/gmailService');
const workStore = require('../data/workStore');
const { isCompanyEmail } = require('../services/meetingKind');
const slackService = require('../services/slackService');
const authService = require('../services/authService');
const calendarService = require('../services/calendarService');
const { extractText } = require('../services/fileParser');
const { scrapeWebsite } = require('../services/websiteScraper');
const { rateLimit } = require('../../../lib/ai/guardrails');
const { sanitizeChatMessages, aiRateLimit } = require('../services/chatGuard');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024 } });

// --- Status ---------------------------------------------------------------
// (deliberately above requireAuth below, so the login screen can show it pre-login)

router.get('/status', (req, res) => {
  res.json({
    success: true,
    data: {
      openai: env.isOpenAIConfigured,
      monday: mondayAuth.isConfigured(),
      slack: slackService.isConfigured(),
      google: authService.isConfigured(),
      notetaker: store.isUsingNotetaker()
    }
  });
});

// Identity can come from the Zawadie Hub's trusted header (the normal path)
// or, as a fallback, from connecting Google Calendar directly (see
// services/hubTrust.js and routes/auth.js). Only when NEITHER is set up —
// pure standalone dev with no hub and no Google creds — does the app run
// fully open, same graceful-degradation pattern as Monday/Slack.
function hasIdentitySource() {
  return Boolean(env.SSO_SHARED_SECRET) || authService.isConfigured();
}

function requireAuth(req, res, next) {
  if (!hasIdentitySource()) return next();
  if (!req.appSession.user) return res.status(401).json({ success: false, error: 'Not signed in' });
  next();
}
router.use(requireAuth);

function currentEmail(req) {
  return req.appSession.user ? req.appSession.user.email : null;
}

// Unlike meeting-participant checks, this never falls back to "open" when
// there's no identity source — system instructions shape the AI's behavior
// for every user, so without a verified identity nobody is treated as admin.
async function requireAdmin(req, res, next) {
  try {
    if (!(await admins.isAdmin(currentEmail(req)))) {
      return res.status(403).json({ success: false, error: 'Admin access required' });
    }
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
  next();
}

// Without a reliable identity source there's nothing to check participation
// against, so the app runs fully open — same fallback as every other
// integration here. Otherwise this checks meeting.participants against the
// signed-in user's email.
function isAuthorized(req, meeting) {
  if (!hasIdentitySource()) return true;
  return store.isAuthorizedForMeeting(meeting, currentEmail(req));
}

// The person's Google connection: the one Ombeni stored (always the latest,
// e.g. after they allowed Gmail drafts in another tab or browser), falling
// back to this sign-in's own. Also kept on the session, for the next request.
async function googleTokensFor(req) {
  const email = currentEmail(req);
  const stored = email ? people.googleTokens(await people.get(email)) : null;
  if (stored) {
    req.appSession.googleTokens = stored;
    return stored;
  }
  return req.appSession.googleTokens || null;
}

// --- Meetings --------------------------------------------------------------

// The full transcript stays on the server: success statements and Ombeni's
// answers use it, but the pages don't need it, and it's most of the size.
const forClient = ({ transcriptEntries, ...meeting }) => meeting;

router.get('/meetings', async (req, res) => {
  await store.ensureFreshMeetings();
  const data = store.getMeetings().filter(m => isAuthorized(req, m)).map(forClient);
  res.json({ success: true, data });
});

router.post('/meetings/refresh', async (req, res) => {
  try {
    // Only the meetings this person attended, same as the list above.
    const data = (await store.refreshMeetings()).filter(m => isAuthorized(req, m)).map(forClient);
    res.json({ success: true, data });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

function dayBounds(offsetDays) {
  const start = new Date();
  start.setDate(start.getDate() + offsetDays);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setHours(23, 59, 59, 999);
  return { start: start.toISOString(), end: end.toISOString() };
}

const normalizeTitle = (s) => (s || '').toLowerCase().trim();

// Calendar events for today/tomorrow, cross-referenced against real Notetaker
// recordings (same day + overlapping title) so a meeting that already has a
// recording shows as recorded instead of duplicating it as "upcoming."
router.get('/meetings/upcoming', async (req, res) => {
  const tokens = await googleTokensFor(req);
  if (!tokens || !tokens.refresh_token) {
    // Sessions started before calendar access was added won't have a refresh
    // token yet — signing out and back in grants it.
    return res.json({
      success: true,
      data: { calendarAvailable: false, today: [], tomorrow: [], reason: 'no_refresh_token' }
    });
  }

  try {
    const todayRange = dayBounds(0);
    const tomorrowRange = dayBounds(1);
    const [todayEvents, tomorrowEvents] = await Promise.all([
      calendarService.listEventsForRange(tokens, todayRange.start, todayRange.end),
      calendarService.listEventsForRange(tokens, tomorrowRange.start, tomorrowRange.end)
    ]);

    await store.ensureFreshMeetings();
    const recorded = store.getMeetings().filter(m => isAuthorized(req, m));
    const withRecordedMatch = (events) => events.map(e => {
      const eventDate = e.start.slice(0, 10);
      const eventTitle = normalizeTitle(e.title);
      const match = recorded.find(m => m.date === eventDate && (
        normalizeTitle(m.title).includes(eventTitle) || eventTitle.includes(normalizeTitle(m.title))
      ));
      return { ...e, recordedMeetingId: match ? match.id : null };
    });

    res.json({
      success: true,
      data: { calendarAvailable: true, today: withRecordedMatch(todayEvents), tomorrow: withRecordedMatch(tomorrowEvents) }
    });
  } catch (err) {
    console.error('Calendar fetch failed:', err.message);
    res.json({ success: true, data: { calendarAvailable: false, today: [], tomorrow: [], reason: 'calendar_error', error: err.message } });
  }
});

router.get('/meetings/:id', (req, res) => {
  const meeting = store.getMeeting(req.params.id);
  if (!meeting) return res.status(404).json({ success: false, error: 'Meeting not found' });
  if (!isAuthorized(req, meeting)) {
    return res.status(403).json({ success: false, error: 'restricted' });
  }
  res.json({ success: true, data: forClient(meeting) });
});

// Bulk delete (admin only). Declared before the single-delete :id route so
// "bulk-delete" can never be mistaken for a meeting id — though since this is
// POST and the :id route below is DELETE, Express wouldn't actually confuse
// them either way.
router.post('/meetings/bulk-delete', requireAdmin, (req, res) => {
  const ids = Array.isArray(req.body.ids) ? req.body.ids : [];
  if (!ids.length) return res.status(400).json({ success: false, error: 'No meeting ids provided' });

  const removed = store.deleteMeetings(ids);
  store.logActivity({
    user: req.appSession.user.name,
    action: `Deleted ${removed.length} meeting${removed.length === 1 ? '' : 's'}`,
    source: 'Meetings'
  });
  res.json({ success: true, data: { deletedCount: removed.length } });
});

router.delete('/meetings/:id', requireAdmin, (req, res) => {
  const meeting = store.getMeeting(req.params.id);
  if (!meeting) return res.status(404).json({ success: false, error: 'Meeting not found' });

  store.deleteMeetings([meeting.id]);
  store.logActivity({ user: req.appSession.user.name, action: `Deleted meeting "${meeting.title}"`, source: 'Meetings' });
  res.json({ success: true });
});

router.post('/meetings/:id/analyze', aiRateLimit, async (req, res) => {
  try {
    const meeting = store.getMeeting(req.params.id);
    if (!meeting) return res.status(404).json({ success: false, error: 'Meeting not found' });
    if (!isAuthorized(req, meeting)) {
      return res.status(403).json({ success: false, error: 'restricted' });
    }

    const analysis = await processMeetingAnalysis(meeting);
    const updated = store.setMeetingAnalysis(meeting.id, analysis);
    // Action items are no longer sent to Monday.com automatically: each person
    // picks which of their own items to send, and to which board (My Work).
    res.json({ success: true, data: forClient(updated) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// A recap email to the client, saved as a draft in the person's own Gmail for
// them to review and send. Only for client meetings they attended.
router.post('/meetings/:id/recap-draft', aiRateLimit, async (req, res) => {
  try {
    const meeting = store.getMeeting(req.params.id);
    if (!meeting) return res.status(404).json({ success: false, error: 'Meeting not found' });
    if (!isAuthorized(req, meeting) || !(meeting.participants || []).length) {
      return res.status(403).json({ success: false, error: 'restricted' });
    }
    const clients = meeting.participants.filter(e => !isCompanyEmail(e));
    if (meeting.kind !== 'client' || !clients.length) {
      return res.status(400).json({ success: false, error: 'There\'s no client on this meeting to write to.' });
    }
    const tokens = await googleTokensFor(req);
    if (!authService.canDraftEmail(tokens)) {
      return res.status(409).json({ success: false, error: 'Allow Gmail drafts first.', needsGmail: true });
    }

    const brief = await workStore.getBrief(meeting.id);
    let email;
    try {
      email = await writeRecapEmail(meeting, {
        senderName: req.appSession.user && req.appSession.user.name,
        waitingOnClient: (brief && brief.waitingOnClient) || []
      });
    } catch (err) {
      console.error('⚠️ Recap email writing failed:', err.message);
      return res.status(502).json({ success: false, error: 'Ombeni couldn\'t write the recap just now. Try again in a minute.' });
    }

    const draft = await gmailService.createDraftFor(currentEmail(req), tokens, { to: clients, subject: email.subject, body: email.body });
    if (!draft.created) return res.status(502).json({ success: false, error: draft.reason, needsGmail: ['no_gmail_permission', 'reconnect'].includes(draft.problem) });
    res.json({ success: true, data: { link: draft.link, to: clients, subject: email.subject } });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- Knowledge base -------------------------------------------------------

router.get('/knowledge', (req, res) => {
  res.json({ success: true, data: knowledgeStore.listDocuments() });
});

router.get('/knowledge/:id', (req, res) => {
  const doc = knowledgeStore.getDocument(req.params.id);
  if (!doc) return res.status(404).json({ success: false, error: 'Document not found' });
  res.json({ success: true, data: doc });
});

// Add a document either by uploading a file (.txt/.md/.docx/.pdf) or by pasting text.
router.post('/knowledge', requireAdmin, upload.single('file'), async (req, res) => {
  try {
    let title = (req.body.title || '').trim();
    let body = (req.body.body || '').trim();

    if (req.file) {
      body = await extractText(req.file);
      if (!title) title = req.file.originalname.replace(/\.[^/.]+$/, '');
    }

    if (!body) return res.status(400).json({ success: false, error: 'Upload a file or paste some text first.' });
    if (!title) title = 'Untitled document';

    const doc = knowledgeStore.addDocument({ title, body });
    store.logActivity({ action: `Added knowledge document "${doc.title}"`, source: 'Knowledge base' });
    res.json({ success: true, data: doc });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Add a whole website: crawls it (same site only, see services/websiteScraper.js)
// and saves the text as one knowledge document that remembers its address, so
// it can be re-read later. Admins only, and a few times per 10 minutes at most.
const scrapeLimit = rateLimit({ windowMs: 10 * 60_000, max: 5, keyOf: req => req.appSession?.user?.email, message: 'Too many website reads. Please wait a few minutes and try again.' });

function websiteSummary(result) {
  return {
    pages: result.pages.length,
    skipped: result.skipped.slice(0, 20),
    flagged: result.flagged.slice(0, 20),
    truncated: result.truncated,
    robotsBlocked: result.robotsBlocked
  };
}

function websiteSource(result, user) {
  return { type: 'website', url: result.url, site: result.site, scrapedAt: new Date().toISOString(), scrapedBy: user, pages: result.pages.length };
}

router.post('/knowledge/website', requireAdmin, scrapeLimit, async (req, res) => {
  const user = req.appSession.user.name;
  try {
    const result = await scrapeWebsite(req.body.url, { maxPages: req.body.maxPages });
    if (!result.body.trim()) return res.status(400).json({ success: false, error: 'No readable text was found on that website.' });
    const title = (req.body.title || '').trim() || `Website: ${result.site}`;
    const doc = knowledgeStore.addDocument({ title, body: result.body, source: websiteSource(result, user) });
    store.logActivity({ user, action: `Added website "${result.site}" to the knowledge base (${result.pages.length} pages${result.flagged.length ? `, ${result.flagged.length} suspicious line(s) left out` : ''})`, source: 'Knowledge base' });
    res.json({ success: true, data: { doc, report: websiteSummary(result) } });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/knowledge/:id/rescrape', requireAdmin, scrapeLimit, async (req, res) => {
  const user = req.appSession.user.name;
  const existing = knowledgeStore.getDocument(req.params.id);
  if (!existing) return res.status(404).json({ success: false, error: 'Document not found' });
  if (!existing.source || existing.source.type !== 'website') return res.status(400).json({ success: false, error: 'Only website documents can be re-read' });
  try {
    const result = await scrapeWebsite(existing.source.url, { maxPages: req.body.maxPages || existing.source.pages });
    if (!result.body.trim()) return res.status(400).json({ success: false, error: 'No readable text was found on that website.' });
    const doc = knowledgeStore.updateDocument(existing.id, { body: result.body, source: websiteSource(result, user) });
    store.logActivity({ user, action: `Re-read website "${result.site}" for the knowledge base (${result.pages.length} pages)`, source: 'Knowledge base' });
    res.json({ success: true, data: { doc, report: websiteSummary(result) } });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.put('/knowledge/:id', requireAdmin, (req, res) => {
  const { title, body } = req.body;
  const doc = knowledgeStore.updateDocument(req.params.id, { title, body });
  if (!doc) return res.status(404).json({ success: false, error: 'Document not found' });
  store.logActivity({ action: `Edited knowledge document "${doc.title}"`, source: 'Knowledge base' });
  res.json({ success: true, data: doc });
});

router.delete('/knowledge/:id', requireAdmin, (req, res) => {
  const doc = knowledgeStore.getDocument(req.params.id);
  if (!doc) return res.status(404).json({ success: false, error: 'Document not found' });
  knowledgeStore.deleteDocument(req.params.id);
  store.logActivity({ action: `Deleted knowledge document "${doc.title}"`, source: 'Knowledge base' });
  res.json({ success: true });
});

// --- Chat (Ask Ombeni) ------------------------------------------------------

// Extracts text from a file attached to an Ask Ombeni message. This does NOT
// save into the knowledge base — it's one-off context for a single question.
router.post('/chat/attachment', aiRateLimit, upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, error: 'No file provided' });
    const text = await extractText(req.file);
    res.json({ success: true, data: { filename: req.file.originalname, text } });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.post('/chat', aiRateLimit, async (req, res) => {
  try {
    const { meetingId } = req.body;
    const checked = sanitizeChatMessages(req.body.messages);
    if (checked.error) return res.status(400).json({ success: false, error: checked.error });
    const messages = checked.messages;

    // Chat answers must be accurate, not just "recently fresh" — unlike the
    // Meetings/Upcoming list views, always pull a live snapshot before
    // building the prompt rather than tolerating the 2-minute staleness window.
    await store.refreshMeetings();

    // Every recorded meeting used to get stuffed into every chat request,
    // which scaled with however many meetings Notetaker had ever recorded —
    // an org with a real meeting history blew past OpenAI's per-minute token
    // limit on an ordinary question. Cap to the most recent meetings instead;
    // older ones are still reachable by asking from that meeting's own page
    // (which scopes context to just it, below).
    const MAX_CHAT_CONTEXT_MEETINGS = 15;
    let contextMeetings = store.getMeetings()
      .filter(m => isAuthorized(req, m))
      .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
      .slice(0, MAX_CHAT_CONTEXT_MEETINGS);

    // When asked from a specific meeting's page (the "Ombeni" button under a
    // recording), scope the model's context down to just that meeting so it
    // answers about that meeting specifically instead of pulling in others.
    if (meetingId) {
      const meeting = store.getMeeting(meetingId);
      if (!meeting) return res.status(404).json({ success: false, error: 'Meeting not found' });
      if (!isAuthorized(req, meeting)) return res.status(403).json({ success: false, error: 'restricted' });
      contextMeetings = [meeting];
    }

    // "What meeting am I having today?" is a calendar question, not a
    // recorded-meetings question — recordings are of things that already
    // happened, so without this the model had nothing to answer from and
    // fell back to a generic "I can't access your calendar" disclaimer.
    let calendarEvents = null;
    const tokens = await googleTokensFor(req);
    if (tokens && tokens.refresh_token) {
      try {
        const todayRange = dayBounds(0);
        const tomorrowRange = dayBounds(1);
        const [today, tomorrow] = await Promise.all([
          calendarService.listEventsForRange(tokens, todayRange.start, todayRange.end),
          calendarService.listEventsForRange(tokens, tomorrowRange.start, tomorrowRange.end)
        ]);
        calendarEvents = { today, tomorrow };
      } catch (err) {
        console.error('⚠️ Chat calendar fetch failed, continuing without it:', err.message);
      }
    }

    const { reply, sourcesUsed } = await handleChat(messages, {
      meetings: contextMeetings,
      calendarEvents,
      // What people ask Ombeni, and the tasks they create through it, are
      // theirs: none of it goes in the admins' Activity log.
      // Monday tasks: only for people who connected their own Monday, on a
      // board they named.
      mondayTask: (await mondayAuth.tokenFor(currentEmail(req))) ? (args) => myMonday.createMyTask(currentEmail(req), args) : null,
      // Drafts in their own Gmail, only if they allowed it; otherwise the
      // exact reason, so Ombeni can say what to do.
      ...gmailService.draftOptions(tokens, currentEmail(req)),
      // Their own My Work, Clients and Meetings pages, read-only.
      lookups: currentEmail(req) ? chatData.forUser(currentEmail(req), (m) => isAuthorized(req, m)) : null
    });

    res.json({ success: true, reply, sourcesUsed });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// --- My Work (each person's own success statements) --------------------------

router.use('/work', require('./work'));
router.use('/me', require('./me'));
router.use('/clients', require('./clients'));

// --- Activity log -----------------------------------------------------------

router.get('/activity', requireAdmin, (req, res) => {
  res.json({ success: true, data: store.getActivity() });
});

// --- System instructions (admin only) ---------------------------------------

router.get('/system-instructions', requireAdmin, (req, res) => {
  res.json({ success: true, data: systemInstructions.get() });
});

router.put('/system-instructions', requireAdmin, (req, res) => {
  try {
    // Where the text came from: typed in, or read from an uploaded file (the name only).
    const fromFile = typeof req.body.sourceFile === 'string' ? req.body.sourceFile.slice(0, 200) : '';
    const source = fromFile ? `Uploaded file: ${fromFile}` : 'Typed in Settings';
    const data = systemInstructions.set(req.body.body || '', req.appSession.user.name, source);
    store.logActivity({ user: req.appSession.user.name, action: `Updated Ombeni AI system instructions (${source})`, source: 'Settings' });
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Reads the text out of an uploaded PDF or Word file so an admin can check it
// before saving it as the instructions. Nothing is saved here.
const instructionsUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
router.post('/system-instructions/extract', requireAdmin, (req, res, next) => {
  instructionsUpload.single('file')(req, res, (err) => {
    if (err) {
      const msg = err.code === 'LIMIT_FILE_SIZE' ? 'That file is over 5 MB' : err.message;
      return res.status(400).json({ success: false, error: msg });
    }
    next();
  });
}, async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ success: false, error: 'No file provided' });
    const ext = (req.file.originalname.match(/\.[^.]+$/) || [''])[0].toLowerCase();
    if (ext !== '.pdf' && ext !== '.docx') {
      return res.status(400).json({ success: false, error: 'Upload a PDF or Word (.docx) file' });
    }
    const text = await extractText(req.file);
    if (!text) return res.status(400).json({ success: false, error: 'No text could be read from that file. Is it a scanned image?' });
    if (text.length > systemInstructions.MAX_LENGTH) {
      return res.status(400).json({ success: false, error: `That file has ${text.length.toLocaleString()} characters of text; instructions are limited to ${systemInstructions.MAX_LENGTH.toLocaleString()}` });
    }
    res.json({ success: true, data: { filename: req.file.originalname, text } });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.get('/system-instructions/history', requireAdmin, (req, res) => {
  res.json({ success: true, data: systemInstructions.history() });
});

router.post('/system-instructions/restore/:id', requireAdmin, (req, res) => {
  const data = systemInstructions.restore(req.params.id, req.appSession.user.name);
  if (!data) return res.status(404).json({ success: false, error: 'That version is no longer kept' });
  store.logActivity({ user: req.appSession.user.name, action: 'Restored an earlier version of the Ombeni AI system instructions', source: 'Settings' });
  res.json({ success: true, data });
});

// --- Admin management (admin only) -------------------------------------------

router.get('/admins', requireAdmin, async (req, res) => {
  try {
    res.json({ success: true, data: await admins.list() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.post('/admins', requireAdmin, async (req, res) => {
  try {
    const data = await admins.add(req.body.email);
    store.logActivity({ user: req.appSession.user.name, action: `Added admin: ${req.body.email}`, source: 'Settings' });
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

router.delete('/admins/:email', requireAdmin, async (req, res) => {
  try {
    const data = await admins.remove(req.params.email);
    store.logActivity({ user: req.appSession.user.name, action: `Removed admin: ${req.params.email}`, source: 'Settings' });
    res.json({ success: true, data });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

module.exports = router;
