// Chief-of-Staff pages. Everything from the server is put on the page as text
// (never as HTML), so a name or note can't run as code.
const view = document.getElementById('view');
const message = document.getElementById('message');
let me = null;
const chat = [];

const PAGES = [
  ['dashboard', 'Executive Dashboard', 'How the business is doing against its goals'],
  ['goals', 'Strategic Goals', 'Objectives leadership has set'],
  ['kpis', 'KPI Performance', 'Actual against target, month by month'],
  ['initiatives', 'Initiatives', 'Work intended to move the KPIs'],
  ['sales', 'Sales Intelligence', 'Sales and marketing results and upstream activity'],
  ['retention', 'Customer Retention', 'Retention results'],
  ['reports', 'Executive Reports', 'Daily, weekly, monthly and meeting briefings'],
  ['ask', 'Ask Chief-of-Staff', 'Questions about performance'],
  ['admin', 'Agent Administration', 'Access and data sources']
];

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? '' : v);
  }
  node.append(...children.flat().filter(c => c !== null && c !== undefined && c !== false));
  return node;
}

async function api(path, method = 'GET', body) {
  const res = await fetch(`api${path}`, { method, headers: method === 'GET' ? undefined : { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : method === 'GET' ? undefined : '{}' });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.success) throw new Error(json.error || `The request failed (${res.status}).`);
  return json.data;
}

const say = (text) => { message.textContent = text || ''; message.hidden = !text; };
const canEdit = () => me.role !== 'viewer';
const card = (...children) => el('div', { class: 'card cos-card' }, ...children);
const muted = (text) => el('div', { class: 'muted' }, text);
const tag = (text, tone = '') => el('span', { class: `cos-tag ${tone}` }, text);

function format(value, unit) {
  if (value === null || value === undefined) return 'No data';
  if (unit === 'USD') return value.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  return unit === 'percent' ? `${value}%` : value.toLocaleString('en-US');
}
const targetText = (m) => (m.target ? `${format(m.target.min, m.unit)}${m.target.max !== null ? `–${format(m.target.max, m.unit)}` : ''}` : 'No target set');

const STATUS = { met: ['Target met', 'good'], not_yet_met: ['Not yet met', 'warn'], missed: ['Missed', 'bad'], no_data: ['No data', ''], no_target: ['No target', ''] };
const statusTag = (m) => tag(...STATUS[m.status]);
const qualityTag = (m) => (m.quality === 'confirmed' ? tag('Confirmed', 'good') : m.quality === 'missing' ? null : tag(m.quality === 'estimate' ? 'Estimate' : 'Unverified', 'warn'));

function changeText(m) {
  if (!m.change) return 'No earlier month to compare';
  const sign = m.change.difference > 0 ? '+' : '';
  return `${sign}${format(m.change.difference, m.unit)} against ${format(m.previous.actual, m.unit)} the month before${m.periodInProgress ? ' (this month is not over)' : ''}`;
}

function metricCard(m) {
  return card(
    el('div', { style: 'font-weight:600' }, m.name),
    el('div', { class: 'cos-value' }, format(m.actual, m.unit)),
    muted(`Target: ${targetText(m)}`),
    m.achievementPercent !== null ? el('div', { class: 'cos-bar' }, el('div', { style: `width:${Math.min(100, m.achievementPercent)}%` })) : null,
    m.achievementPercent !== null ? muted(`${m.achievementPercent}% of ${m.target.max !== null ? 'the minimum' : 'target'}${m.gap ? `, ${format(m.gap, m.unit)} to go` : ''}`) : null,
    el('div', { style: 'margin-top:8px' }, statusTag(m), qualityTag(m), m.stale ? tag('Stale', 'warn') : null),
    muted(m.actual === null ? 'Nothing recorded for this month.' : `${m.source} · measured ${m.measuredAt.slice(0, 10)}`)
  );
}

function table(headers, rows, empty) {
  if (!rows.length) return muted(empty);
  return el('div', { class: 'cos-scroll' }, el('table', { class: 'cos-table' },
    el('thead', {}, el('tr', {}, headers.map(h => el('th', {}, h)))),
    el('tbody', {}, rows.map(cells => el('tr', {}, cells.map(c => el('td', {}, c)))))));
}

const bullets = (items, empty) => (items.length ? el('ul', { class: 'cos-list' }, items.map(i => el('li', {}, i.text || i))) : muted(empty));
const section = (title, ...children) => [el('div', { class: 'section-label' }, title), card(...children)];

// A form that collects named fields and posts them; the page redraws on success.
function form(fields, submitLabel, onSubmit) {
  const inputs = fields.map(f => {
    let input;
    if (f.options) {
      input = el('select', { name: f.name, multiple: f.multiple }, f.options.map(([value, label]) =>
        el('option', { value, selected: (f.multiple ? (f.value || []).includes(value) : String(f.value ?? '') === String(value)) }, label)));
    } else {
      input = el('input', { name: f.name, type: f.type || 'text', step: f.type === 'number' ? 'any' : undefined, value: f.value ?? '', required: f.required });
    }
    return { f, input };
  });
  const button = el('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, submitLabel);
  return el('form', {
    class: 'cos-form',
    onsubmit: async (e) => {
      e.preventDefault();
      say();
      button.disabled = true;
      try {
        await onSubmit(Object.fromEntries(inputs.map(({ f, input }) => [f.name, f.multiple ? [...input.selectedOptions].map(o => Number(o.value)) : input.value])));
        await show(current);
      } catch (err) {
        say(err.message);
        button.disabled = false;
      }
    }
  }, inputs.map(({ f, input }) => el('label', {}, f.label, input)), button);
}

const options = (list) => list.map(s => [s, s[0].toUpperCase() + s.slice(1)]);

async function dashboard() {
  const s = await api('/snapshot');
  const headline = ['monthly_revenue', 'new_customers', 'customer_retention'];
  const q = s.dataQuality;
  return [
    muted(`${s.month}: ${s.period.percentElapsed}% of the month has passed. Figures as of ${s.asOf}.`),
    el('div', { class: 'cos-grid', style: 'margin-top:12px' }, headline.map(c => s.metrics.find(m => m.code === c)).filter(Boolean).map(metricCard)),
    section('Needs attention', bullets(s.attention, 'Nothing flagged.')),
    section('Performance by business function', table(['Function', 'KPIs with data', 'Targets met', 'Not met'], s.functions.map(f => {
      const own = s.metrics.filter(m => f.kpiCodes.includes(m.code));
      return [f.name, `${own.filter(m => m.actual !== null).length} of ${own.length}`, String(own.filter(m => m.status === 'met').length), String(own.filter(m => ['not_yet_met', 'missed'].includes(m.status)).length)];
    }), 'No business functions yet.')),
    section('Upstream activity', metricsTable(s.metrics.filter(m => !headline.includes(m.code)))),
    section('Initiative progress', initiativeTable(s.initiatives, s)),
    section('Data completeness and freshness',
      muted(`${q.withResults} of ${q.kpis} KPIs have a result for this month.`),
      q.stale.length ? muted(`Stale: ${q.stale.join(', ')}`) : null,
      q.unconfirmed.length ? muted(`Not confirmed: ${q.unconfirmed.join(', ')}`) : null,
      muted(`${q.withoutDefinition.length} KPIs have no written calculation definition yet.`),
      table(['Source', 'Status', 'Last success', 'Last error'], q.sources.map(x => [x.name, x.status.replace('_', ' '), x.lastSuccessAt || '—', x.lastError || '—']), 'No sources.'))
  ];
}

const metricsTable = (metrics) => table(['KPI', 'Actual', 'Target', 'Change', 'Status'],
  metrics.map(m => [m.name, format(m.actual, m.unit), targetText(m), m.change ? changeText(m) : '—', el('span', {}, statusTag(m), qualityTag(m))]), 'No KPIs.');

const initiativeTable = (list, s) => table(['Initiative', 'Owner', 'Objective', 'Progress', 'Status'],
  list.map(i => [i.name, i.owner_email || '—', s.objectives.find(o => o.id === i.objective_id)?.name || '—',
    i.progress_percent === null ? 'Not reported' : `${i.progress_percent}%`,
    el('span', {}, tag(i.status, i.status === 'blocked' ? 'bad' : ''), i.overdue ? tag('Overdue', 'bad') : null)]),
  'No initiatives recorded yet.');

function objectiveForm(o = {}) {
  return form([
    { name: 'name', label: 'Name', value: o.name, required: true },
    { name: 'description', label: 'Description', value: o.description },
    { name: 'target_text', label: 'Target, in words', value: o.target_text },
    { name: 'owner_email', label: 'Owner email', type: 'email', value: o.owner_email },
    { name: 'start_date', label: 'Start', type: 'date', value: o.start_date },
    { name: 'end_date', label: 'End', type: 'date', value: o.end_date },
    { name: 'status', label: 'Status', options: options(['active', 'paused', 'achieved', 'retired']), value: o.status || 'active' }
  ], o.id ? 'Save' : 'Add objective', (body) => api(o.id ? `/objectives/${o.id}` : '/objectives', o.id ? 'PUT' : 'POST', body));
}

async function goalsPage() {
  const s = await api('/snapshot');
  return [
    s.objectives.map(o => card(
      el('div', { style: 'font-weight:700' }, o.name, ' ', tag(o.status)),
      muted(o.description || ''),
      el('div', {}, `Target: ${o.target_text || 'not set'}`),
      muted(`Owner: ${o.owner_email || 'not assigned'} · ${o.start_date || 'no start date'} to ${o.end_date || 'no end date'}`),
      canEdit() ? el('details', {}, el('summary', {}, 'Edit'), objectiveForm(o)) : null)),
    canEdit() ? section('New objective', objectiveForm()) : null
  ];
}

async function kpiList(codes) {
  const [s, kpis] = await Promise.all([api('/snapshot'), api('/kpis')]);
  const wanted = s.metrics.filter(m => !codes || codes(m, s));
  const month = s.month;
  return wanted.map(m => {
    const historyBox = el('div', {});
    const definition = kpis.find(k => k.code === m.code)?.calculation;
    return card(
      el('div', { style: 'font-weight:700' }, m.name, ' ', statusTag(m), qualityTag(m)),
      el('div', {}, `${format(m.actual, m.unit)} · target ${targetText(m)}`),
      muted(changeText(m)),
      muted(`Definition: ${definition || 'not yet agreed by leadership'}`),
      el('details', { ontoggle: async (e) => {
        if (!e.target.open || historyBox.childNodes.length) return;
        try {
          const h = await api(`/kpis/${encodeURIComponent(m.code)}/history?months=12`);
          historyBox.append(table(['Month', 'Actual', 'Target', 'Status', 'Source'], [...h.months].reverse().map(r =>
            [r.period.start.slice(0, 7), format(r.actual, r.unit), targetText(r), el('span', {}, statusTag(r), qualityTag(r)), r.source || '—']), 'No history.'));
        } catch (err) { say(err.message); }
      } }, el('summary', {}, 'History (12 months)'), historyBox),
      canEdit() ? el('details', {}, el('summary', {}, 'Record a result'), form([
        { name: 'month', label: 'Month', type: 'month', value: month, required: true },
        { name: 'actual', label: 'Actual', type: 'number', required: true },
        { name: 'quality', label: 'Data quality', options: [['confirmed', 'Confirmed'], ['estimate', 'Estimate'], ['unverified', 'Unverified']], value: 'unverified' },
        { name: 'source', label: 'Where the figure comes from', required: true },
        { name: 'note', label: 'Note' }
      ], 'Save result', (body) => api(`/kpis/${m.code}/results`, 'POST', body))) : null,
      canEdit() ? el('details', {}, el('summary', {}, 'Target and definition'),
        form([
          { name: 'from_month', label: 'Applies from', type: 'month', value: month, required: true },
          { name: 'target_min', label: 'Target (minimum)', type: 'number', value: m.target?.min, required: true },
          { name: 'target_max', label: 'Upper end, if a range', type: 'number', value: m.target?.max }
        ], 'Save target', (body) => api(`/kpis/${m.code}/targets`, 'POST', body)),
        form([{ name: 'calculation', label: 'How this is calculated', value: definition }], 'Save definition', (body) => api(`/kpis/${m.code}`, 'PUT', body))) : null);
  });
}

async function initiativesPage() {
  const s = await api('/snapshot');
  const edit = (i = {}) => form([
    { name: 'name', label: 'Name', value: i.name, required: true },
    { name: 'description', label: 'Description', value: i.description },
    { name: 'owner_email', label: 'Owner email', type: 'email', value: i.owner_email },
    { name: 'function_id', label: 'Business function', options: [['', '—'], ...s.functions.map(f => [f.id, f.name])], value: i.function_id },
    { name: 'objective_id', label: 'Objective', options: [['', '—'], ...s.objectives.map(o => [o.id, o.name])], value: i.objective_id },
    { name: 'kpi_ids', label: 'KPIs it should move', multiple: true, options: s.metrics.map(m => [m.id, m.name]), value: i.kpi_ids },
    { name: 'start_date', label: 'Start', type: 'date', value: i.start_date },
    { name: 'end_date', label: 'End', type: 'date', value: i.end_date },
    { name: 'status', label: 'Status', options: options(['planned', 'active', 'blocked', 'completed', 'cancelled']), value: i.status || 'planned' },
    { name: 'progress_percent', label: 'Progress %', type: 'number', value: i.progress_percent },
    { name: 'progress_note', label: 'Progress note', value: i.progress_note }
  ], i.id ? 'Save' : 'Add initiative', (body) => api(i.id ? `/initiatives/${i.id}` : '/initiatives', i.id ? 'PUT' : 'POST', body));
  return [
    card(initiativeTable(s.initiatives, s)),
    canEdit() ? s.initiatives.map(i => card(el('details', {}, el('summary', {}, `Edit: ${i.name}`), edit(i)))) : null,
    canEdit() ? section('New initiative', edit()) : null
  ];
}

function reportView(report) {
  const c = report.content;
  const block = (title, metrics) => section(title, metricsTable(metrics));
  return [
    card(el('div', { style: 'font-weight:700' }, `${c.title} · ${c.month}`), muted(`${c.basis}, as of ${c.asOf}. Report ${report.id}.`)),
    block('Revenue', c.revenue), block('Customer acquisition', c.acquisition), block('Customer retention', c.retention),
    block('Sales pipeline', c.pipeline), block('Upstream activity', c.upstream),
    section('Initiatives', bullets(c.initiatives.map(i => `${i.name}: ${i.status}${i.overdue ? ', overdue' : ''}${i.progress_percent === null ? '' : `, ${i.progress_percent}%`}`), 'No open initiatives.')),
    section('Risks and blockers', bullets(c.risks, 'Nothing flagged.')),
    section('Positive developments', bullets(c.positives, 'No targets met yet.')),
    section('Interpretation and recommended attention (written by AI: check against the figures)',
      el('div', { class: 'cos-pre' }, c.aiCommentary.text || c.aiCommentary.unavailable || 'Not available.')),
    section('Missing or unreliable data',
      muted(`Missing: ${c.dataQuality.missing.join(', ') || 'none'}`),
      muted(`Stale: ${c.dataQuality.stale.join(', ') || 'none'}`),
      muted(`Not confirmed: ${c.dataQuality.unconfirmed.join(', ') || 'none'}`))
  ];
}

async function reportsPage() {
  const list = await api('/reports');
  const output = el('div', {});
  const open = async (id) => {
    say();
    try { output.replaceChildren(...reportView(await api(`/reports/${id}`)).flat()); output.scrollIntoView(); } catch (err) { say(err.message); }
  };
  const make = (type, label) => el('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: async (e) => {
    say();
    e.target.disabled = true;
    try {
      const report = await api('/reports', 'POST', { type });
      output.replaceChildren(...reportView(report).flat());
    } catch (err) { say(err.message); }
    e.target.disabled = false;
  } }, label);
  return [
    card(muted('Reports are built from recorded figures and stay here. Nothing is sent to anyone.'),
      el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px' },
        make('daily', 'Daily update'), make('weekly', 'Weekly summary'), make('monthly', 'Monthly summary'), make('briefing', 'Meeting briefing'))),
    output,
    section('Earlier reports', table(['Report', 'Month', 'Generated', 'By', ''], list.map(r =>
      [r.type, r.period_start.slice(0, 7), r.generated_at, r.generated_by, el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => open(r.id) }, 'Open')]), 'No reports yet.'))
  ];
}

async function askPage() {
  const thread = el('div', {});
  const draw = () => thread.replaceChildren(...chat.map(m => card(
    el('div', { style: 'font-weight:700' }, m.role === 'user' ? 'You' : 'Chief-of-Staff'),
    el('div', { class: 'cos-pre' }, m.content))));
  draw();
  const input = el('textarea', { class: 'chat-textarea', rows: '2', placeholder: 'How are we tracking against this month’s targets?' });
  const button = el('button', { class: 'btn btn-primary', type: 'submit' }, 'Ask');
  if (!me.aiAvailable) return [card(muted('The AI is not set up on this server. The dashboard and reports still work.'))];
  return [thread, el('form', { class: 'card', style: 'display:flex;gap:10px', onsubmit: async (e) => {
    e.preventDefault();
    const question = input.value.trim();
    if (!question || button.disabled) return;
    say();
    button.disabled = true;
    chat.push({ role: 'user', content: question });
    draw();
    try {
      const { reply } = await api('/ask', 'POST', { messages: chat.slice(-20) });
      chat.push({ role: 'assistant', content: reply });
      input.value = '';
    } catch (err) { chat.pop(); say(err.message); }
    button.disabled = false;
    draw();
  } }, input, button)];
}

async function adminPage() {
  const sources = await api('/sources');
  const out = [section('Data sources', table(['Source', 'Status', 'Last success', 'Last failure'],
    sources.map(s => [s.name, s.status.replace('_', ' '), s.last_success_at || '—', s.last_failure_at ? `${s.last_failure_at}: ${s.last_error}` : '—']), 'No sources.'))];
  if (me.role !== 'owner') return [out, card(muted('Only an owner can change who has access.'))];
  const { owners, grants } = await api('/access-list');
  out.push(section('Who has access',
    muted(`Owners (set in the server settings): ${owners.join(', ')}`),
    table(['Person', 'Role', 'Granted by', ''], grants.map(g => [g.email, g.role, g.granted_by,
      el('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: async () => {
        if (!window.confirm(`Remove ${g.email}'s access?`)) return;
        try { await api(`/access-list/${encodeURIComponent(g.email)}`, 'DELETE'); await show('admin'); } catch (err) { say(err.message); }
      } }, 'Remove')]), 'Nobody else has been granted access.'),
    form([
      { name: 'email', label: 'Email', type: 'email', required: true },
      { name: 'role', label: 'Role', options: [['viewer', 'Viewer: see and ask'], ['manager', 'Manager: also edit figures and goals']], value: 'viewer' }
    ], 'Grant access', (body) => api('/access-list', 'PUT', body))));
  return out;
}

const RENDER = {
  dashboard,
  goals: goalsPage,
  kpis: () => kpiList(),
  initiatives: initiativesPage,
  sales: () => kpiList((m, s) => s.functions.some(f => ['sales', 'marketing'].includes(f.code) && f.id === m.functionId)),
  retention: () => kpiList((m, s) => s.functions.some(f => f.code === 'retention' && f.id === m.functionId)),
  reports: reportsPage,
  ask: askPage,
  admin: adminPage
};

let current = 'dashboard';
let turn = 0;
async function show(name) {
  current = RENDER[name] ? name : 'dashboard';
  const mine = ++turn;
  const [, title, subtitle] = PAGES.find(p => p[0] === current);
  document.getElementById('pageTitle').textContent = title;
  document.getElementById('pageSubtitle').textContent = subtitle;
  document.querySelectorAll('#nav .nav-item').forEach(b => b.classList.toggle('active', b.dataset.page === current));
  say();
  try {
    const content = await RENDER[current]();
    if (mine === turn) view.replaceChildren(...[content].flat(Infinity).filter(Boolean));
  } catch (err) {
    if (mine === turn) { view.replaceChildren(); say(err.message); }
  }
}

document.getElementById('nav').append(...PAGES.map(([name, title]) =>
  el('button', { class: 'nav-item', type: 'button', 'data-page': name, onclick: () => { location.hash = name; } }, title)));
window.addEventListener('hashchange', () => show(location.hash.slice(1)));
api('/me').then((data) => { me = data; show(location.hash.slice(1)); }).catch(err => say(err.message));
