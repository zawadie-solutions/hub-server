// The AI System Register's starting point (Zawadie AI Governance Framework,
// section 5 and Appendix A). Only facts that can be read from this repo are
// filled in here; owners, approvals and final risk classes are decisions for
// people, so they start empty or marked "proposed" and are completed by
// admins on the AI governance pages (kept in MySQL, see governanceStore.js).

// Appendix A, as editable fields. `long` fields are multi-line.
const FIELDS = [
  { key: 'version', label: 'Release version', section: 'System identity' },
  { key: 'modelProvider', label: 'Model / provider', section: 'System identity', long: true },
  { key: 'purpose', label: 'Purpose', section: 'Purpose and ownership', long: true },
  { key: 'prohibitedUse', label: 'Prohibited use', section: 'Purpose and ownership', long: true },
  { key: 'businessOwner', label: 'Business owner', section: 'Purpose and ownership' },
  { key: 'technicalOwner', label: 'Technical owner', section: 'Purpose and ownership' },
  { key: 'dataOwner', label: 'Data owner', section: 'Purpose and ownership' },
  { key: 'supportContact', label: 'Support contact', section: 'Purpose and ownership' },
  { key: 'users', label: 'Users and channels', section: 'Users and tenancy', long: true },
  { key: 'tenancy', label: 'Environment and tenant model', section: 'Users and tenancy', long: true },
  { key: 'dataSources', label: 'Data sources and classifications', section: 'Data flows', long: true },
  { key: 'dataDestinations', label: 'Destinations, providers and retention', section: 'Data flows', long: true },
  { key: 'permissions', label: 'Permissions (read / create / update / delete / export / send / execute) and approval gates', section: 'Permissions', long: true },
  { key: 'inboundControls', label: 'Inbound controls', section: 'Inbound controls', long: true },
  { key: 'outboundControls', label: 'Outbound controls and human approvals', section: 'Outbound controls', long: true },
  { key: 'riskClass', label: 'Risk class', section: 'Risk and assurance', options: ['', 'Low', 'Moderate', 'High', 'Critical'] },
  { key: 'riskRationale', label: 'Risk rationale, impact assessment and residual risks', section: 'Risk and assurance', long: true },
  { key: 'testing', label: 'Testing evidence (functional, adversarial, tenant isolation, tool action, failure mode)', section: 'Testing', long: true },
  { key: 'rollback', label: 'Monitoring, rollback and suspension', section: 'Approvals and release', long: true },
  { key: 'nextReview', label: 'Next review date', section: 'Approvals and release', type: 'date' },
];

const STATUSES = ['Not submitted', 'Pending approval', 'Approved', 'Changes requested', 'Retired'];

const HUB_CONTROLS = {
  inbound: 'Hub sign-in and per-solution access. Prompt-injection detection on user, file and tool content (logged). Outside content (files, web pages, transcripts) sent to the model marked as untrusted data, with security rules at the top of every prompt. Per-person rate limits. Input size limits.',
  outbound: 'Every model reply inspected before use: API keys, tokens, passwords, database URLs and card numbers removed; replies that repeat the system prompt replaced; JSON replies that cannot be cleaned are blocked (fail closed). Model calls, tool calls and findings recorded in the AI audit log.',
  rollback: 'Kill switch on the AI governance page suspends the solution\'s pages, API, public hooks, scheduled jobs and model calls. Code rollback through git history.',
};

const DEFAULTS = {
  'ombeni-ai': {
    aiUse: 'Language model',
    record: {
      modelProvider: 'OpenAI API, gpt-4o (chat completions).',
      purpose: 'Internal company assistant: answers questions from the Zawadie knowledge base and recorded meetings, checks assigned work, and helps with calendar, Slack, Monday.com and Gmail drafts.',
      users: 'Zawadie employees signed in to the hub with Ombeni AI access; Slack DMs to employees.',
      tenancy: 'Internal Zawadie, production. Meetings are limited to the people who attended them (or admins).',
      dataSources: 'Knowledge base (admin documents and scraped websites), Monday Notetaker meeting transcripts including client meetings, the user\'s Google Calendar (read-only), the user\'s Monday boards, Slack messages to Ombeni.',
      dataDestinations: 'OpenAI API (prompts and replies). The user\'s own Gmail drafts and Monday boards. Slack DMs to employees.',
      permissions: 'Read: knowledge, permitted meetings, the user\'s calendar. Create: Monday tasks on the user\'s own boards when they ask; Gmail drafts (never sent). Send: Slack DMs to employees. Delete and knowledge/instruction changes: Ombeni admins only.',
      inboundControls: `${HUB_CONTROLS.inbound} Chat messages validated on the server (user and assistant turns only, size caps). Uploaded files checked by their first bytes. Websites: public https only, private and internal addresses blocked after DNS, robots.txt followed, suspicious lines left out.`,
      outboundControls: `${HUB_CONTROLS.outbound} Emails are only ever saved as drafts for the user to review and send.`,
      riskClass: '',
      riskRationale: 'Proposed by engineering: High. Processes client meeting transcripts and employee data, and drafts external emails (not sent automatically). Needs CTO confirmation.',
      rollback: HUB_CONTROLS.rollback,
    },
  },
  'bam-local-agent': {
    aiUse: 'Language model with web search',
    record: {
      modelProvider: 'OpenAI API: chat completions, embeddings and the Responses API with web search.',
      purpose: 'Turns the BAM quarterly marketing playbook into store-level plans, event plans and draft marketing copy. Researches each store\'s area every month, finds local adult groups that could book an event, and drafts a first message to each.',
      users: 'Zawadie staff with BAM Local Agent access (planner); hub admins (admin portal).',
      tenancy: 'Client work for BAM, production. Store data kept in this app\'s own database.',
      dataSources: 'BAM playbooks (uploaded PDFs), store profiles, automated web research about each store\'s area and local organisations, and the public web pages that research cites (read to check them). Outreach status and notes typed by staff.',
      dataDestinations: 'OpenAI API (prompts, embeddings, web search). Page requests to the public sites the research cites. Drafts shown to the user; nothing is sent automatically.',
      permissions: 'Read: playbooks, store knowledge and public web pages. Create: plans, drafts for the user to copy, research entries and local organisations, on a schedule too. Admin portal: upload playbooks, add stores and knowledge, review research, record outreach.',
      inboundControls: `${HUB_CONTROLS.inbound} Questions limited to 500 characters and 20 per 10 minutes. Retrieved playbook, research and group passages marked as untrusted data. Cited pages are fetched from public addresses only, checked after DNS and on every redirect; their text is used to check names and is not sent to the model.`,
      outboundControls: `${HUB_CONTROLS.outbound} Brand and legal phrase check on generated copy. Research and groups are used only after a person reviews them. Email addresses and phone numbers are removed from group suggestions.`,
      riskClass: '',
      riskRationale: 'Proposed by engineering: Moderate. Client marketing drafts and organisation suggestions, reviewed by a person before use; no automatic sending. Runs monthly without a user. Organisations only, not private people. Needs CTO confirmation.',
      rollback: HUB_CONTROLS.rollback,
    },
  },
  'face-match': {
    aiUse: 'Face recognition models (run on the hub server)',
    record: {
      modelProvider: 'ONNX face detection and recognition models run on the hub server. No outside AI provider.',
      purpose: 'Says whether photos show the same person, for verification.',
      users: 'Zawadie staff with Face Match access.',
      tenancy: 'Internal tool, production.',
      dataSources: 'Photos uploaded for each check (biometric personal data).',
      dataDestinations: 'None: photos are processed in memory and never stored. A request log keeps scores and verdicts only (no photos, embeddings or file names).',
      permissions: 'Read: the uploaded photos for the length of one request. No create, update, delete, export or send.',
      inboundControls: 'Hub sign-in and per-solution access. File size and count limits. Images decoded and checked. 20 checks a minute per person.',
      outboundControls: 'Verdict and score only. Each check recorded in the AI audit log as counts. A person must review any decision that affects someone.',
      riskClass: '',
      riskRationale: 'Proposed by engineering: High. Biometric personal data and results that can affect people. Needs CTO and privacy review.',
      rollback: HUB_CONTROLS.rollback,
    },
  },
  'bam-comment-review': {
    aiUse: 'AI-drafted replies (hosted on Vercel)',
    record: {
      purpose: 'Reviews comments on our locations\' social pages and drafts replies with AI.',
      users: 'Zawadie staff.',
      tenancy: 'Client work for BAM, production, hosted on Vercel outside this hub.',
      inboundControls: 'Not assessed: this solution\'s code is not in the hub repository. The hub kill switch only blocks the hub link, not the Vercel app.',
      outboundControls: 'Not assessed: needs review. Public replies are external communications and need human approval before posting (framework section 10).',
      riskClass: '',
      riskRationale: 'Proposed by engineering: High. Public, external communications on clients\' social pages. Its controls must be reviewed in its own repository.',
    },
  },
  'bam-google-review-monitor': {
    aiUse: 'Not assessed (hosted on Vercel)',
    record: {
      purpose: 'Monitors Google reviews for BAM locations and tracks review disputes.',
      tenancy: 'Client work for BAM, hosted on Vercel outside this hub.',
      inboundControls: 'Not assessed: this solution\'s code is not in the hub repository. The hub kill switch only blocks the hub link, not the Vercel app.',
    },
  },
  'company-research': {
    aiUse: 'No AI model found in the code (web search and page extraction)',
    record: {
      purpose: 'Turns company names into lead records with website, owner, phone and email.',
      dataSources: 'Public web search results and company websites.',
      riskRationale: 'No AI model call found in this code. It collects personal contact details, so data protection rules still apply.',
    },
  },
  'google-review-monitor': {
    aiUse: 'No AI model',
    record: { purpose: 'Watches Google review links tracked in Asana and flags removed reviews.' },
  },
  'prompt-engineering': {
    aiUse: 'No AI model found (hosted on Vercel)',
    record: { purpose: 'Internal prompt-engineering training.' },
  },
};

function defaultsFor(solutionId) {
  return DEFAULTS[solutionId] || { aiUse: 'Not assessed', record: {} };
}

function usesAI(solutionId) {
  return !/^No AI|^Not assessed/.test(defaultsFor(solutionId).aiUse);
}

module.exports = { FIELDS, STATUSES, defaultsFor, usesAI };
